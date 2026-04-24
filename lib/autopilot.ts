// Autonomous trading engine. Supports multiple concurrent campaigns.
//
// Each campaign is managed independently — its own Opus timing, budget, and
// duration limit. The shared interval fires every 2 min and cycles through
// all active campaigns.

import { kalshi, KalshiError } from './kalshi-client';
import {
  getCampaign,
  openCampaignTrade,
  closeCampaignTrade,
  addCampaignLog,
  getPositionSize,
  updateOpusMemory,
  pauseCampaign,
} from './campaigns';
import { analyzeReport, learnFromTrade } from './opus-engine';
import { marketReporter } from './market-reporter';
import { dailyReviewer } from './daily-review';
import { emit } from './events';
import type { Campaign, Orderbook, Position, Trade } from './types';

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------

const MANAGE_INTERVAL_MS = 2 * 60 * 1000;
const OPUS_MIN_INTERVAL_MS = 15 * 60 * 1000;

// ---------------------------------------------------------------------------
// Autopilot
// ---------------------------------------------------------------------------

class Autopilot {
  private interval: NodeJS.Timeout | null = null;
  private cycleInFlight = false;
  private lastOpusAt = new Map<string, number>(); // campaignId → timestamp
  private _activeCampaignIds = new Set<string>();

  get markets() { return []; }
  get lastScan(): number | null {
    return marketReporter.getLatestReport()?.generatedAt ?? null;
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  start(campaignId: string): void {
    this._activeCampaignIds.add(campaignId);
    this.lastOpusAt.set(campaignId, 0);

    const campaign = getCampaign(campaignId);
    const mode = campaign?.config.mode ?? 'demo';
    addCampaignLog(
      campaignId,
      `Campaign started — "${campaign?.name}" mode=${mode} aggression=${campaign?.config.aggressionLevel} budget=$${campaign?.config.budget}${campaign?.config.durationHours ? ` duration=${campaign.config.durationHours}h` : ''}`,
      'info',
    );
    emit('autopilot:started', { campaignId });

    if (!marketReporter.isRunning()) marketReporter.start();
    if (!dailyReviewer.isRunning()) dailyReviewer.start();

    if (!this.interval) {
      void this.runCycle();
      this.interval = setInterval(() => void this.runCycle(), MANAGE_INTERVAL_MS);
    }
  }

  stop(campaignId: string, reason = 'manual'): void {
    this._activeCampaignIds.delete(campaignId);
    this.lastOpusAt.delete(campaignId);
    addCampaignLog(campaignId, `Autopilot stopped (${reason})`, 'info');
    emit('autopilot:stopped', { reason, campaignId });

    if (this._activeCampaignIds.size === 0 && this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  isRunning(campaignId?: string): boolean {
    if (campaignId) return this._activeCampaignIds.has(campaignId);
    return this._activeCampaignIds.size > 0;
  }

  get activeCampaignIds(): string[] { return [...this._activeCampaignIds]; }

  /** @deprecated Use activeCampaignIds. Kept for legacy API compat. */
  get activeCampaignId(): string | null {
    return this._activeCampaignIds.size > 0 ? [...this._activeCampaignIds][0] : null;
  }

  /** Force an immediate Opus analysis for one or all active campaigns. */
  forceOpusRun(campaignId?: string): void {
    if (campaignId) {
      this.lastOpusAt.set(campaignId, 0);
    } else {
      for (const id of this._activeCampaignIds) this.lastOpusAt.set(id, 0);
    }
    void this.runCycle();
  }

  // -------------------------------------------------------------------------
  // Main cycle — runs every 2 min, iterates all active campaigns
  // -------------------------------------------------------------------------

  private async runCycle(): Promise<void> {
    if (this.cycleInFlight) return;
    this.cycleInFlight = true;
    try {
      for (const campaignId of [...this._activeCampaignIds]) {
        const campaign = getCampaign(campaignId);
        if (!campaign || campaign.status !== 'active') {
          this._activeCampaignIds.delete(campaignId);
          this.lastOpusAt.delete(campaignId);
          continue;
        }

        // Duration limit check
        if (campaign.config.durationHours && campaign.startedAt) {
          const elapsedH = (Date.now() - campaign.startedAt) / 3_600_000;
          if (elapsedH >= campaign.config.durationHours) {
            pauseCampaign(campaignId);
            this.stop(campaignId, 'duration_expired');
            addCampaignLog(campaignId, `Duration limit (${campaign.config.durationHours}h) reached — auto-paused`, 'info');
            emit('session:updated', { campaignId });
            continue;
          }
        }

        try {
          await this.managePositions(campaign);
          const refreshed = getCampaign(campaignId);
          if (refreshed && refreshed.status === 'active') {
            await this.maybeRunOpus(refreshed);
          }
        } catch (err) {
          this.handleError(err, campaign);
        }

        // Budget exhaustion check — only when no duration set (duration campaigns auto-pause on timer)
        const post = getCampaign(campaignId);
        if (post && post.status === 'active' && !post.config.durationHours) {
          const openCount = post.trades.filter((t) => t.status === 'open').length;
          // Effective capital = original budget adjusted by PnL, minus current open exposure
          const effectiveCapital = post.config.budget + post.totalPnl - post.openExposure;
          if (openCount === 0 && effectiveCapital < 1.0) {
            pauseCampaign(campaignId);
            this.stop(campaignId, 'budget_exhausted');
            addCampaignLog(
              campaignId,
              `Budget exhausted ($${effectiveCapital.toFixed(2)} effective capital remaining) — auto-paused`,
              'info',
            );
            emit('session:updated', { campaignId });
          }
        }
      }
    } finally {
      this.cycleInFlight = false;
    }
  }

  private handleError(err: unknown, campaign: Campaign): void {
    if (err instanceof KalshiError) {
      if (err.status === 401 || err.status === 403) {
        if (campaign.config.mode === 'live') {
          const detail = err.body ? err.body.slice(0, 300) : String(err.message);
          const msg = `Auth failed (${err.status}): ${detail}`;
          addCampaignLog(campaign.id, msg, 'error');
          emit('error', { message: msg });
          this.stop(campaign.id, 'auth_error');
          return;
        }
        addCampaignLog(campaign.id, `API auth error (${err.status}) — skipping cycle`, 'warn');
        return;
      }
      if (err.status === 429) {
        addCampaignLog(campaign.id, 'Rate-limited (429): skipping cycle', 'warn');
        return;
      }
    }
    const msg = `Cycle error: ${(err as Error)?.message ?? String(err)}`;
    addCampaignLog(campaign.id, msg, 'error');
    emit('error', { message: msg });
  }

  // -------------------------------------------------------------------------
  // Position manager
  // -------------------------------------------------------------------------

  private async managePositions(campaign: Campaign): Promise<void> {
    const openTrades = campaign.trades.filter((t) => t.status === 'open');
    if (!openTrades.length) return;

    const isLive = campaign.config.mode === 'live';
    const posByTicker = new Map<string, Position>();
    if (isLive) {
      try {
        const positions = await kalshi.getPositions();
        for (const p of positions) posByTicker.set(p.ticker, p);
      } catch (err) {
        if (err instanceof KalshiError &&
          (err.status === 401 || err.status === 403 || err.status === 429)) throw err;
        addCampaignLog(campaign.id, `Failed to fetch positions: ${(err as Error).message}`, 'warn');
        return;
      }
    }

    const { stopLossPct, takeProfitPct } = campaign.config;

    for (const trade of openTrades) {
      let currentPrice: number | null = null;
      try {
        const ob = await kalshi.getOrderbook(trade.ticker);
        currentPrice = this.bestBid(ob, trade.side);
      } catch (err) {
        if (err instanceof KalshiError &&
          (err.status === 401 || err.status === 403 || err.status === 429)) throw err;
        continue;
      }
      if (!currentPrice || currentPrice <= 0) continue;

      const unrealizedPct = (currentPrice - trade.entryPrice) / trade.entryPrice;
      let exitReason: 'stop_loss' | 'take_profit' | null = null;
      if (unrealizedPct <= -stopLossPct) exitReason = 'stop_loss';
      else if (unrealizedPct >= takeProfitPct) exitReason = 'take_profit';
      if (!exitReason) continue;

      await this.closePosition(campaign, trade, currentPrice, exitReason, posByTicker.get(trade.ticker));
    }
  }

  private bestBid(ob: Orderbook, side: 'yes' | 'no'): number | null {
    const levels = side === 'yes' ? ob.yes : ob.no;
    if (!levels?.length) return null;
    const sorted = [...levels].sort((a, b) => b.price - a.price);
    return typeof sorted[0]?.price === 'number' ? sorted[0].price : null;
  }

  private async closePosition(
    campaign: Campaign,
    trade: Trade,
    exitPrice: number,
    exitReason: 'stop_loss' | 'take_profit' | 'manual',
    _position: Position | undefined,
  ): Promise<void> {
    if (campaign.config.mode === 'live') {
      try {
        await kalshi.placeOrder({
          ticker: trade.ticker,
          action: 'sell',
          side: trade.side,
          type: 'market',
          count: trade.count,
        });
      } catch (err) {
        if (err instanceof KalshiError &&
          (err.status === 401 || err.status === 403 || err.status === 429)) throw err;
        addCampaignLog(campaign.id, `Sell order failed for ${trade.ticker}: ${(err as Error).message}`, 'error');
        return;
      }
    }

    const closed = closeCampaignTrade(campaign.id, trade.id, exitPrice, exitReason);
    const modeTag = campaign.config.mode === 'demo' ? ' [demo]' : '';
    addCampaignLog(campaign.id, `Closed ${trade.ticker}${modeTag} @ ${exitPrice}¢ → ${exitReason}`, 'info');
    emit('trade:closed', { trade: closed, pnl: closed.pnl ?? 0 });

    if (campaign.config.mode !== 'observe') {
      try {
        const { updatedMemory, opusDecision } = await learnFromTrade(closed, campaign);
        updateOpusMemory(campaign.id, updatedMemory, opusDecision);
        this.lastOpusAt.set(campaign.id, 0); // Re-arm so Opus re-analyzes soon.
        emit('session:updated', { campaignId: campaign.id });
      } catch (err) {
        addCampaignLog(campaign.id, `Opus learning failed: ${(err as Error).message}`, 'warn');
      }
    }
  }

  // -------------------------------------------------------------------------
  // Opus gate — at most once per 15 min per campaign
  // Runs even when all slots are full so Opus can close underperforming positions.
  // -------------------------------------------------------------------------

  private async maybeRunOpus(campaign: Campaign): Promise<void> {
    if (campaign.config.mode === 'observe') return;

    const openCount = campaign.trades.filter((t) => t.status === 'open').length;
    const slotsAvailable = campaign.config.aggressionLevel - openCount;
    // Run if there are open positions to potentially exit OR slots to fill
    if (slotsAvailable <= 0 && openCount === 0) return; // nothing to do

    const report = marketReporter.getLatestReport();
    if (!report) {
      addCampaignLog(campaign.id, 'No market report yet — scanner still warming up', 'info');
      return;
    }

    const reportAgeMins = (Date.now() - report.generatedAt) / 60_000;
    if (reportAgeMins > 15) {
      addCampaignLog(campaign.id, `Report is ${reportAgeMins.toFixed(0)}min old — waiting for scanner refresh`, 'warn');
      return;
    }

    const lastOpus = this.lastOpusAt.get(campaign.id) ?? 0;
    const reportIsNew = report.generatedAt > lastOpus;
    if (!reportIsNew && Date.now() - lastOpus < OPUS_MIN_INTERVAL_MS) return;

    this.lastOpusAt.set(campaign.id, Date.now());

    let scanResult;
    try {
      const { getGlobalMemo } = await import('./daily-review');
      scanResult = await analyzeReport(report, campaign, getGlobalMemo()?.memo);
    } catch (err) {
      addCampaignLog(campaign.id, `Opus analysis failed: ${(err as Error).message}`, 'warn');
      return;
    }

    updateOpusMemory(campaign.id, scanResult.updatedMemory, scanResult.opusDecision);
    emit('session:updated', { campaignId: campaign.id });

    // Process Opus-directed closes first
    if (scanResult.closes.length > 0) {
      let cur = getCampaign(campaign.id) ?? campaign;
      for (const close of scanResult.closes) {
        const trade = cur.trades.find((t) => t.status === 'open' && t.ticker === close.ticker);
        if (!trade) continue;

        let exitPrice = trade.entryPrice;
        try {
          const ob = await kalshi.getOrderbook(trade.ticker);
          const price = this.bestBid(ob, trade.side);
          if (price && price > 0) exitPrice = price;
        } catch { /* use entry price */ }

        addCampaignLog(campaign.id, `Opus exit ${trade.ticker}: ${close.reasoning}`, 'info');
        await this.closePosition(cur, trade, exitPrice, 'manual', undefined);

        const refreshed = getCampaign(campaign.id);
        if (!refreshed || refreshed.status !== 'active') return;
        cur = refreshed;
      }
    }

    if (!scanResult.decisions.length) return;

    // Re-fetch campaign after any closes to get accurate slot count
    const afterCloses = getCampaign(campaign.id);
    if (!afterCloses || afterCloses.status !== 'active') return;

    const openTickers = new Set(
      afterCloses.trades.filter((t) => t.status === 'open').map((t) => t.ticker),
    );

    // Use a mutable ref so we see updated exposure after each trade
    let liveCampaign = afterCloses;

    for (const decision of scanResult.decisions) {
      if (openTickers.has(decision.ticker)) continue;

      // Re-check slot availability after closes
      const currentOpen = liveCampaign.trades.filter((t) => t.status === 'open').length;
      if (currentOpen >= liveCampaign.config.aggressionLevel) break;

      const opp = report.topOpportunities.find((o) => o.ticker === decision.ticker);
      if (!opp) continue;

      const entryPriceCents = decision.side === 'yes' ? opp.yesAsk : opp.noAsk;
      if (!entryPriceCents || entryPriceCents <= 0) continue;

      const positionDollars = getPositionSize(decision.confidence, liveCampaign);
      if (positionDollars <= 0) continue;

      const count = Math.floor(positionDollars / (entryPriceCents / 100));
      if (count < 1) continue;

      if (campaign.config.mode === 'live') {
        try {
          await kalshi.placeOrder({
            ticker: decision.ticker,
            action: 'buy',
            side: decision.side,
            type: 'limit',
            count,
            yes_price: decision.side === 'yes' ? entryPriceCents : undefined,
            no_price: decision.side === 'no' ? entryPriceCents : undefined,
          });
        } catch (err) {
          if (err instanceof KalshiError &&
            (err.status === 401 || err.status === 403 || err.status === 429)) throw err;
          addCampaignLog(campaign.id, `Order failed ${decision.ticker}: ${(err as Error).message}`, 'error');
          continue;
        }
      }

      const modeTag = campaign.config.mode === 'demo' ? ' [sim]' : '';
      const trade = openCampaignTrade(campaign.id, {
        ticker: decision.ticker,
        side: decision.side,
        entryPrice: entryPriceCents,
        count,
        entryScore: Math.round(decision.confidence),
      });

      addCampaignLog(campaign.id, `Entered ${decision.ticker} ${decision.side.toUpperCase()}${modeTag} @ ${entryPriceCents}¢ — ${decision.reasoning}`, 'info');
      openTickers.add(decision.ticker);
      emit('trade:opened', { trade });

      // Refresh so openExposure is accurate for subsequent sizing.
      const refreshed = getCampaign(campaign.id);
      if (!refreshed) break;
      liveCampaign = refreshed;
    }
  }
}

// ---------------------------------------------------------------------------
// Singleton
// ---------------------------------------------------------------------------

const globalAny = globalThis as unknown as { _autopilot?: Autopilot };
export const autopilot: Autopilot = globalAny._autopilot ?? new Autopilot();
if (!globalAny._autopilot) globalAny._autopilot = autopilot;
export type { Autopilot };

export interface ScoredMarket {
  market: import('./types').Market;
  orderbook: Orderbook;
  rawScore: number;
  weightedScore: number;
  signals: import('./types').SignalScore;
}
