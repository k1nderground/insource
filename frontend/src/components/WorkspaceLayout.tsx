import { ProfileAvatar } from './ProfileAvatar';
import { useBranding } from '../features/BrandingProvider';
import { Children, isValidElement, useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthProvider';
import { NotificationBell } from '../features/notifications/NotificationBell';
import './workspace.css';
import './design.css';

import { WorkspaceIcon, type IconName } from './Icons';
export { WorkspaceIcon } from './Icons';
import { EditorContext } from './Ui';
interface NavigationItem {
  path: string;
  label: string;
  icon: IconName;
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
  footer,
  variant = 'default',
  sidebar = true,
}: {
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  variant?: 'default' | 'wide' | 'form';
  sidebar?: boolean;
}) {
  const { user, loading } = useAuth();
  const brand = useBranding();
  const [failedLogo, setFailedLogo] = useState<string>();
  const { pathname } = useLocation();
  const [editorRoot, setEditorRoot] = useState<HTMLDivElement | null>(null);
  const editorMode = /\/edit(?:\/|$)/.test(pathname) && !pathname.startsWith('/profile');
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
                  label: user?.role === 'CLIENT' ? 'Организации' : 'Организация',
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
    ...(!user || !['CLIENT', 'ORG_EMPLOYEE'].includes(user.role)
      ? [
          {
            path: '/tariffs',
            label: 'Тарифы',
            icon: 'tariffs' as const,
            active: pathname === '/tariffs' || pathname === '/checkout',
          },
        ]
      : []),
  ] satisfies NavigationItem[];
  return (
    <div className={`workspace ${!sidebar ? 'workspace-public' : ''}`}>
      <a className="workspace-skip" href={'#' + target}>
        К содержимому
      </a>
      <header className="workspace-header">
        {sidebar && (
          <button
            className="workspace-menu-button"
            type="button"
            aria-label="Открыть меню"
            onClick={() => dialog.current?.showModal()}
          >
            <WorkspaceIcon name="menu" />
          </button>
        )}
        <Link className="workspace-brand" to="/">
          <img
            className="workspace-logo"
            width={32}
            height={32}
            src={brand.logoUrl && failedLogo !== brand.logoUrl ? brand.logoUrl : '/favicon.svg'}
            alt=""
            onError={() => {
              if (brand.logoUrl) setFailedLogo(brand.logoUrl);
            }}
          />
          <span className="workspace-brand-name">{brand.name}</span>
        </Link>
        <div className="workspace-tools">
          <Link
            className="icon-button header-support"
            to="/support"
            aria-label="Техническая поддержка"
            title="Техническая поддержка"
          >
            <WorkspaceIcon name="support" />
          </Link>
          <NotificationBell />
          {signedIn ? (
            <Link
              className="workspace-account"
              to="/profile"
              aria-label="Мой профиль"
              aria-current={pathname === '/profile' ? 'page' : undefined}
            >
              <ProfileAvatar user={user} compact />
              <span>{user.firstName || 'Профиль'}</span>
            </Link>
          ) : (
            !loading && (
              <Link
                className="workspace-account"
                to={user ? '/change-password' : '/login'}
                aria-label={user ? 'Изменить пароль' : 'Войти'}
              >
                <WorkspaceIcon name="person" />
                <span>{user ? 'Изменить пароль' : 'Войти'}</span>
              </Link>
            )
          )}
        </div>
      </header>
      {sidebar && (
        <aside className="workspace-sidebar">
          <WorkspaceNavigation items={items} />
        </aside>
      )}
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
        <EditorContext.Provider value={editorRoot}>
          {editorMode &&
            Children.toArray(children).filter(
              (node) => isValidElement(node) && (node.props as { role?: string }).role === 'alert',
            )}
          <div className="workspace-content" ref={setEditorRoot} hidden={!editorMode}>
            <p className="editor-empty">
              Редактирование недоступно или данные ещё загружаются.{' '}
              <Link to={pathname.split('/edit')[0]!}>Вернуться к просмотру</Link>
            </p>
          </div>
          <div className="workspace-content" hidden={editorMode}>
            {children}
          </div>
        </EditorContext.Provider>
        {footer ??
          (brand.contactEmail && (
            <footer className="workspace-contact">
              <a href={'mailto:' + brand.contactEmail}>Написать в поддержку</a>
            </footer>
          ))}
      </main>
    </div>
  );
}
