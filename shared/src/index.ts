import { z } from 'zod';
export const API_PREFIX = '/api/v1';
export const healthSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  service: z.literal('insource'),
  dependencies: z.object({ mysql: z.boolean(), redis: z.boolean() }),
});
export type HealthResponse = z.infer<typeof healthSchema>;
export interface ApiErrorBody {
  error: { code: string; message: string; requestId: string };
}
export const pingSchema = z.object({ message: z.string().max(100) });
export type Ping = z.infer<typeof pingSchema>;
export const smokeJobSchema = z.object({
  message: z.string().max(100),
  failUntilAttempt: z.number().int().min(0).max(2).default(0),
});
export type SmokeJob = z.infer<typeof smokeJobSchema>;
export interface ServerEvents {
  'system:pong': (data: Ping) => void;
  'notifications:changed': () => void;
  'chat:changed': (data: { ticketId: string }) => void;
  'chat:revoked': (data: { ticketId: string }) => void;
}
export interface ClientEvents {
  'system:ping': (data: Ping) => void;
  'chat:subscribe': (
    data: { ticketId: string; organizationId?: string; platformReason?: string },
    ack: (result: { ok: boolean }) => void,
  ) => void;
  'chat:unsubscribe': () => void;
}

export * from './identity.js';

export * from './organizations.js';
export * from './tickets.js';

export * from './chat.js';
export * from './notifications.js';

export * from './billing.js';
export * from './registration.js';

export * from './ratings.js';
