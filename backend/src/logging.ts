import pino from 'pino';
import type { Config } from './config.js';
// Never log raw jobs, request bodies, headers, environment or provider payloads.
export function createLogger(config: Pick<Config, 'LOG_LEVEL'>) {
  return pino({
    level: config.LOG_LEVEL,
    redact: {
      paths: [
        'password',
        'token',
        'secret',
        'authorization',
        'cookie',
        'req.headers.authorization',
        'req.headers.cookie',
        '*.password',
        '*.token',
        '*.secret',
      ],
      censor: '[REDACTED]',
    },
    serializers: { err: (err: Error) => ({ type: err.name }) },
  });
}
