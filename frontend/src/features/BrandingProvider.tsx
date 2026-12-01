import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from '../api/client';

const Branding = createContext('InSource');
export function BrandingProvider({ children }: { children: ReactNode }) {
  const [name, setName] = useState('InSource');
  useEffect(() => {
    let live = true;
    const load = () =>
      void api<{ name: string }>('/admin/branding')
        .then((r) => {
          if (live) setName(r.name);
        })
        .catch(() => {});
    load();
    window.addEventListener('insource:branding', load);
    return () => {
      live = false;
      window.removeEventListener('insource:branding', load);
    };
  }, []);
  return <Branding.Provider value={name}>{children}</Branding.Provider>;
}
export function useBranding() {
  return useContext(Branding);
}
