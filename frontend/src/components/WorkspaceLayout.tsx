import { useBranding } from '../features/BrandingProvider';
import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthProvider';
import { NotificationBell } from '../features/notifications/NotificationBell';
import './workspace.css';

const icons = {
  home: 'M3 10.5 12 3l9 7.5V21h-6v-6H9v6H3z',
  tickets: 'M4 5h16v5a2 2 0 0 0 0 4v5H4v-5a2 2 0 0 0 0-4zM13 8v1m0 3v1m0 3v1',
  organization: 'M3 21h18M5 21V5h10v16m0-12h4v12M8 9h4m-4 4h4m-4 4h4',
  tariffs: 'M3 6h18v12H3zM3 10h18m-14 4h3',
  settings: 'M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4',
  person: 'M20 21v-2a7 7 0 0 0-7-7h-2a7 7 0 0 0-7 7v2M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'm6 6 12 12M18 6 6 18',
} as const;

export function WorkspaceIcon({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}

interface NavigationItem {
  path: string;
  label: string;
  icon: keyof typeof icons;
  active: boolean;
}

function WorkspaceNavigation({
  items,
  onNavigate,
}: {
  items: NavigationItem[];
  onNavigate?: () => void;
}) {
  return (
    <nav className="workspace-nav" aria-label="Разделы InSource">
      {items.map((item) => (
        <Link
          key={item.path}
          to={item.path}
          aria-current={item.active ? 'page' : undefined}
          onClick={onNavigate}
        >
          <WorkspaceIcon name={item.icon} />
          <span>{item.label}</span>
        </Link>
      ))}
    </nav>
  );
}

export function WorkspaceLayout({
  title,
  children,
  actions,
  variant = 'default',
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  variant?: 'default' | 'wide' | 'form';
}) {
  const { user, loading } = useAuth();
  const brand = useBranding();
  const [failedLogo, setFailedLogo] = useState<string>();
  const { pathname } = useLocation();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 761px)');
    const closeOnDesktop = () => {
      if (desktop.matches) dialog.current?.close();
    };
    desktop.addEventListener('change', closeOnDesktop);
    return () => desktop.removeEventListener('change', closeOnDesktop);
  }, []);
  const target = useId();
  const signedIn = user && !user.mustChangePassword;
  const system = user?.role === 'PLATFORM_ADMIN' || user?.role === 'PLATFORM_SUPPORT';
  const items = [
    { path: '/', label: 'Главная', icon: 'home', active: pathname === '/' },
    ...(signedIn
      ? [
          {
            path: '/tickets',
            label: 'Тикеты',
            icon: 'tickets' as const,
            active: /^\/(?:organizations\/[^/]+\/)?tickets(?:\/|$)/.test(pathname),
          },
          ...(!system
            ? [
                {
                  path: '/organizations',
                  label: 'Организации',
                  icon: 'organization' as const,
                  active: pathname.startsWith('/organizations') && !pathname.endsWith('/tickets'),
                },
              ]
            : []),
          ...(system
            ? [
                {
                  path: '/admin',
                  label: 'Администрирование',
                  icon: 'settings' as const,
                  active: pathname.startsWith('/admin') || pathname.startsWith('/billing/admin'),
                },
              ]
            : []),
        ]
      : []),
    {
      path: '/tariffs',
      label: 'Тарифы',
      icon: 'tariffs',
      active: pathname === '/tariffs' || pathname === '/checkout',
    },
  ] satisfies NavigationItem[];
  return (
    <div className="workspace">
      <a className="workspace-skip" href={'#' + target}>
        К содержимому
      </a>
      <header className="workspace-header">
        <button
          className="workspace-menu-button"
          type="button"
          aria-label="Открыть меню"
          onClick={() => dialog.current?.showModal()}
        >
          <WorkspaceIcon name="menu" />
        </button>
        <Link className="workspace-brand" to="/">
          {brand.logoUrl && failedLogo !== brand.logoUrl ? (
            <img
              className="workspace-logo"
              width={32}
              height={32}
              src={brand.logoUrl}
              alt=""
              onError={() => setFailedLogo(brand.logoUrl ?? undefined)}
            />
          ) : (
            <span className="workspace-mark" aria-hidden="true">
              in
            </span>
          )}
          <span className="workspace-brand-name">{brand.name}</span>
        </Link>
        <div className="workspace-tools">
          <NotificationBell />
          {signedIn ? (
            <Link
              className="workspace-account"
              to="/profile"
              aria-label="Мой профиль"
              aria-current={pathname === '/profile' ? 'page' : undefined}
            >
              <WorkspaceIcon name="person" />
              <span>{user.firstName || 'Профиль'}</span>
            </Link>
          ) : (
            !loading && (
              <Link className="workspace-account" to={user ? '/change-password' : '/login'}>
                <WorkspaceIcon name="person" />
                {user ? 'Изменить пароль' : 'Войти'}
              </Link>
            )
          )}
        </div>
      </header>
      <aside className="workspace-sidebar">
        <WorkspaceNavigation items={items} />
      </aside>
      <dialog
        className="workspace-drawer"
        ref={dialog}
        aria-label="Меню InSource"
        onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current?.close();
        }}
      >
        <div className="workspace-drawer-inner">
          <div className="workspace-drawer-heading">
            <strong>{brand.name}</strong>
            <button
              type="button"
              className="workspace-menu-button"
              aria-label="Закрыть меню"
              onClick={() => dialog.current?.close()}
            >
              <WorkspaceIcon name="close" />
            </button>
          </div>
          <WorkspaceNavigation items={items} onNavigate={() => dialog.current?.close()} />
        </div>
      </dialog>
      <main className={`workspace-main workspace-${variant}`} id={target} tabIndex={-1}>
        <div className="workspace-heading">
          <h1>{title}</h1>
          {actions && <div className="workspace-actions">{actions}</div>}
        </div>
        <div className="workspace-content">{children}</div>
        {brand.contactEmail && (
          <footer className="workspace-contact">
            <a href={'mailto:' + brand.contactEmail}>Написать в поддержку</a>
          </footer>
        )}
      </main>
    </div>
  );
}
