import { mkdir, readFile, writeFile, unlink, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FileStorage } from '../../storage/index.js';

export class ExportStorage implements FileStorage {
  constructor(readonly root: string) {}
  private path(key: string) {
    if (!/^[0-9a-f-]{36}$/.test(key)) throw new Error('Invalid export key');
    return join(this.root, key);
  }
  async upload(bytes: Uint8Array) {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const key = randomUUID();
    await writeFile(this.path(key), bytes, { flag: 'wx', mode: 0o600 });
    return key;
  }
  download(key: string) {
    return readFile(this.path(key));
  }
  async delete(key: string) {
    await unlink(this.path(key)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
  async exists(key: string) {
    try {
      await readFile(this.path(key));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }
  async keys() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    return readdir(this.root);
  }
}
