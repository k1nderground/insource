import type { AuthContext } from '../auth/index.js';
import type { CommunicationAccess } from './service.js';
export function participantWrite(actor: AuthContext, grant: CommunicationAccess) {
  if (
    !grant.subscriptionChatAllowed ||
    actor.user.status !== 'ACTIVE' ||
    actor.user.must_reset_password ||
    !grant.accepted ||
    grant.status === 'CLOSED' ||
    grant.organizationStatus !== 'ACTIVE'
  )
    return false;
  if (grant.platform || !grant.writableMembership) return false;
  return (
    grant.owner ||
    actor.user.role === 'ORG_DIRECTOR' ||
    (actor.user.role === 'ORG_EMPLOYEE' && grant.assigneeId === actor.user.id)
  );
}
