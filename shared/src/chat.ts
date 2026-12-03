import { z } from 'zod';
export const chatSendSchema = z
  .object({ clientMessageId: z.uuid(), body: z.string().max(16000) })
  .strict();
export const chatQuerySchema = z
  .object({
    organizationId: z.uuid().optional(),
    platformReason: z.string().trim().min(10).max(1000).optional(),
    before: z
      .string()
      .regex(/^[1-9][0-9]{0,19}$/)
      .optional(),
    after: z
      .string()
      .regex(/^[1-9][0-9]{0,19}$/)
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
  })
  .strict()
  .refine((v) => !(v.before && v.after));
export interface AttachmentView {
  id: string;
  filename: string;
  mime: string;
  size: number;
}
export interface ChatMessage {
  id: string;
  cursor: string;
  clientMessageId: string | null;
  author: { id: string | null; name: string; role: string };
  type: 'TEXT' | 'SYSTEM' | 'SUPPORT';
  body: string;
  createdAt: string;
  attachments: AttachmentView[];
}
export interface ChatPage {
  messages: ChatMessage[];
  hasMore: boolean;
  canWrite: boolean;
  canRead: boolean;
  canRequestSupport: boolean;
  support: { state: 'REQUESTED' | 'ACTIVE'; canJoin: boolean } | null;
}
export interface ChatHint {
  ticketId: string;
}

export const CHAT_LIMITS = {
  fileBytes: 10 * 1024 * 1024,
  messageBytes: 25 * 1024 * 1024,
  files: 5,
  mime: ['image/png', 'image/jpeg', 'application/pdf', 'text/plain'],
} as const;

export interface ChatSupportQueue {
  items: {
    id: string;
    ticketId: string;
    title: string;
    requestedAt: string;
    state: 'REQUESTED' | 'ACTIVE';
  }[];
  nextCursor: string | null;
}

export const supportQueueAccessReason = 'Обработка запроса на участие технической поддержки';
