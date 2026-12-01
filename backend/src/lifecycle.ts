import type { Logger } from 'pino';
export function installShutdown(close: () => Promise<void>, logger: Logger) {
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => {
      logger.error('Shutdown timeout');
      process.exit(1);
    }, 15000);
    deadline.unref();
    try {
      await close();
      clearTimeout(deadline);
    } catch {
      logger.error('Shutdown failed');
      process.exitCode = 1;
    }
  };
  process.once('SIGINT', () => {
    void shutdown();
  });
  process.once('SIGTERM', () => {
    void shutdown();
  });
}
