import type { NotificationEvent, NotificationType } from '@insource/shared';
export interface NotificationRecipient {
  userId: string;
  type: NotificationType;
}
export function notificationRecipients(
  event: NotificationEvent,
  directorId: string | null,
): NotificationRecipient[] {
  const recipients: NotificationRecipient[] = [];
  const add = (id: string | null, type: NotificationType) => {
    if (id && id !== event.actorId && !recipients.some((r) => r.userId === id && r.type === type))
      recipients.push({ userId: id, type });
  };
  if (event.kind === 'export.completed') add(event.recipientId, 'EXPORT_COMPLETED');
  else if (event.kind === 'organization.archive') add(event.recipientId, event.notice);
  else if (event.kind === 'billing') add(directorId, event.notice);
  else if (event.kind === 'connection') {
    if (event.status === 'PENDING') add(directorId, 'CLIENT_REQUESTED');
    if (event.status === 'CONNECTED') add(directorId, 'CLIENT_CONNECTED');
    if (event.reviewed)
      add(
        event.clientId,
        event.status === 'CONNECTED' ? 'CONNECTION_APPROVED' : 'CONNECTION_REJECTED',
      );
  } else if (event.kind === 'subscription') add(directorId, `SUBSCRIPTION_${event.notice}`);
  else if (event.kind === 'client.invited') add(event.clientId, 'CLIENT_INVITED');
  else if (event.kind === 'message') {
    add(event.clientId, 'CHAT_MESSAGE');
    add(event.assigneeId, 'CHAT_MESSAGE');
  } else if (event.kind === 'support.joined') {
    add(event.clientId, 'SUPPORT_JOINED');
    add(event.assigneeId || directorId, 'SUPPORT_JOINED');
  } else {
    switch (event.action) {
      case 'ACCEPT':
        add(event.clientId, 'TICKET_ACCEPTED');
        break;
      case 'ASSIGN':
      case 'TRANSFER':
        if (event.assigneeId !== event.previousAssigneeId)
          add(event.clientId, event.previousAssigneeId ? 'ASSIGNEE_CHANGED' : 'TICKET_ACCEPTED');
        add(event.assigneeId, 'EMPLOYEE_ASSIGNED');
        if (event.previousAssigneeId !== event.assigneeId)
          add(event.previousAssigneeId, 'EMPLOYEE_TRANSFERRED');
        break;
      case 'DECLINE':
        add(event.clientId, 'EMPLOYEE_DECLINED');
        break;
      case 'COMPLETE':
        add(event.clientId, 'AWAITING_CONFIRMATION');
        break;
      case 'REJECT':
        add(event.assigneeId, 'CLIENT_REJECTED');
        add(directorId, 'CLIENT_REJECTED');
        break;
      case 'CONFIRM':
        add(event.assigneeId, 'CLIENT_CONFIRMED');
        break;
      case 'CLOSE':
        add(event.clientId, 'TICKET_CLOSED');
        if (event.directorAction) add(event.assigneeId, 'DIRECTOR_CLOSED');
        break;
      case 'UPDATED':
        if (event.deadlineChanged) add(event.assigneeId, 'DEADLINE_CHANGED');
        if (event.categoryChanged && event.directorAction)
          add(event.assigneeId, 'IMPORTANT_CHANGED');
        break;
    }
  }
  return recipients;
}
