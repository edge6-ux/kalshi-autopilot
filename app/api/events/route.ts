export const dynamic = 'force-dynamic';

export async function GET() {
  const { eventBus } = await import('@/lib/events');

  // Capture the unsubscribe fn in a closure shared between start and cancel.
  let unsubscribe: (() => void) | null = null;

  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();

      const send = (data: string) => {
        try {
          controller.enqueue(encoder.encode(data));
        } catch {
          // Controller may already be closed if the client disconnected
          // between events — safe to ignore.
        }
      };

      // Replay the last 100 events so a freshly-loaded dashboard isn't blank.
      const backlog = eventBus.replay();
      for (const event of backlog) {
        send(`data: ${JSON.stringify(event)}\n\n`);
      }

      // Subscribe to all future events and keep the cleanup fn in scope.
      unsubscribe = eventBus.subscribe((event) => {
        send(`data: ${JSON.stringify(event)}\n\n`);
      });
    },

    cancel() {
      // Called when the client disconnects. Clean up the subscription so the
      // event bus doesn't retain a reference to this dead stream.
      unsubscribe?.();
      unsubscribe = null;
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      // Disable response buffering on nginx / Vercel edge.
      'X-Accel-Buffering': 'no',
    },
  });
}
