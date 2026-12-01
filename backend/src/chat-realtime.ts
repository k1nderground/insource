import { z } from 'zod';
import type { EventEmitter } from 'node:events';
import type { AuthContext, AuthService } from './modules/auth/index.js';
import type { ChatService, ChatScope } from './modules/chat/index.js';
import type { initializeWebSocket } from './websocket.js';
type Realtime = ReturnType<typeof initializeWebSocket>['io'];
const subscription = z
  .object({
    ticketId: z.uuid(),
    organizationId: z.uuid().optional(),
    platformReason: z.string().trim().min(10).max(1000).optional(),
  })
  .strict();
export function registerChatRealtime(
  io: Realtime,
  chat: ChatService,
  auth: AuthService,
  events: EventEmitter,
) {
  const subscriptions = new Map<string, { ticketId: string; scope: ChatScope }>();
  const busy = new Set<string>();
  async function check(socketId: string, changed?: string) {
    const socket = io.sockets.sockets.get(socketId);
    if (!socket || busy.has(socketId)) return;
    busy.add(socketId);
    try {
      const principal = socket.data.principal as { context?: AuthContext } | undefined;
      if (!principal?.context) throw new Error('Unauthorized');
      principal.context = await auth.revalidate(principal.context);
      const sub = subscriptions.get(socketId);
      if (!sub) return;
      try {
        await chat.read(principal.context, sub.ticketId, sub.scope, { limit: 1 });
        if (changed === sub.ticketId) socket.emit('chat:changed', { ticketId: sub.ticketId });
      } catch {
        socket.emit('chat:revoked', { ticketId: sub.ticketId });
        subscriptions.delete(socketId);
        await socket.leave('ticket:' + sub.ticketId);
      }
    } catch {
      socket.disconnect(true);
    } finally {
      busy.delete(socketId);
    }
  }
  const changed = (data: { ticketId: string }) => {
    for (const [id, sub] of subscriptions)
      if (sub.ticketId === data.ticketId) void check(id, data.ticketId);
  };
  events.on('chat.changed.v1', changed);
  events.on('tickets.changed.v1', changed);
  const timer = setInterval(() => {
    for (const id of io.sockets.sockets.keys()) void check(id);
  }, 3000);
  timer.unref();
  io.on('connection', (socket) => {
    let count = 0,
      start = Date.now();
    socket.on('chat:subscribe', async (input, ack) => {
      if (typeof ack !== 'function') return;
      if (Date.now() - start > 60000) {
        count = 0;
        start = Date.now();
      }
      if (++count > 30) {
        ack({ ok: false });
        socket.disconnect(true);
        return;
      }
      const old = subscriptions.get(socket.id);
      subscriptions.delete(socket.id);
      if (old) await socket.leave('ticket:' + old.ticketId);
      try {
        const data = subscription.parse(input),
          principal = socket.data.principal as { context?: AuthContext } | undefined;
        if (!principal?.context) throw new Error('Unauthorized');
        const current = await auth.revalidate(principal.context);
        await chat.read(current, data.ticketId, data, { limit: 1 });
        const previous = subscriptions.get(socket.id);
        if (previous) await socket.leave('ticket:' + previous.ticketId);
        subscriptions.set(socket.id, { ticketId: data.ticketId, scope: data });
        await socket.join('ticket:' + data.ticketId);
        ack({ ok: true });
      } catch {
        ack({ ok: false });
      }
    });
    socket.on('chat:unsubscribe', () => {
      const sub = subscriptions.get(socket.id);
      subscriptions.delete(socket.id);
      if (sub) void socket.leave('ticket:' + sub.ticketId);
    });
    socket.on('disconnect', () => subscriptions.delete(socket.id));
  });
  return () => {
    clearInterval(timer);
    events.off('chat.changed.v1', changed);
    events.off('tickets.changed.v1', changed);
    subscriptions.clear();
  };
}
