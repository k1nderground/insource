import type { BackendModule } from '../contracts.js';
export { AttachmentsService } from './service.js';
export type { UploadFile } from './service.js';
export const attachmentsModule: BackendModule = { name: 'attachments', async register() {} };

import { AttachmentsService } from './service.js';
import type { Database } from '../../database/index.js';
import type { FileStorage } from '../../storage/index.js';
import type { Logger } from 'pino';
export function createAttachmentMaintenance(db: Database, storage: FileStorage, logger: Logger) {
  const service = new AttachmentsService(db, storage);
  let running: Promise<unknown> | undefined;
  const sweep = () => {
    if (!running)
      running = service
        .cleanup()
        .then((count) => {
          if (count) logger.info({ count }, 'Uncommitted attachment files removed');
        })
        .catch(() =>
          logger.warn({ component: 'attachment-cleanup' }, 'Attachment reconciliation will retry'),
        )
        .finally(() => {
          running = undefined;
        });
  };
  const timer = setInterval(sweep, 60000);
  timer.unref();
  sweep();
  return {
    async close() {
      clearInterval(timer);
      await running;
    },
  };
}
