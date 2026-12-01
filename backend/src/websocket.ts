import { Server } from 'socket.io';
import type { Server as HttpServer } from 'node:http';
import { pingSchema } from '@insource/shared';
import type { ClientEvents, ServerEvents } from '@insource/shared';
import type { Config } from './config.js';
import type { Logger } from 'pino';
export interface SocketPrincipal {
  userId: string;
  context?: import('./modules/auth/index.js').AuthContext;
}
export interface SocketAccess {
  authenticate(token: unknown): Promise<SocketPrincipal | undefined>;
  authorizeRoom(principal: SocketPrincipal, room: string): Promise<boolean>;
}
export function initializeWebSocket(
  server: HttpServer,
  config: Config,
  logger: Logger,
  access?: SocketAccess,
) {
  const io = new Server<ClientEvents, ServerEvents>(server, {
    path: config.WS_PATH,
    cors: { origin: config.CORS_ORIGINS },
    maxHttpBufferSize: 8192,
    allowRequest: (req, cb) =>
      cb(
        null,
        typeof req.headers.origin === 'string' && config.CORS_ORIGINS.includes(req.headers.origin),
      ),
  });
  io.use(async (socket, next) => {
    try {
      if (access) {
        const principal = await access.authenticate(socket.handshake.auth.token);
        if (!principal) return next(new Error('Unauthorized'));
        socket.data.principal = principal;
      }
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });
  io.on('connection', (socket) => {
    let windowStart = Date.now();
    let count = 0;
    socket.on('system:ping', (data) => {
      if (Date.now() - windowStart > 60000) {
        windowStart = Date.now();
        count = 0;
      }
      if (++count > 30) {
        socket.disconnect(true);
        return;
      }
      const parsed = pingSchema.safeParse(data);
      if (parsed.success) socket.emit('system:pong', parsed.data);
    });
    socket.on('error', () => logger.warn({ component: 'websocket' }, 'Socket error'));
  });
  return {
    io,
    async joinAuthorizedRoom(socketId: string, room: string) {
      const socket = io.sockets.sockets.get(socketId);
      if (
        !access ||
        !socket?.data.principal ||
        !(await access.authorizeRoom(socket.data.principal, room))
      )
        throw new Error('Room access denied');
      await socket.join(room);
    },
    close: () =>
      new Promise<void>((resolve) => {
        io.disconnectSockets(true);
        io.close(() => resolve());
      }),
  };
}
