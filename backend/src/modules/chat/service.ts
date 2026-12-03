import { platformPolicy } from '../../platform-policy.js';
import { appendNotificationEvent } from '../notifications/index.js';
import { createHash, randomUUID } from 'node:crypto';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { EventEmitter } from 'node:events';
import { supportQueueAccessReason, type ChatPage, type ChatSupportQueue } from '@insource/shared';
import { chatSendSchema, CHAT_LIMITS } from '@insource/shared';
import type { AuthContext, AuthService } from '../auth/index.js';
import { parse } from '../auth/index.js';
import type { TicketsService } from '../tickets/index.js';
import type { AttachmentsService, UploadFile } from '../attachments/index.js';
import { appendTicketAudit } from '../audit/index.js';
import { AppError } from '../../errors.js';
import { ChatRepository } from './repository.js';
import { participantWrite } from './policy.js';
export interface ChatScope {
  organizationId?: string;
  platformReason?: string;
}
export type CommunicationAccess = Awaited<ReturnType<TicketsService['communicationAccess']>>;
/** Ticket-scoped communication, using the approved stage 5 participant policy. */

export class ChatService {
  private repo = new ChatRepository();
  constructor(
    readonly tickets: TicketsService,
    readonly auth: AuthService,
    readonly attachments: AttachmentsService,
    readonly events: EventEmitter,
  ) {}
  async copyClientAttachments(
    source: string,
    target: string,
    actor: AuthContext,
    tx: PoolConnection,
  ) {
    const files = await this.attachments.clientCopies(
      await this.repo.messageIds(source, tx),
      actor.user.id,
      tx,
    );
    let group: typeof files = [],
      bytes = 0;
    const flush = async () => {
      if (!group.length) return;
      const row = await this.repo.insert(
        {
          publicId: randomUUID(),
          ticket: target,
          user: actor.user.id,
          userPublicId: actor.user.public_id,
          name:
            [actor.user.first_name, actor.user.last_name].filter(Boolean).join(' ') ||
            'Пользователь',
          role: actor.user.role,
          kind: 'SYSTEM',
          body: 'Вложения клиента перенесены из предыдущего обращения.',
          key: randomUUID(),
          digest: createHash('sha256').update(randomUUID()).digest('hex'),
        },
        tx,
      );
      for (const file of group) await this.attachments.reference(file, row.id, actor.user.id, tx);
      group = [];
      bytes = 0;
    };
    for (const file of files) {
      if (
        group.length >= CHAT_LIMITS.files ||
        bytes + Number(file.file_size_bytes) > CHAT_LIMITS.messageBytes
      )
        await flush();
      group.push(file);
      bytes += Number(file.file_size_bytes);
    }
    await flush();
  }
  async supportQueue(actor: AuthContext, before?: string): Promise<ChatSupportQueue> {
    this.auth.authorize(actor, 'platform.read');
    if (actor.user.role !== 'PLATFORM_SUPPORT')
      throw new AppError(403, 'FORBIDDEN', 'Platform support required');
    return this.attachments.db.transaction(async (tx) => {
      await appendTicketAudit(
        tx,
        'ticket.chat.support.queue.viewed',
        actor.user,
        '0',
        null,
        supportQueueAccessReason,
      );
      const items: ChatSupportQueue['items'] = [];
      let cursor = before,
        lastListed: string | null = null;
      while (true) {
        const [requests] = await tx.execute<RowDataPacket[]>(
          `SELECT id,public_id,ticket_id,access_epoch,requested_at,support_user_id
           FROM ticket_chat_support_requests
           WHERE (support_user_id IS NULL OR support_user_id=?) ${cursor ? 'AND id<?' : ''}
           ORDER BY id DESC LIMIT 40`,
          cursor ? [actor.user.id, cursor] : [actor.user.id],
        );
        const tickets = await this.tickets.supportQueueTickets(
          actor,
          requests.map((r) => r.ticket_id),
          tx,
        );
        for (const request of requests) {
          const ticket = tickets.get(request.ticket_id);
          if (!ticket || ticket.chat_access_epoch !== request.access_epoch) continue;
          if (items.length === 20) return { items, nextCursor: lastListed };
          items.push({
            id: request.public_id,
            ticketId: ticket.public_id,
            title: ticket.title,
            requestedAt: request.requested_at.toISOString(),
            state: request.support_user_id ? 'ACTIVE' : 'REQUESTED',
          });
          lastListed = request.id;
        }
        if (requests.length < 40) break;
        cursor = requests.at(-1)!.id;
      }
      return { items, nextCursor: null };
    });
  }
  async requestRow(grant: CommunicationAccess, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT * FROM ticket_chat_support_requests WHERE ticket_id=? AND access_epoch=? FOR UPDATE',
      [grant.id, grant.epoch],
    );
    return r[0];
  }
  async canWrite(actor: AuthContext, grant: CommunicationAccess, tx: PoolConnection) {
    if (participantWrite(actor, grant)) return true;
    if (
      !grant.subscriptionChatAllowed ||
      actor.user.role !== 'PLATFORM_SUPPORT' ||
      actor.user.status !== 'ACTIVE' ||
      actor.user.must_reset_password ||
      !grant.platform ||
      !grant.accepted ||
      grant.status === 'CLOSED' ||
      grant.organizationStatus !== 'ACTIVE'
    )
      return false;
    const row = await this.requestRow(grant, tx);
    return row?.support_user_id === actor.user.id;
  }
  async supportState(actor: AuthContext, grant: CommunicationAccess, tx: PoolConnection) {
    if (!grant.accepted || grant.status === 'CLOSED') return null;
    const row = await this.requestRow(grant, tx);
    if (!row) return null;
    return {
      state: row.support_user_id ? ('ACTIVE' as const) : ('REQUESTED' as const),
      canJoin:
        actor.user.role === 'PLATFORM_SUPPORT' &&
        actor.user.status === 'ACTIVE' &&
        grant.organizationStatus === 'ACTIVE' &&
        !row.support_user_id,
    };
  }
  hint(id: string) {
    for (const listener of this.events.rawListeners('chat.changed.v1'))
      try {
        void Promise.resolve(listener.call(this.events, Object.freeze({ ticketId: id }))).catch(
          () => {},
        );
      } catch {
        /* persistence is authoritative */
      }
  }
  async support(actor: AuthContext, id: string, scope: ChatScope, join: boolean) {
    const result = await this.attachments.db.transaction(async (tx) => {
      const current = { ...actor, user: await this.auth.writable(actor, tx) },
        grant = await this.access(current, id, scope, tx);
      if (!grant.accepted || grant.status === 'CLOSED' || grant.organizationStatus !== 'ACTIVE')
        throw new AppError(403, 'CHAT_READ_ONLY', 'Chat is read only');
      const row = await this.requestRow(grant, tx);
      if (join) {
        if (current.user.role !== 'PLATFORM_SUPPORT' || !grant.platform || !row)
          throw new AppError(403, 'FORBIDDEN', 'Support request required');
        if (row.support_user_id) {
          if (row.support_user_id !== current.user.id)
            throw new AppError(409, 'SUPPORT_ASSIGNED', 'Support already joined');
          return;
        }
        await tx.execute(
          'UPDATE ticket_chat_support_requests SET support_user_id=?,joined_at=UTC_TIMESTAMP(3) WHERE id=?',
          [current.user.id, row.id],
        );
      } else {
        if (!participantWrite(current, grant))
          throw new AppError(403, 'FORBIDDEN', 'Permission denied');
        if (row) return;
        await tx.execute(
          'INSERT INTO ticket_chat_support_requests(public_id,ticket_id,access_epoch,requested_by) VALUES (?,?,?,?)',
          [randomUUID(), grant.id, grant.epoch, current.user.id],
        );
      }
      const name =
        [current.user.first_name, current.user.last_name].filter(Boolean).join(' ') ||
        'Пользователь';
      await this.repo.insert(
        {
          publicId: randomUUID(),
          ticket: grant.id,
          user: current.user.id,
          userPublicId: current.user.public_id,
          name,
          role: current.user.role,
          kind: 'SYSTEM',
          body: join
            ? 'Техническая поддержка присоединилась к переписке.'
            : 'Запрошено участие технической поддержки.',
          key: randomUUID(),
          digest: createHash('sha256').update(randomUUID()).digest('hex'),
        },
        tx,
      );
      if (join)
        await appendNotificationEvent(tx, `support:${id}:${grant.epoch}`, {
          kind: 'support.joined',
          actorId: current.user.id,
          organizationId: grant.organizationId,
          ticketId: id,
          ticketInternalId: grant.id,
          clientId: grant.clientId,
          assigneeId: grant.assigneeId,
          previousAssigneeId: grant.assigneeId,
        });
      await appendTicketAudit(
        tx,
        join ? 'ticket.chat.support.joined' : 'ticket.chat.support.requested',
        current.user,
        grant.id,
        grant.organizationId,
        scope.platformReason || null,
      );
    });
    this.hint(id);
    return result;
  }
  async access(actor: AuthContext, id: string, scope: ChatScope, tx: PoolConnection) {
    const grant = await this.tickets.communicationAccess(actor, id, scope, tx);
    if (!grant.accepted && !grant.owner && !grant.platform)
      throw new AppError(404, 'CHAT_NOT_FOUND', 'Chat not found');
    return grant;
  }
  async read(
    actor: AuthContext,
    id: string,
    scope: ChatScope,
    query: { before?: string; after?: string; limit: number },
  ): Promise<ChatPage> {
    const current = await this.auth.revalidate(actor);
    return this.attachments.db.transaction(async (tx) => {
      const grant = await this.access(current, id, scope, tx);
      const rows = await this.repo.page(grant.id, query.before, query.after, query.limit + 1, tx);
      const hasMore = rows.length > query.limit;
      const selected = query.after ? rows.slice(0, query.limit) : rows.slice(-query.limit);
      const messages = await Promise.all(
        selected.map(async (row) =>
          this.repo.view(row, await this.attachments.forMessage(row.id, tx)),
        ),
      );
      return {
        messages,
        hasMore,
        canRead: true,
        canWrite: await this.canWrite(current, grant, tx),
        canRequestSupport: participantWrite(current, grant),
        support: await this.supportState(current, grant, tx),
      };
    });
  }
  async send(
    actor: AuthContext,
    id: string,
    scope: ChatScope,
    input: unknown,
    files: UploadFile[] = [],
  ) {
    for (let attempt = 0; ; attempt++)
      try {
        return await this.sendOnce(actor, id, scope, input, files);
      } catch (error) {
        if ((error as { code?: string }).code !== 'ER_LOCK_DEADLOCK' || attempt >= 2) throw error;
      }
  }
  async attachmentPolicy(tx?: PoolConnection) {
    const query = tx ?? this.attachments.db.pool;
    const [maxBytes, formats] = await Promise.all([
      platformPolicy(query, 'max_file_size_bytes'),
      platformPolicy(query, 'allowed_mime_types'),
    ]);
    return {
      maxBytes: Math.min(maxBytes, this.auth.config.STORAGE_MAX_BYTES),
      formats: formats.filter((mime) => this.auth.config.STORAGE_ALLOWED_MIME.includes(mime)),
    };
  }
  private async sendOnce(
    actor: AuthContext,
    id: string,
    scope: ChatScope,
    input: unknown,
    files: UploadFile[] = [],
  ) {
    const data = parse(chatSendSchema, input);
    if (
      files.length > CHAT_LIMITS.files ||
      files.reduce((n, f) => n + f.data.length, 0) > CHAT_LIMITS.messageBytes ||
      files.some((f) => f.data.length > CHAT_LIMITS.fileBytes)
    )
      throw new AppError(413, 'FILE_SIZE', 'Attachment limits exceeded');
    if (files.some((f) => !(CHAT_LIMITS.mime as readonly string[]).includes(f.mime)))
      throw new AppError(415, 'FILE_TYPE', 'Unsupported file type');
    if (!data.body.trim() && !files.length)
      throw new AppError(400, 'EMPTY_MESSAGE', 'Message is empty');
    const digest = createHash('sha256')
      .update(
        JSON.stringify({
          body: data.body,
          files: files.map((f) => ({
            name: f.filename,
            mime: f.mime,
            size: f.data.length,
            hash: createHash('sha256').update(f.data).digest('hex'),
          })),
        }),
      )
      .digest('hex');
    const tx = await this.attachments.db.connection();
    const keys: string[] = [];
    let locked = false,
      committed = false;
    try {
      await tx.beginTransaction();
      const current = { ...actor, user: await this.auth.writable(actor, tx) };
      const grant = await this.access(current, id, scope, tx);
      if (!(await this.canWrite(current, grant, tx)))
        throw new AppError(403, 'CHAT_READ_ONLY', 'Chat is read only');
      const old = await this.repo.existing(grant.id, current.user.id, data.clientMessageId, tx);
      if (old) {
        if (old.request_digest !== digest)
          throw new AppError(409, 'MESSAGE_CONFLICT', 'Message identifier already used');
        const message = this.repo.view(old, await this.attachments.forMessage(old.id, tx));
        await tx.commit();
        committed = true;
        return { message, replayed: true };
      }
      if (files.length && !grant.subscriptionAttachmentsAllowed)
        throw new AppError(403, 'FEATURE_UNAVAILABLE', 'Attachments unavailable');
      if (files.length) {
        const { maxBytes, formats } = await this.attachmentPolicy(tx);
        if (files.some((file) => file.data.length > maxBytes))
          throw new AppError(413, 'FILE_SIZE', 'Attachment policy limits exceeded');
        if (files.some((file) => !formats.some((mime) => mime === file.mime)))
          throw new AppError(415, 'FILE_TYPE', 'Unsupported file type');
      }
      if (files.length) {
        await this.attachments.lock(tx);
        locked = true;
      }
      const name =
        [current.user.first_name, current.user.last_name].filter(Boolean).join(' ') ||
        'Пользователь';
      const row = await this.repo.insert(
        {
          publicId: randomUUID(),
          ticket: grant.id,
          user: current.user.id,
          userPublicId: current.user.public_id,
          name,
          role: current.user.role,
          kind: current.user.role === 'PLATFORM_SUPPORT' ? 'SUPPORT' : 'TEXT',
          body: data.body,
          key: data.clientMessageId,
          digest,
        },
        tx,
      );
      await this.attachments.add(row.id, current.user.id, files, tx, keys);
      const message = this.repo.view(row, await this.attachments.forMessage(row.id, tx));
      await appendNotificationEvent(tx, `message:${row.public_id}`, {
        kind: 'message',
        actorId: current.user.id,
        organizationId: grant.organizationId,
        ticketId: id,
        ticketInternalId: grant.id,
        clientId: grant.clientId,
        assigneeId: grant.assigneeId,
        previousAssigneeId: grant.assigneeId,
        messageId: row.public_id,
      });
      await appendTicketAudit(tx, 'ticket.chat.sent', current.user, grant.id, grant.organizationId);
      await tx.commit();
      committed = true;
      this.hint(id);
      return { message, replayed: false };
    } catch (error) {
      if (!committed) {
        await tx.rollback();
        for (const key of keys) await this.attachments.storage.delete(key).catch(() => {});
      }
      throw error;
    } finally {
      try {
        if (locked) await this.attachments.unlock(tx);
      } finally {
        tx.release();
      }
    }
  }
  async attachment(
    actor: AuthContext,
    id: string,
    scope: ChatScope,
    attachmentId: string,
    download = false,
  ) {
    const current = await this.auth.revalidate(actor);
    return this.attachments.db.transaction(async (tx) => {
      const grant = await this.access(current, id, scope, tx),
        row = await this.attachments.lookup(attachmentId, tx);
      if (!row || !(await this.repo.message(row.message_id, grant.id, tx)))
        throw new AppError(404, 'ATTACHMENT_NOT_FOUND', 'Attachment not found');
      if (grant.platform)
        await appendTicketAudit(
          tx,
          'ticket.attachment.read',
          current.user,
          grant.id,
          grant.organizationId,
          scope.platformReason || null,
        );
      const metadata = this.attachments.view(row);
      if (!download) return { metadata };
      try {
        return { metadata, data: await this.attachments.storage.download(row.storage_key) };
      } catch {
        throw new AppError(503, 'FILE_UNAVAILABLE', 'File unavailable');
      }
    });
  }
}
