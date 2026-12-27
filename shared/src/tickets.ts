import { z } from 'zod';
export const ticketPriorities = ['LOW', 'NORMAL', 'HIGH', 'CRITICAL'] as const;
export type TicketPriority = (typeof ticketPriorities)[number];
export const ticketPriorityLabels: Record<TicketPriority, string> = {
  LOW: 'Низкий',
  NORMAL: 'Обычный',
  HIGH: 'Высокий',
  CRITICAL: 'Критический',
};
export const ticketTextFields = {
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(20000),
};
export const ticketDeadlineSchema = z.iso.datetime({ offset: true }).nullable();
export const ticketReasonSchema = z.string().trim().min(1).max(2000);
export interface TicketCapabilities {
  edit: boolean;
  deadline: boolean;
  priority: boolean;
  category: boolean;
  accept: boolean;
  assign: boolean;
  transfer: boolean;
  decline: boolean;
  complete: boolean;
  confirm: boolean;
  reject: boolean;
  close: boolean;
  reopen: boolean;
  history: boolean;
  crossOrganizationTransfer: boolean;
}
export interface TicketView {
  id: string;
  organizationId: string | null;
  organizationName: string | null;
  ticketType: 'ORGANIZATION' | 'COMMON';
  title: string;
  description: string;
  status: string;
  priority: TicketPriority;
  category: { id: string; name: string } | null;
  desiredDeadline: string | null;
  overdue: boolean;
  assignee: { id: string; name: string } | null;
  client: { name: string; email?: string; phone?: string | null; companyName?: string | null };
  completedAt: string | null;
  closedAt: string | null;
  closedReason: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  capabilities: TicketCapabilities;
}
export interface TicketPage {
  tickets: TicketView[];
  page: number;
  pageSize: number;
  total: number;
}
export interface TicketHistoryItem {
  id: string;
  oldStatus: string | null;
  newStatus: string;
  actor: { name: string; role: string } | null;
  reason: string | null;
  event: string;
  changes: Record<string, unknown>;
  createdAt: string;
}
export interface TicketChangedEvent {
  ticketId: string;
  organizationId: string | null;
  actorId: string;
  event: string;
  occurredAt: string;
}

export const ticketStatuses = ['NEW', 'IN_PROGRESS', 'AWAITING_CONFIRMATION', 'CLOSED'] as const;
export type TicketStatus = (typeof ticketStatuses)[number];
export const ticketStatusLabels: Record<TicketStatus, string> = {
  NEW: 'Новый',
  IN_PROGRESS: 'В работе',
  AWAITING_CONFIRMATION: 'Ожидает подтверждения',
  CLOSED: 'Закрыт',
};
export const ticketCreateSchema = z
  .object({
    ...ticketTextFields,
    ticketType: z.enum(['ORGANIZATION', 'COMMON']),
    organizationId: z.uuid().optional(),
    categoryId: z
      .string()
      .regex(/^[1-9][0-9]*$/)
      .nullable()
      .optional(),
    priority: z.enum(ticketPriorities),
    desiredDeadline: ticketDeadlineSchema.optional(),
  })
  .strict()
  .refine((v) =>
    v.ticketType === 'COMMON' ? !v.organizationId && !v.categoryId : !!v.organizationId,
  );
export const ticketVersionSchema = z.number().int().min(1).max(4294967294);
export const ticketPatchSchema = z
  .object({
    version: ticketVersionSchema,
    title: ticketTextFields.title.optional(),
    description: ticketTextFields.description.optional(),
    desiredDeadline: ticketDeadlineSchema.optional(),
    priority: z.enum(ticketPriorities).optional(),
    categoryId: z
      .string()
      .regex(/^[1-9][0-9]*$/)
      .nullable()
      .optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 1);
export const ticketActionNames = [
  'accept',
  'assign',
  'transfer',
  'decline',
  'complete',
  'confirm',
  'reject',
  'close',
  'reopen',
  'move',
] as const;
export type TicketAction = (typeof ticketActionNames)[number];
export const ticketActionSchema = z
  .object({
    version: ticketVersionSchema,
    reason: ticketReasonSchema.optional(),
    employeeId: z
      .string()
      .regex(/^[1-9][0-9]*$/)
      .optional(),
    targetOrganizationId: z.uuid().optional(),
    categoryId: z
      .string()
      .regex(/^[1-9][0-9]*$/)
      .nullable()
      .optional(),
  })
  .strict();
export const ticketQuerySchema = z
  .object({
    organizationId: z.uuid().optional(),
    platformReason: z.string().trim().min(10).max(1000).optional(),
    clientId: z.uuid().optional(),
    assigneeId: z.uuid().optional(),
    createdFrom: z.iso.date().optional(),
    createdTo: z.iso.date().optional(),
    page: z.coerce.number().int().min(1).max(1000000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    ticketType: z.enum(['ORGANIZATION', 'COMMON']).optional(),
    status: z.enum(ticketStatuses).optional(),
    priority: z.enum(ticketPriorities).optional(),
    categoryId: z
      .string()
      .regex(/^[1-9][0-9]*$/)
      .optional(),
    pool: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    mine: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    overdue: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
    search: z.string().trim().max(200).optional(),
    sort: z.enum(['created', 'deadline', 'priority']).default('created'),
    direction: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict()
  .refine((q) => !q.createdFrom || !q.createdTo || q.createdFrom <= q.createdTo);
export type TicketQuery = z.infer<typeof ticketQuerySchema>;
export type TicketCreate = z.infer<typeof ticketCreateSchema>;
export type TicketPatch = z.infer<typeof ticketPatchSchema>;
export type TicketActionInput = z.infer<typeof ticketActionSchema>;
export interface TicketEmployeeChoice {
  id: string;
  name: string;
}

export interface TicketStatistics {
  timezone: string;
  currentMonth: string;
  previousMonth: string;
  currentDay: number;
  currentDaily: number[];
  previousDaily: number[];
  completed: number;
  previousCompleted: number;
  inProgress: number;
  peersAverage: number | null;
  employees: { id: string; name: string; active: boolean }[];
  leaders: { id: string; name: string; completed: number }[];
  laggards: { id: string; name: string; completed: number }[];
}
