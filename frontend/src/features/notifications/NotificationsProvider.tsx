import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Socket } from 'socket.io-client';
import type { ServerEvents, ClientEvents, UserProfile } from '@insource/shared';
import { useAuth } from '../auth/AuthProvider';
import { api } from '../../api/client';
import { clientConfig } from '../../config';
interface NotificationState {
  count: number | undefined;
  revision: number;
  connected: boolean;
  refresh(): Promise<void>;
}
const Context = createContext<NotificationState | undefined>(undefined);
export function NotificationsProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return (
    <Session key={user?.id || 'anonymous'} user={user}>
      {children}
    </Session>
  );
}
function Session({ children, user }: { children: ReactNode; user: UserProfile | null }) {
  const [count, setCount] = useState<number>(),
    [revision, setRevision] = useState(0),
    [connected, setConnected] = useState(false),
    busy = useRef(false),
    active = useRef(true);
  const requested = useRef(false),
    enabled = !!user && !user.mustChangePassword,
    userId = user?.id;
  const refresh = useCallback(async () => {
    requested.current = true;
    if (busy.current) return;
    busy.current = true;
    try {
      do {
        requested.current = false;
        const r = await api<{ unreadCount: number }>('/notifications/count');
        if (active.current) {
          setCount(r.unreadCount);
          setRevision((v) => v + 1);
        }
      } while (requested.current && active.current);
    } finally {
      busy.current = false;
    }
  }, []);
  useEffect(() => {
    active.current = true;
    if (!enabled)
      return () => {
        active.current = false;
      };
    let live = true,
      retry: ReturnType<typeof setTimeout> | undefined,
      hint: ReturnType<typeof setTimeout> | undefined;
    const reload = () => {
      if (!hint)
        hint = setTimeout(() => {
          hint = undefined;
          if (live) void refresh().catch(() => {});
        }, 200);
    };
    queueMicrotask(() => {
      if (live) void refresh().catch(() => {});
    });
    let socket: Socket<ServerEvents, ClientEvents> | undefined;
    void import('socket.io-client').then(({ io }) => {
      if (!live) return;
      socket = io(new URL(clientConfig.apiBase, window.location.origin).origin, {
        path: clientConfig.wsPath,
        transports: ['websocket'],
        autoConnect: false,
        auth: (cb) => {
          void api<{ ticket: string }>('/auth/realtime-ticket', { method: 'POST', body: {} })
            .then((r) => {
              if (live) cb({ token: r.ticket });
            })
            .catch(() => {
              if (live) cb({});
            });
        },
      });
      const reconnect = () => {
        setConnected(false);
        if (live && !retry)
          retry = setTimeout(() => {
            retry = undefined;
            if (live) socket?.connect();
          }, 2000);
      };
      socket.on('connect', () => {
        setConnected(true);
        reload();
      });
      socket.on('notifications:changed', reload);
      socket.on('disconnect', reconnect);
      socket.on('connect_error', reconnect);
      socket.connect();
    });
    const timer = setInterval(reload, 15000);
    return () => {
      active.current = false;
      live = false;
      clearInterval(timer);
      if (retry) clearTimeout(retry);
      if (hint) clearTimeout(hint);
      socket?.disconnect();
    };
  }, [enabled, userId, refresh]);
  return (
    <Context.Provider value={{ count, revision, connected, refresh }}>{children}</Context.Provider>
  );
}
export function useNotifications() {
  const value = useContext(Context);
  if (!value) throw new Error('NotificationsProvider required');
  return value;
}
