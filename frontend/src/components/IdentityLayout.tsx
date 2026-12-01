import { NotificationBell } from '../features/notifications/NotificationBell';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
export function IdentityLayout({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="identity">
      <Link className="brand" to="/">
        InSource
      </Link>
      <NotificationBell />
      <section>
        <h1>{title}</h1>
        {children}
      </section>
      <nav>
        <Link to="/login">Вход</Link>
        <Link to="/tariffs">Тарифы</Link>
        <Link to="/profile">Профиль</Link>
        <Link to="/">Статус платформы</Link>
      </nav>
    </main>
  );
}
