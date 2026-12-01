import { createContext, useContext, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { UserProfile, SessionView } from '@insource/shared';
import { api } from '../../api/client';
interface AuthValue {
  user: UserProfile | null;
  loading: boolean;
  refresh(): Promise<void>;
  login(email: string, password: string): Promise<void>;
  logout(): Promise<void>;
}
const AuthContext = createContext<AuthValue | undefined>(undefined);
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  async function refresh() {
    const session = await api<SessionView>('/auth/session');
    setUser(session.user);
  }
  useEffect(() => {
    let active = true;
    api<SessionView>('/auth/session')
      .then((session) => {
        if (active) setUser(session.user);
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    const expired = () => setUser(null);
    const reload = () => {
      api<SessionView>('/auth/session')
        .then((session) => {
          if (active) setUser(session.user);
        })
        .catch(() => {
          if (active) setUser(null);
        });
    };
    window.addEventListener('insource:unauthorized', expired);
    window.addEventListener('insource:refresh-auth', reload);
    return () => {
      active = false;
      window.removeEventListener('insource:unauthorized', expired);
      window.removeEventListener('insource:refresh-auth', reload);
    };
  }, []);
  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        refresh,
        async login(email, password) {
          const result = await api<{ user: UserProfile }>('/auth/login', {
            method: 'POST',
            body: { email, password },
          });
          setUser(result.user);
        },
        async logout() {
          await api('/auth/logout', { method: 'POST' });
          setUser(null);
        },
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('AuthProvider required');
  return value;
}
