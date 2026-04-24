// Server-side pub/sub event bus. Powers SSE endpoints that feed the
// dashboard in real time. One singleton per Node process.

import { EventEmitter } from 'events';

import type { AutopilotEvent, EventType } from './types';

const CHANNEL = 'autopilot';
const BUFFER_SIZE = 100;

class AutopilotEventBus {
  private readonly emitter = new EventEmitter();
  private readonly buffer: AutopilotEvent[] = [];

  constructor() {
    // We can have many SSE connections; raise the limit so Node doesn't warn.
    this.emitter.setMaxListeners(0);
  }

  emit(type: EventType, payload: unknown): void {
    const event: AutopilotEvent = { type, payload, ts: Date.now() };
    this.buffer.push(event);
    if (this.buffer.length > BUFFER_SIZE) {
      this.buffer.splice(0, this.buffer.length - BUFFER_SIZE);
    }
    this.emitter.emit(CHANNEL, event);
  }

  /**
   * Subscribe to every future event. Returns an unsubscribe fn.
   * Callers that want the backlog should call `replay()` first.
   */
  subscribe(callback: (event: AutopilotEvent) => void): () => void {
    this.emitter.on(CHANNEL, callback);
    return () => {
      this.emitter.off(CHANNEL, callback);
    };
  }

  /** Snapshot of the last N events for a newly-connected client. */
  replay(): AutopilotEvent[] {
    return [...this.buffer];
  }
}

// Re-use the same bus across hot reloads in dev so SSE connections stay
// meaningful between file changes.
const globalAny = globalThis as unknown as {
  __kalshiEventBus?: AutopilotEventBus;
};

export const eventBus: AutopilotEventBus =
  globalAny.__kalshiEventBus ?? new AutopilotEventBus();

if (!globalAny.__kalshiEventBus) {
  globalAny.__kalshiEventBus = eventBus;
}

/** Convenience wrapper matching the spec's module-level `emit`. */
export function emit(type: EventType, payload: unknown): void {
  eventBus.emit(type, payload);
}

/** Convenience wrapper matching the spec's module-level `subscribe`. */
export function subscribe(
  callback: (event: AutopilotEvent) => void,
): () => void {
  return eventBus.subscribe(callback);
}
