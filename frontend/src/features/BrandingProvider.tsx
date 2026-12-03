import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from '../api/client';

interface Brand {
  name: string;
  logoUrl: string | null;
  contactEmail: string | null;
}

const defaults: Brand = { name: 'InSource', logoUrl: null, contactEmail: null };
const Branding = createContext<Brand>(defaults);
export function BrandingProvider({ children }: { children: ReactNode }) {
  const [brand, setBrand] = useState(defaults);
  useEffect(() => {
    let request: AbortController | undefined;
    const load = () => {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      void api<Brand>('/admin/branding', { signal: controller.signal })
        .then((r) => {
          if (!controller.signal.aborted) setBrand(r);
        })
        .catch(() => undefined);
    };
    load();
    window.addEventListener('insource:branding', load);
    return () => {
      request?.abort();
      window.removeEventListener('insource:branding', load);
    };
  }, []);
  return <Branding.Provider value={brand}>{children}</Branding.Provider>;
}
export function useBranding() {
  return useContext(Branding);
}
