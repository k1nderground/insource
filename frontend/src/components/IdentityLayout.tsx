import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { WorkspaceLayout } from './WorkspaceLayout';
export function IdentityLayout({
  title,
  children,
  navigation,
}: {
  title: string;
  children: ReactNode;
  navigation?: ReactNode;
}) {
  return (
    <WorkspaceLayout title={title} variant="form" sidebar={false}>
      <div className="identity-form">{children}</div>
      <nav className="ui-actions" aria-label="Учётная запись">
        {navigation ?? (
          <>
            <Link to="/login">Войти</Link>
            <Link to="/forgot-password">Восстановить пароль</Link>
            <Link to="/register-client">Регистрация клиента</Link>
          </>
        )}
      </nav>
    </WorkspaceLayout>
  );
}
