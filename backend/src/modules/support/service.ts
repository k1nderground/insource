import { randomUUID } from 'node:crypto';
import type { PoolConnection, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import type { ChatPage, ChatMessage } from '@insource/shared';
import type { Database } from '../../database/index.js';
import type { AuthService, AuthContext } from '../auth/index.js';
import { appendAdminAudit } from '../audit/index.js';
import { AppError } from '../../errors.js';
export class SupportService {
  constructor(
    readonly db: Database,
    readonly auth: AuthService,
  ) {}
  private platform(actor: AuthContext) {
    return ['PLATFORM_SUPPORT', 'PLATFORM_ADMIN'].includes(actor.user.role);
  }
  async own(actor: AuthContext, create = false) {
    actor = await this.auth.revalidate(actor);
    return this.db.transaction(async (tx) => {
      if (create) await this.auth.writable(actor, tx);
      else await this.auth.users.byId(actor.user.id, tx);
      let [rows] = await tx.execute<RowDataPacket[]>(
        'SELECT public_id FROM support_conversations WHERE user_id=?',
        [actor.user.id],
      );
      if (!rows.length && create) {
        const id = randomUUID();
        await tx.execute('INSERT INTO support_conversations(public_id,user_id) VALUES(?,?)', [
          id,
          actor.user.id,
        ]);
        rows = [{ public_id: id } as RowDataPacket];
      }
      if (create && rows[0]) {
        const [convs] = await tx.execute<RowDataPacket[]>(
          'SELECT id FROM support_conversations WHERE public_id=?',
          [rows[0].public_id],
        );
        await tx.execute(
          'INSERT INTO support_sessions(conversation_id,auth_session_id) VALUES(?,?) ON DUPLICATE KEY UPDATE id=id',
          [convs[0]!.id, actor.sessionId],
        );
      }
      return {
        conversationId: rows[0]?.public_id ?? null,
        readOnly: actor.user.status === 'BLOCKED',
      };
    });
  }
  async list(actor: AuthContext, page: number) {
    actor = await this.auth.revalidate(actor);
    if (!this.platform(actor)) throw new AppError(403, 'FORBIDDEN', 'Support access required');
    return this.db.transaction(async (tx) => {
      const [rows] = await tx.query<RowDataPacket[]>(
        'SELECT c.id,c.public_id,c.user_id,c.updated_at FROM support_conversations c ORDER BY c.updated_at DESC,c.id DESC LIMIT 21 OFFSET ? ',
        [(page - 1) * 20],
      );
      const items = [];
      for (const row of rows.slice(0, 20)) {
        const user = await this.auth.users.byId(String(row.user_id), tx);
        items.push({
          id: row.public_id,
          name: [user?.first_name, user?.last_name].filter(Boolean).join(' ') || 'Пользователь',
          updatedAt: row.updated_at,
          preview: 'Обращение в техническую поддержку',
        });
      }
      return { items, page, hasNext: rows.length > 20 };
    });
  }
  private async access(
    actor: AuthContext,
    id: string,
    reason: string | undefined,
    tx: PoolConnection,
    write = false,
  ) {
    if (write) actor.user = await this.auth.writable(actor, tx);
    const [rows] = await tx.execute<RowDataPacket[]>(
      'SELECT id,user_id FROM support_conversations WHERE public_id=? FOR UPDATE',
      [id],
    );
    const conversation = rows[0];
    if (!conversation) throw new AppError(404, 'NOT_FOUND', 'Conversation not found');
    const own = String(conversation.user_id) === actor.user.id;
    if (!own && !this.platform(actor))
      throw new AppError(404, 'NOT_FOUND', 'Conversation not found');
    if (!own && (!reason || reason.trim().length < 10))
      throw new AppError(400, 'INVALID_INPUT', 'Access reason required');
    if (write && !own && actor.user.role !== 'PLATFORM_SUPPORT')
      throw new AppError(403, 'FORBIDDEN', 'Read only');
    if (!own)
      await appendAdminAudit(
        tx,
        write ? 'admin.support.message' : 'admin.support.read',
        actor.user,
        { type: 'SUPPORT_CONVERSATION', id: String(conversation.id) },
        reason!,
      );
    return { conversation, own };
  }
  async read(
    actor: AuthContext,
    id: string,
    scope: { platformReason?: string; before?: string; after?: string; limit: number },
  ): Promise<ChatPage> {
    actor = await this.auth.revalidate(actor);
    return this.db.transaction(async (tx) => {
      const { conversation, own } = await this.access(actor, id, scope.platformReason, tx);
      const [sessions] = await tx.execute<RowDataPacket[]>(
        'SELECT id FROM support_sessions WHERE conversation_id=? AND auth_session_id=?',
        [conversation.id, actor.sessionId],
      );
      if (own && !sessions.length)
        return {
          messages: [],
          hasMore: false,
          canRead: true,
          canWrite: actor.user.status !== 'BLOCKED',
          canRequestSupport: false,
          support: null,
        };
      const binds: unknown[] = [conversation.id];
      let where = 'conversation_id=?';
      if (own) {
        where += ' AND support_session_id=?';
        binds.push(sessions[0]!.id);
      }
      if (scope.before) {
        where += ' AND id<?';
        binds.push(scope.before);
      }
      if (scope.after) {
        where += ' AND id>?';
        binds.push(scope.after);
      }
      const [rows] = await tx.query<RowDataPacket[]>(
        `SELECT * FROM support_messages WHERE ${where} ORDER BY id ${scope.after ? 'ASC' : 'DESC'} LIMIT ?`,
        [...binds, scope.limit + 1],
      );
      const messages = rows.slice(0, scope.limit).map((row) => this.message(row));
      if (!scope.after) messages.reverse();
      return {
        messages,
        hasMore: rows.length > scope.limit,
        canRead: true,
        canWrite:
          actor.user.status !== 'BLOCKED' && (own || actor.user.role === 'PLATFORM_SUPPORT'),
        canRequestSupport: false,
        support: null,
      };
    });
  }
  private message(row: RowDataPacket): ChatMessage {
    return {
      id: String(row.id),
      cursor: String(row.id),
      clientMessageId: row.client_message_id,
      author: {
        id: row.sender_public_id_snapshot,
        name: row.sender_name_snapshot || 'Пользователь',
        role: row.sender_role_snapshot,
      },
      type: row.sender_role_snapshot === 'PLATFORM_SUPPORT' ? 'SUPPORT' : 'TEXT',
      body: row.body,
      createdAt: new Date(row.created_at).toISOString(),
      attachments: [],
    };
  }
  async send(
    actor: AuthContext,
    id: string,
    scope: { platformReason?: string },
    input: { clientMessageId: string; body: string },
  ) {
    actor = await this.auth.revalidate(actor);
    if (!input.body.trim()) throw new AppError(400, 'INVALID_INPUT', 'Message required');
    return this.db.transaction(async (tx) => {
      const { conversation, own } = await this.access(actor, id, scope.platformReason, tx, true);
      const [previous] = await tx.execute<RowDataPacket[]>(
        'SELECT * FROM support_messages WHERE conversation_id=? AND sender_user_id=? AND client_message_id=?',
        [conversation.id, actor.user.id, input.clientMessageId],
      );
      if (previous[0]) {
        if (own) {
          const [current] = await tx.execute<RowDataPacket[]>(
            'SELECT id FROM support_sessions WHERE conversation_id=? AND auth_session_id=?',
            [conversation.id, actor.sessionId],
          );
          if (String(current[0]?.id) !== String(previous[0].support_session_id))
            throw new AppError(409, 'CONFLICT', 'Message belongs to a previous login');
        }
        if (previous[0].body !== input.body)
          throw new AppError(409, 'CONFLICT', 'Message key already used');
        return { message: this.message(previous[0]) };
      }
      let session: string | null;
      if (own) {
        await tx.execute(
          'INSERT INTO support_sessions(conversation_id,auth_session_id) VALUES(?,?) ON DUPLICATE KEY UPDATE id=id',
          [conversation.id, actor.sessionId],
        );
        const [rows] = await tx.execute<RowDataPacket[]>(
          'SELECT id FROM support_sessions WHERE conversation_id=? AND auth_session_id=?',
          [conversation.id, actor.sessionId],
        );
        session = String(rows[0]!.id);
      } else {
        const login = await this.auth.activeSessionId(String(conversation.user_id), tx);
        if (login) {
          await tx.execute(
            'INSERT INTO support_sessions(conversation_id,auth_session_id) VALUES(?,?) ON DUPLICATE KEY UPDATE id=id',
            [conversation.id, login],
          );
          const [rows] = await tx.execute<RowDataPacket[]>(
            'SELECT id FROM support_sessions WHERE conversation_id=? AND auth_session_id=?',
            [conversation.id, login],
          );
          session = String(rows[0]!.id);
        } else session = null;
      }
      const [result] = await tx.execute<ResultSetHeader>(
        'INSERT INTO support_messages(conversation_id,support_session_id,sender_user_id,sender_role_snapshot,body,client_message_id,sender_name_snapshot,sender_public_id_snapshot) VALUES(?,?,?,?,?,?,?,?)',
        [
          conversation.id,
          session,
          actor.user.id,
          actor.user.role,
          input.body,
          input.clientMessageId,
          [actor.user.first_name, actor.user.last_name].filter(Boolean).join(' ') || 'Пользователь',
          actor.user.public_id,
        ],
      );
      await tx.execute(
        'UPDATE support_conversations SET updated_at=CURRENT_TIMESTAMP(3) WHERE id=?',
        [conversation.id],
      );
      const [rows] = await tx.execute<RowDataPacket[]>(
        'SELECT * FROM support_messages WHERE id=?',
        [result.insertId],
      );
      return { message: this.message(rows[0]!) };
    });
  }
}
