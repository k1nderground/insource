import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { ChatMessage, AttachmentView } from '@insource/shared';
export interface MessageRow extends RowDataPacket {
  id: string;
  public_id: string;
  ticket_id: string;
  sender_user_id: string | null;
  sender_public_id_snapshot: string | null;
  sender_name_snapshot: string;
  sender_role_snapshot: string;
  message_type: 'TEXT' | 'SYSTEM' | 'SUPPORT';
  body: string;
  created_at: Date;
  client_message_id: string | null;
  request_digest: string | null;
}
export class ChatRepository {
  async messageIds(ticket: string, tx: PoolConnection) {
    const [r] = await tx.execute<RowDataPacket[]>(
      'SELECT id FROM chat_messages WHERE ticket_id=? ORDER BY id',
      [ticket],
    );
    return r.map((row) => String(row.id));
  }
  async message(id: string, ticket: string, tx: PoolConnection) {
    const [rows] = await tx.execute<MessageRow[]>(
      'SELECT * FROM chat_messages WHERE id=? AND ticket_id=? AND deleted_at IS NULL',
      [id, ticket],
    );
    return rows[0];
  }
  async existing(ticket: string, user: string, key: string, tx: PoolConnection) {
    const [rows] = await tx.execute<MessageRow[]>(
      'SELECT * FROM chat_messages WHERE ticket_id=? AND sender_user_id=? AND client_message_id=?',
      [ticket, user, key],
    );
    return rows[0];
  }
  async page(
    ticket: string,
    before: string | undefined,
    after: string | undefined,
    limit: number,
    tx: PoolConnection,
  ) {
    const [rows] = await tx.execute<MessageRow[]>(
      `SELECT * FROM chat_messages WHERE ticket_id=? AND deleted_at IS NULL ${before ? 'AND id < ?' : after ? 'AND id > ?' : ''} ORDER BY id ${after ? 'ASC' : 'DESC'} LIMIT ${Number(limit)}`,
      [ticket, ...(before ? [before] : after ? [after] : [])],
    );
    return after ? rows : rows.reverse();
  }
  async insert(
    input: {
      publicId: string;
      ticket: string;
      user: string;
      userPublicId: string;
      name: string;
      role: string;
      kind: string;
      body: string;
      key: string;
      digest: string;
    },
    tx: PoolConnection,
  ) {
    await tx.execute(
      'INSERT INTO chat_messages(public_id,ticket_id,sender_user_id,sender_public_id_snapshot,sender_name_snapshot,sender_role_snapshot,message_type,body,client_message_id,request_digest) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [
        input.publicId,
        input.ticket,
        input.user,
        input.userPublicId,
        input.name,
        input.role,
        input.kind,
        input.body,
        input.key,
        input.digest,
      ],
    );
    return (await this.existing(input.ticket, input.user, input.key, tx))!;
  }
  view(row: MessageRow, attachments: AttachmentView[]): ChatMessage {
    return {
      id: row.public_id,
      cursor: String(row.id),
      clientMessageId: row.client_message_id,
      author: {
        id: row.sender_public_id_snapshot,
        name: row.sender_name_snapshot || 'Пользователь',
        role: row.sender_role_snapshot,
      },
      type: row.message_type,
      body: row.body,
      createdAt: row.created_at.toISOString(),
      attachments,
    };
  }
}
