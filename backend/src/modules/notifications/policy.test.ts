import { it, expect } from 'vitest';
import { notificationRecipients } from './policy.js';
import { notificationEventSchema } from '@insource/shared';
import type { NotificationEvent } from '@insource/shared';
const facts = {
  actorId: '3',
  organizationId: '10',
  ticketId: '00000000-0000-4000-8000-000000000001',
  ticketInternalId: '20',
  clientId: '1',
  assigneeId: '2',
  previousAssigneeId: '2',
};
it('message matrix excludes author/director and never targets whole organizations', () => {
  expect(
    notificationRecipients({ kind: 'message', ...facts, messageId: facts.ticketId }, '4'),
  ).toEqual([
    { userId: '1', type: 'CHAT_MESSAGE' },
    { userId: '2', type: 'CHAT_MESSAGE' },
  ]);
  expect(
    notificationRecipients(
      { kind: 'message', ...facts, actorId: '1', messageId: facts.ticketId },
      '4',
    ),
  ).toEqual([{ userId: '2', type: 'CHAT_MESSAGE' }]);
});
it('support falls back to director only when there is no assignee', () => {
  expect(
    notificationRecipients({ kind: 'support.joined', ...facts, assigneeId: null }, '4').map(
      (r) => r.userId,
    ),
  ).toEqual(['1', '4']);
});
it('priority-only updates and own actions do not generate notices', () => {
  expect(
    notificationRecipients(
      {
        kind: 'ticket',
        ...facts,
        action: 'UPDATED',
        directorAction: true,
        deadlineChanged: false,
        categoryChanged: false,
      },
      '4',
    ),
  ).toEqual([]);
  expect(
    notificationRecipients(
      {
        kind: 'ticket',
        ...facts,
        actorId: '2',
        action: 'CONFIRM',
        directorAction: false,
        deadlineChanged: false,
        categoryChanged: false,
      },
      '4',
    ),
  ).toEqual([]);
});
it('future subscription/invitation contracts have bounded recipients without scheduling fake events', () => {
  for (const notice of ['EXPIRING_7', 'EXPIRING_1', 'EXPIRED'] as const) {
    const event: NotificationEvent = {
      kind: 'subscription',
      organizationId: '10',
      actorId: null,
      notice,
    };
    expect(notificationRecipients(event, '4')).toHaveLength(1);
  }
  expect(
    notificationRecipients(
      { kind: 'client.invited', organizationId: '10', actorId: '3', clientId: '1' },
      '4',
    ),
  ).toEqual([{ userId: '1', type: 'CLIENT_INVITED' }]);
});
it('unknown events, arbitrary recipient lists and payload bodies fail validation', () => {
  expect(
    notificationEventSchema.safeParse({
      kind: 'ticket',
      ...facts,
      action: 'CREATED',
      directorAction: false,
    }).success,
  ).toBe(false);
  expect(
    notificationEventSchema.safeParse({
      kind: 'message',
      ...facts,
      messageId: facts.ticketId,
      recipients: ['99'],
      body: 'secret',
    }).success,
  ).toBe(false);
});
