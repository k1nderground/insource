import { Link } from 'react-router-dom';
import type { TariffView } from '@insource/shared';
import { useAuth } from '../features/auth/AuthProvider';
export function TariffAction({ tariff }: { tariff: TariffView }) {
  const { user, loading } = useAuth();
  if (loading || (user && ['CLIENT', 'ORG_EMPLOYEE'].includes(user.role))) return null;
  const to =
    user?.role === 'ORG_DIRECTOR'
      ? '/organizations'
      : user
        ? '/billing/admin'
        : '/checkout?tariff=' + tariff.id;
  return (
    <Link className="workspace-button tariff-action" to={to}>
      {user ? 'Перейти' : 'Зарегистрироваться'}
    </Link>
  );
}
