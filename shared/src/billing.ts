import { z } from 'zod';
export const billingPeriods = ['TRIAL', 'MONTH', 'YEAR'] as const;
export const tariffStates = ['DRAFT', 'PUBLISHED', 'DISABLED', 'DELETED'] as const;
export const billingReason = z.string().trim().min(10).max(1000);
export const tariffTermsSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(4000).nullable(),
    billingPeriod: z.enum(billingPeriods),
    price: z.string().regex(/^(0|[1-9]\d{0,9})\.\d{2}$/),
    currency: z.literal('RUB'),
    employeeLimit: z.number().int().min(0).max(10000),
    features: z
      .object({ tickets: z.boolean(), chat: z.boolean(), attachments: z.boolean() })
      .strict(),
    supportLevel: z.enum(['TRIAL', 'BUSINESS_HOURS', 'PRIORITY']),
  })
  .strict()
  .refine((v) => v.billingPeriod !== 'TRIAL' || v.price === '0.00', 'Trial must be free')
  .refine(
    (v) => v.billingPeriod !== 'TRIAL' || Object.values(v.features).every(Boolean),
    'Trial includes full functionality',
  );
export const tariffCreateSchema = z
  .object({
    code: z.string().regex(/^[a-z][a-z0-9_-]{1,63}$/),
    terms: tariffTermsSchema,
    reason: billingReason,
  })
  .strict();
export const tariffRevisionSchema = z
  .object({
    revision: z.number().int().positive(),
    terms: tariffTermsSchema,
    reason: billingReason,
  })
  .strict();
export const tariffStateSchema = z
  .object({
    revision: z.number().int().positive(),
    status: z.enum(tariffStates),
    reason: billingReason,
  })
  .strict();
export const tariffScheduleSchema = z
  .object({
    revision: z.number().int().positive(),
    at: z.iso.datetime(),
    change: z.enum(['UPDATE', 'DELETE']),
    terms: tariffTermsSchema.optional(),
    reason: billingReason,
  })
  .strict()
  .refine((v) => v.change === 'DELETE' || !!v.terms, 'Terms required');
export type TariffTerms = z.infer<typeof tariffTermsSchema>;
export interface TariffView {
  id: string;
  code: string;
  status: (typeof tariffStates)[number];
  revision: number;
  versionId: string;
  version: number;
  effectiveFrom: string;
  terms: TariffTerms;
}
export const billingPageSchema = z
  .object({
    page: z.coerce.number().int().min(1).max(1000000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();
export const temporaryCapabilityKeys = [
  'access',
  'employeeLimit',
  'tickets',
  'chat',
  'attachments',
] as const;
export const capabilitySchema = z
  .object({
    key: z.enum(temporaryCapabilityKeys),
    value: z.union([z.boolean(), z.number().int().min(0).max(10000)]),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime(),
    reason: billingReason,
  })
  .strict()
  .refine((v) => new Date(v.endsAt) > new Date(v.startsAt), 'Invalid interval')
  .refine(
    (v) => (v.key === 'employeeLimit' ? typeof v.value === 'number' : v.value === true),
    'Only grants/increases are supported',
  );
export interface SubscriptionSummary {
  id: string;
  status: string;
  startsAt: string;
  effectiveStartsAt: string;
  endsAt: string;
  effectiveEndsAt: string;
  tariff: TariffView;
  waiting: boolean;
}
export interface BillingDashboard {
  organizationId: string;
  current: SubscriptionSummary | null;
  renewal: TariffView | null;
  periods: SubscriptionSummary[];
  change: { id: string; status: string; tariff: TariffView } | null;
  active: boolean;
  paused: boolean;
  employeeLimit: number | null;
  usedSeats: number;
  freeSeats: number;
  readOnly: boolean;
  history: unknown[];
  administrativeHistory: unknown[];
  capabilities: {
    id: string;
    key: string;
    value: boolean | number;
    startsAt: string;
    endsAt: string;
    status: string;
    revision: number;
  }[];
}

export const billingStatusLabels: Record<string, string> = {
  DRAFT: 'Черновик',
  PUBLISHED: 'Опубликован',
  DISABLED: 'Отключён',
  DELETED: 'Удалён из каталога',
  TRIAL: 'Пробный период',
  ACTIVE: 'Активна',
  PAUSED: 'Отсчёт приостановлен',
  EXPIRED: 'Срок истёк',
  CANCELLED: 'Отменена',
  REQUESTED: 'Ожидает оплаты',
  FUNDED: 'Оплачено, ожидает начала',
  APPLIED: 'Применено',
  SCHEDULED: 'Запланировано',
  EXECUTED: 'Выполнено',
  FAILED: 'Ошибка',
  REVOKED: 'Отозвано',
};
export const supportLevelLabels: Record<string, string> = {
  TRIAL: 'Ограниченная поддержка',
  BUSINESS_HOURS: 'В рабочие часы',
  PRIORITY: 'Приоритетная поддержка',
};
export const capabilityLabels: Record<string, string> = {
  access: 'Право новых операций',
  employeeLimit: 'Лимит сотрудников',
  tickets: 'Тикеты',
  chat: 'Чат',
  attachments: 'Вложения',
};
