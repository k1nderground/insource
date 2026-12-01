import { mkdir, readFile, unlink, access, writeFile, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import type { Config } from '../config.js';
import { AppError } from '../errors.js';
export interface FileStorage {
  upload(data: Uint8Array, mime: string): Promise<string>;
  download(key: string): Promise<Uint8Array>;
  delete(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  keys?(): Promise<string[]>;
}
export class LocalFileStorage implements FileStorage {
  private readonly root: string;
  constructor(
    private readonly config: Pick<
      Config,
      'STORAGE_ROOT' | 'STORAGE_MAX_BYTES' | 'STORAGE_ALLOWED_MIME'
    >,
  ) {
    this.root = resolve(config.STORAGE_ROOT);
  }
  private path(key: string) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(key))
      throw new AppError(400, 'INVALID_FILE_KEY', 'Invalid file key');
    return join(this.root, key);
  }
  async upload(data: Uint8Array, mime: string) {
    if (!data.length || data.length > this.config.STORAGE_MAX_BYTES)
      throw new AppError(413, 'FILE_SIZE', 'Invalid file size');
    let detected: Awaited<ReturnType<typeof fileTypeFromBuffer>>;
    try {
      detected = await fileTypeFromBuffer(data);
    } catch {
      throw new AppError(415, 'FILE_TYPE', 'Unsupported file type');
    }
    const isText =
      !detected &&
      !data.includes(0) &&
      (() => {
        try {
          new TextDecoder('utf-8', { fatal: true }).decode(data);
          return true;
        } catch {
          return false;
        }
      })();
    if (
      !this.config.STORAGE_ALLOWED_MIME.includes(mime) ||
      (detected?.mime !== mime && !(mime === 'text/plain' && isText))
    )
      throw new AppError(415, 'FILE_TYPE', 'Unsupported file type');
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const key = randomUUID();
    try {
      await writeFile(this.path(key), data, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
        await this.delete(key).catch(() => {});
      throw error;
    }
    return key;
  }
  async keys() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    return (await readdir(this.root, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /^[0-9a-f-]{36}$/.test(entry.name))
      .map((entry) => entry.name);
  }
  async download(key: string) {
    return readFile(this.path(key));
  }
  async delete(key: string) {
    try {
      await unlink(this.path(key));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
  async exists(key: string) {
    try {
      await access(this.path(key));
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw err;
    }
  }
}
