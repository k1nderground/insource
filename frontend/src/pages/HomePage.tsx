import { useAuth } from '../features/auth/AuthProvider';
import { WorkspaceIcon, WorkspaceLayout } from '../components/WorkspaceLayout';
import { Link } from 'react-router-dom';
import { useEffect, useState } from 'react';
import type { HealthResponse } from '@insource/shared';
import { getHealth } from '../api/client';
import { StatusBadge } from '../components/StatusBadge';
export function HomePage() {
  const { user, loading } = useAuth();
  const [health, setHealth] = useState<HealthResponse>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    getHealth(controller.signal)
      .then(setHealth)
      .catch(() => {
        if (!controller.signal.aborted) setError('Не удалось связаться с API');
      });
    return () => controller.abort();
  }, []);
  return (
    <WorkspaceLayout title="Главная">
      <div className="workspace-intro">
        <h2>
          {user?.firstName
            ? `Здравствуйте, ${user.firstName}`
            : 'Платформа технической поддержки InSource'}
        </h2>
        {!loading && (
          <ul className="workspace-grid">
            {user && !user.mustChangePassword ? (
              <>
                <li>
                  <Link className="workspace-tile" to="/tickets">
                    <WorkspaceIcon name="tickets" />
                    <strong>Тикеты</strong>
                    <span>Просмотр и работа с обращениями</span>
                  </Link>
                </li>
                {!['PLATFORM_ADMIN', 'PLATFORM_SUPPORT'].includes(user.role) && (
                  <li>
                    <Link className="workspace-tile" to="/organizations">
                      <WorkspaceIcon name="organization" />
                      <strong>Организации</strong>
                      <span>Профили и настройки</span>
                    </Link>
                  </li>
                )}
                <li>
                  <Link className="workspace-tile" to="/profile">
                    <WorkspaceIcon name="person" />
                    <strong>Мой профиль</strong>
                    <span>Данные аккаунта и безопасность</span>
                  </Link>
                </li>
              </>
            ) : (
              <>
                <li>
                  <Link className="workspace-tile" to={user ? '/change-password' : '/login'}>
                    <WorkspaceIcon name="person" />
                    <strong>{user ? 'Изменить пароль' : 'Войти в InSource'}</strong>
                  </Link>
                </li>
                <li>
                  <Link className="workspace-tile" to="/tariffs">
                    <WorkspaceIcon name="tariffs" />
                    <strong>Посмотреть тарифы</strong>
                  </Link>
                </li>
              </>
            )}
          </ul>
        )}
      </div>
      <section className="workspace-panel" aria-live="polite">
        <h2>Состояние приложения</h2>
        {error ? (
          <p role="alert">{error}</p>
        ) : !health ? (
          <p>Проверка соединения…</p>
        ) : (
          <>
            <p>
              Backend <StatusBadge ok={health.status === 'ok'} />
            </p>
            <p>
              MySQL <StatusBadge ok={health.dependencies.mysql} />
            </p>
            <p>
              Redis <StatusBadge ok={health.dependencies.redis} />
            </p>
          </>
        )}
      </section>
    </WorkspaceLayout>
  );
}
