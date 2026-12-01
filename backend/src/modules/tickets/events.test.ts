import { EventEmitter } from 'node:events';
import { expect, it } from 'vitest';
import { publishTicketEvent } from './events.js';
import { ticketTextFields, ticketDeadlineSchema } from '@insource/shared';
it('rejects empty or oversized ticket text and dates without timezone', () => {
  expect(ticketTextFields.title.safeParse('   ').success).toBe(false);
  expect(ticketTextFields.description.safeParse('x'.repeat(20001)).success).toBe(false);
  expect(ticketDeadlineSchema.safeParse('2026-11-22T10:00:00').success).toBe(false);
  expect(ticketDeadlineSchema.safeParse('2026-11-22T10:00:00+07:00').success).toBe(true);
});
it('integration listener failures do not turn an already committed operation into an HTTP failure', () => {
  const events = new EventEmitter();
  events.on('tickets.changed.v1', () => {
    throw new Error('Future notification service failed');
  });
  expect(() =>
    publishTicketEvent(events, {
      ticketId: 'fixture',
      organizationId: null,
      actorId: 'actor',
      event: 'fixture.event',
      occurredAt: new Date().toISOString(),
    }),
  ).not.toThrow();
});
it('domain event recipients cannot mutate the shared event payload', () => {
  const events = new EventEmitter();
  let immutable = false;
  events.on('tickets.changed.v1', (payload) => {
    immutable = Object.isFrozen(payload);
  });
  publishTicketEvent(events, {
    ticketId: 'fixture',
    organizationId: null,
    actorId: 'actor',
    event: 'fixture.event',
    occurredAt: new Date().toISOString(),
  });
  expect(immutable).toBe(true);
});
it('an async failed subscriber does not prevent other subscribers receiving the committed event', async () => {
  const events = new EventEmitter();
  let delivered = 0;
  events.on('tickets.changed.v1', async () => {
    throw new Error('Async listener unavailable');
  });
  events.once('tickets.changed.v1', () => {
    delivered++;
  });
  const event = {
    ticketId: 'fixture',
    organizationId: null,
    actorId: 'actor',
    event: 'fixture.event',
    occurredAt: new Date().toISOString(),
  };
  publishTicketEvent(events, event);
  publishTicketEvent(events, event);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(delivered).toBe(1);
});
