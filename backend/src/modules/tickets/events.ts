import type { EventEmitter } from 'node:events';
import type { TicketChangedEvent } from '@insource/shared';
import type { Logger } from 'pino';
/** Best-effort in-process events after commit. Isolate both sync and async listeners. */
export function publishTicketEvent(
  events: EventEmitter,
  event: TicketChangedEvent,
  logger?: Logger,
) {
  const payload = Object.freeze({ ...event });
  for (const listener of events.rawListeners('tickets.changed.v1'))
    try {
      const result = listener.call(events, payload);
      void Promise.resolve(result).catch(() =>
        logger?.error('Ticket event listener failed after commit'),
      );
    } catch {
      logger?.error('Ticket event listener failed after commit');
    }
}
