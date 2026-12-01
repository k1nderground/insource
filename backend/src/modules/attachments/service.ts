import { randomUUID, createHash } from 'node:crypto';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { AttachmentView } from '@insource/shared';
import type { Database } from '../../database/index.js';
import type { FileStorage } from '../../storage/index.js';
import { AppError } from '../../errors.js';
export interface UploadFile {
  filename: string;
  mime: string;
  data: Buffer;
}
interface AttachmentRow extends RowDataPacket {
  public_id: string;
  original_filename: string;
  mime_type: string;
  file_size_bytes: string;
  storage_key: string;
  message_id: string;
}
export class AttachmentsService {
  constructor(
    readonly db: Database,
    readonly storage: FileStorage,
  ) {}
  async lock(tx: PoolConnection) {
    const [r] = await tx.query<RowDataPacket[]>(
      "SELECT GET_LOCK(CONCAT(DATABASE(),':attachments'),10) AS acquired",
    );
    if (Number(r[0]?.acquired) !== 1) throw new AppError(503, 'STORAGE_BUSY', 'File storage busy');
  }
  async unlock(tx: PoolConnection) {
    await tx.query("SELECT RELEASE_LOCK(CONCAT(DATABASE(),':attachments'))");
  }
  async add(
    message: string,
    user: string,
    files: UploadFile[],
    tx: PoolConnection,
    keys: string[],
  ) {
    for (const file of files) {
      if (
        !file.filename ||
        file.filename.length > 255 ||
        /[\\/]/.test(file.filename) ||
        [...file.filename].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
        file.filename === '.' ||
        file.filename === '..'
      )
        throw new AppError(400, 'INVALID_FILENAME', 'Invalid filename');
      const key = await this.storage.upload(file.data, file.mime);
      keys.push(key);
      await tx.execute(
        "INSERT INTO message_attachments(public_id,message_id,uploaded_by,original_filename,storage_key,mime_type,file_size_bytes,checksum_sha256,scan_status) VALUES (?,?,?,?,?,?,?,?,'CLEAN')",
        [
          randomUUID(),
          message,
          user,
          file.filename,
          key,
          file.mime,
          file.data.length,
          createHash('sha256').update(file.data).digest('hex'),
        ],
      );
    }
  }
  view(row: AttachmentRow): AttachmentView {
    return {
      id: row.public_id,
      filename: row.original_filename,
      mime: row.mime_type,
      size: Number(row.file_size_bytes),
    };
  }
  async forMessage(message: string, tx: PoolConnection) {
    const [r] = await tx.execute<AttachmentRow[]>(
      "SELECT * FROM message_attachments WHERE message_id=? AND scan_status='CLEAN' ORDER BY id",
      [message],
    );
    return r.map((row) => this.view(row));
  }
  async lookup(id: string, tx: PoolConnection) {
    // The chat module passes its own scoped message IDs; no cross-module table access.
    const [r] = await tx.execute<AttachmentRow[]>(
      "SELECT * FROM message_attachments WHERE public_id=? AND scan_status='CLEAN'",
      [id],
    );
    return r[0];
  }
  async clientCopies(messages: string[], client: string, tx: PoolConnection) {
    if (!messages.length) return [];
    const [rows] = await tx.execute<AttachmentRow[]>(
      "SELECT a.* FROM message_attachments a JOIN JSON_TABLE(?, '$[*]' COLUMNS(message_id BIGINT PATH '$')) ids ON ids.message_id=a.message_id WHERE a.uploaded_by=? AND a.scan_status='CLEAN' ORDER BY a.id",
      [JSON.stringify(messages), client],
    );
    return rows;
  }
  async reference(row: AttachmentRow, targetMessage: string, client: string, tx: PoolConnection) {
    await tx.execute(
      'INSERT INTO message_attachments(public_id,message_id,uploaded_by,original_filename,storage_key,mime_type,file_size_bytes,checksum_sha256,scan_status) SELECT ?,?,?,original_filename,storage_key,mime_type,file_size_bytes,checksum_sha256,scan_status FROM message_attachments WHERE public_id=?',
      [randomUUID(), targetMessage, client, row.public_id],
    );
  }
  async cleanup() {
    if (!this.storage.keys) return 0;
    const tx = await this.db.connection();
    let locked = false;
    try {
      await this.lock(tx);
      locked = true;
      let count = 0;
      for (const key of await this.storage.keys()) {
        const [r] = await tx.execute<RowDataPacket[]>(
          'SELECT id FROM message_attachments WHERE storage_key=? LIMIT 1',
          [key],
        );
        if (!r.length) {
          await this.storage.delete(key);
          count++;
        }
      }
      return count;
    } finally {
      try {
        if (locked) await this.unlock(tx);
      } finally {
        tx.release();
      }
    }
  }
}
