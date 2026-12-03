import { z } from 'zod';
const id = z.string().regex(/^[1-9][0-9]*$/);
const facts = {
  actorId: id,
  organizationId: id.nullable(),
  ticketId: z.uuid(),
  ticketInternalId: id,
  clientId: id,
  assigneeId: id.nullable(),
  previousAssigneeId: id.nullable(),
};
export const billingNotices = [
  'TARIFF_CHANGE_7',
  'TARIFF_DELETE_SCHEDULED',
  'TARIFF_DELETE_CANCELLED',
  'PAUSE_STARTED',
  'PAUSE_ENDED',
  'CAPABILITY_GRANTED',
  'CAPABILITY_EXPIRING',
  'CAPABILITY_EXPIRED',
  'CAPABILITY_REVOKED',
] as const;
export const notificationEventSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('export.completed'),
      organizationId: id,
      actorId: z.null(),
      recipientId: id,
      exportId: z.uuid(),
      details: z.string().max(1000),
    })
    .strict(),
  z
    .object({
      kind: z.literal('organization.archive'),
      organizationId: id,
      actorId: id,
      recipientId: id,
      role: z.enum(['CLIENT', 'ORG_DIRECTOR', 'ORG_EMPLOYEE']),
      notice: z.enum(['ORGANIZATION_ARCHIVED', 'ORGANIZATION_RESTORED']),
      details: z.string().max(4000),
    })
    .strict(),
  z
    .object({
      kind: z.literal('billing'),
      organizationId: id,
      actorId: id.nullable(),
      notice: z.enum(billingNotices),
      details: z.string().max(4000),
    })
    .strict(),
  z
    .object({
      kind: z.literal('ticket'),
      ...facts,
      action: z.enum([
        'ACCEPT',
        'ASSIGN',
        'TRANSFER',
        'DECLINE',
        'COMPLETE',
        'REJECT',
        'CONFIRM',
        'CLOSE',
        'UPDATED',
      ]),
      directorAction: z.boolean(),
      deadlineChanged: z.boolean().default(false),
      categoryChanged: z.boolean().default(false),
    })
    .strict(),
  z.object({ kind: z.literal('message'), ...facts, messageId: z.uuid() }).strict(),
  z.object({ kind: z.literal('support.joined'), ...facts }).strict(),
  z
    .object({
      kind: z.literal('connection'),
      organizationId: id,
      clientId: id,
      actorId: id,
      status: z.enum(['PENDING', 'CONNECTED', 'REJECTED']),
      reviewed: z.boolean(),
    })
    .strict(),
  // Future producers only; no subscription/invitation business flow is created by stage 6.
  z
    .object({
      kind: z.literal('subscription'),
      organizationId: id,
      actorId: id.nullable(),
      notice: z.enum(['EXPIRING_7', 'EXPIRING_1', 'EXPIRED']),
    })
    .strict(),
  z
    .object({ kind: z.literal('client.invited'), organizationId: id, clientId: id, actorId: id })
    .strict(),
]);
export type NotificationEvent = z.infer<typeof notificationEventSchema>;
export const notificationTypes = [
  'EXPORT_COMPLETED',
  'ORGANIZATION_ARCHIVED',
  'ORGANIZATION_RESTORED',
  'TICKET_ACCEPTED',
  'ASSIGNEE_CHANGED',
  'EMPLOYEE_DECLINED',
  'CHAT_MESSAGE',
  'AWAITING_CONFIRMATION',
  'TICKET_CLOSED',
  'CONNECTION_APPROVED',
  'CONNECTION_REJECTED',
  'CLIENT_CONNECTED',
  'CLIENT_REQUESTED',
  'EMPLOYEE_ASSIGNED',
  'EMPLOYEE_TRANSFERRED',
  'DEADLINE_CHANGED',
  'CLIENT_REJECTED',
  'CLIENT_CONFIRMED',
  'DIRECTOR_CLOSED',
  'IMPORTANT_CHANGED',
  'SUPPORT_JOINED',
  'SUBSCRIPTION_EXPIRING_7',
  'SUBSCRIPTION_EXPIRING_1',
  'SUBSCRIPTION_EXPIRED',
  'CLIENT_INVITED',
  ...billingNotices,
] as const;
export type NotificationType = (typeof notificationTypes)[number];
export const notificationLabels: Record<NotificationType, string> = {
  EXPORT_COMPLETED: 'Экспорт организации завершён',
  ORGANIZATION_ARCHIVED: 'Организация архивирована',
  ORGANIZATION_RESTORED: 'Организация восстановлена',
  TARIFF_CHANGE_7: 'Через 7 дней изменятся условия тарифа',
  TARIFF_DELETE_SCHEDULED: 'Запланировано удаление тарифа',
  TARIFF_DELETE_CANCELLED: 'Удаление тарифа отменено',
  PAUSE_STARTED: 'Отсчёт платной подписки приостановлен',
  PAUSE_ENDED: 'Отсчёт платной подписки возобновлён',
  CAPABILITY_GRANTED: 'Предоставлена временная возможность',
  CAPABILITY_EXPIRING: 'Временная возможность заканчивается через день',
  CAPABILITY_EXPIRED: 'Временная возможность закончилась',
  CAPABILITY_REVOKED: 'Временная возможность отозвана',
  TICKET_ACCEPTED: 'Заявка принята в работу',
  ASSIGNEE_CHANGED: 'Изменился исполнитель заявки',
  EMPLOYEE_DECLINED: 'Сотрудник отказался от заявки',
  CHAT_MESSAGE: 'Новое сообщение в заявке',
  AWAITING_CONFIRMATION: 'Ожидается подтверждение выполнения',
  TICKET_CLOSED: 'Заявка закрыта',
  CONNECTION_APPROVED: 'Подключение одобрено',
  CONNECTION_REJECTED: 'Подключение отклонено',
  CLIENT_CONNECTED: 'Подключился новый клиент',
  CLIENT_REQUESTED: 'Запрос клиента на подключение',
  EMPLOYEE_ASSIGNED: 'Вам назначена заявка',
  EMPLOYEE_TRANSFERRED: 'Ваша заявка передана другому сотруднику',
  DEADLINE_CHANGED: 'Изменён желаемый срок заявки',
  CLIENT_REJECTED: 'Клиент вернул заявку на доработку',
  CLIENT_CONFIRMED: 'Клиент подтвердил выполнение',
  DIRECTOR_CLOSED: 'Директор закрыл заявку',
  IMPORTANT_CHANGED: 'Директор изменил категорию заявки',
  SUPPORT_JOINED: 'К переписке присоединилась поддержка',
  SUBSCRIPTION_EXPIRING_7: 'Подписка заканчивается через 7 дней',
  SUBSCRIPTION_EXPIRING_1: 'Подписка заканчивается через 1 день',
  SUBSCRIPTION_EXPIRED: 'Подписка закончилась',
  CLIENT_INVITED: 'Приглашение от организации',
};
export const notificationQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(1000000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    state: z.enum(['all', 'unread', 'read']).default('all'),
    direction: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict();
export interface NotificationView {
  id: string;
  type: NotificationType | 'UNAVAILABLE';
  title: string;
  createdAt: string;
  readAt: string | null;
  isRead: boolean;
  target: string | null;
  details?: string;
}
export interface NotificationPage {
  notifications: NotificationView[];
  page: number;
  pageSize: number;
  total: number;
  unreadCount: number;
  readOnly: boolean;
}
