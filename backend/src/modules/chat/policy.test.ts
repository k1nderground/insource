import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { chatSendSchema, chatQuerySchema } from '@insource/shared';
import type { Role } from '@insource/shared';
import type { AuthContext } from '../auth/index.js';
import type { CommunicationAccess } from './service.js';
import { participantWrite } from './policy.js';
const actor = (role: Role, status: 'ACTIVE' | 'BLOCKED' = 'ACTIVE') =>
  ({ user: { id: '7', role, status, must_reset_password: 0 } }) as AuthContext;
const grant: CommunicationAccess = {
  id: '1',
  subscriptionChatAllowed: true,
  subscriptionAttachmentsAllowed: true,
  clientId: '1',
  publicId: randomUUID(),
  organizationId: '2',
  organizationStatus: 'ACTIVE',
  status: 'IN_PROGRESS',
  assigneeId: '7',
  owner: false,
  platform: false,
  epoch: 0,
  accepted: true,
  writableMembership: true,
};
it('separates participant writing from employee visibility and platform reading', () => {
  expect(participantWrite(actor('CLIENT'), { ...grant, owner: true })).toBe(true);
  expect(participantWrite(actor('ORG_DIRECTOR'), grant)).toBe(true);
  expect(participantWrite(actor('ORG_EMPLOYEE'), grant)).toBe(true);
  expect(participantWrite(actor('ORG_EMPLOYEE'), { ...grant, assigneeId: '8' })).toBe(false);
  for (const role of ['PLATFORM_SUPPORT', 'PLATFORM_ADMIN'] as const)
    expect(participantWrite(actor(role), { ...grant, platform: true })).toBe(false);
});
it('makes closed, blocked, unaccepted common and disconnected membership read-only', () => {
  for (const patch of [
    { status: 'CLOSED' },
    { accepted: false },
    { organizationStatus: 'BLOCKED' },
    { organizationStatus: 'ARCHIVED' },
    { writableMembership: false },
  ])
    expect(participantWrite(actor('ORG_DIRECTOR'), { ...grant, ...patch })).toBe(false);
  expect(participantWrite(actor('ORG_DIRECTOR', 'BLOCKED'), grant)).toBe(false);
});
it('rejects forged message identities and unbounded or ambiguous pagination', () => {
  expect(
    chatSendSchema.safeParse({ clientMessageId: randomUUID(), body: 'safe', senderId: 'forged' })
      .success,
  ).toBe(false);
  expect(chatSendSchema.safeParse({ clientMessageId: 'invalid', body: 'safe' }).success).toBe(
    false,
  );
  expect(chatQuerySchema.safeParse({ before: '1', after: '2' }).success).toBe(false);
  expect(chatQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
  expect(chatQuerySchema.safeParse({ before: '-1' }).success).toBe(false);
});
