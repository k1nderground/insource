import { it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LocalFileStorage } from './index.js';
it('accepts real PNG/PDF/UTF-8 text bytes and rejects truncated magic or binary disguised as text', async () => {
  const root = await mkdtemp(join(tmpdir(), 'insource-file-validation-'));
  try {
    const storage = new LocalFileStorage({
      STORAGE_ROOT: root,
      STORAGE_MAX_BYTES: 10485760,
      STORAGE_ALLOWED_MIME: ['image/png', 'image/jpeg', 'application/pdf', 'text/plain'],
    });
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7ioAAAAASUVORK5CYII=',
      'base64',
    );
    for (const [bytes, mime] of [
      [png, 'image/png'],
      [Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF'), 'application/pdf'],
      [Buffer.from('Проверка UTF-8'), 'text/plain'],
    ] as const) {
      const key = await storage.upload(bytes, mime);
      expect(await storage.exists(key)).toBe(true);
      expect(Buffer.from(await storage.download(key))).toEqual(bytes);
    }
    await expect(storage.upload(png.subarray(0, 10), 'image/png')).rejects.toMatchObject({
      status: 415,
    });
    await expect(
      storage.upload(Buffer.from([0xff, 0xfe, 0, 1]), 'text/plain'),
    ).rejects.toMatchObject({ status: 415 });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
