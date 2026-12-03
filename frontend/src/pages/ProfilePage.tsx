import { ClientRating } from '../components/ClientRating';
import { roleLabels } from '@insource/shared';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthProvider';
import { api, errorMessage } from '../api/client';
import { WorkspaceIcon, WorkspaceLayout } from '../components/WorkspaceLayout';
interface ActiveSession {
  id: string;
  current: boolean;
  userAgent: string;
  createdAt: string;
  ip: string;
}
export function ProfilePage() {
  const auth = useAuth();
  const user = auth.user!;
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [sessions, setSessions] = useState<ActiveSession[]>([]);
  useEffect(() => {
    let active = true;
    api<{ sessions: ActiveSession[] }>('/users/me/sessions')
      .then((result) => {
        if (active) setSessions(result.sessions);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [user.id]);
  async function perform(run: () => Promise<unknown>, success: string) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await run();
      setMessage(success);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  function profile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const body = {
      firstName: String(data.get('firstName')),
      ...(data.get('lastName') ? { lastName: String(data.get('lastName')) } : {}),
      phone: String(data.get('phone')) || null,
      ...(data.get('companyName') ? { companyName: String(data.get('companyName')) } : {}),
    };
    void perform(async () => {
      await api('/users/me', { method: 'PATCH', body });
      await auth.refresh();
    }, 'Профиль сохранён');
  }
  function email(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void perform(
      () =>
        api('/users/me/email-change', {
          method: 'POST',
          body: {
            email: String(data.get('email')),
            currentPassword: String(data.get('currentPassword')),
          },
        }),
      'Подтвердите новый адрес по ссылке в письме. Текущая почта пока не изменена.',
    );
  }
  return (
    <WorkspaceLayout title="Ваш профиль">
      {user.role === 'CLIENT' && <ClientRating />}
      {['PLATFORM_ADMIN', 'PLATFORM_SUPPORT'].includes(user.role) && (
        <p>
          <Link to="/billing/admin">Тарифы и подписки организаций</Link>
        </p>
      )}
      {user.readOnly && (
        <p className="notice" role="status">
          Аккаунт доступен только для чтения. {user.blockedReason}
        </p>
      )}
      <div className="workspace-profile">
        <div className="workspace-profile-lead">
          <div className="workspace-profile-avatar" aria-hidden="true">
            {user.firstName ? (
              [user.firstName, user.lastName]
                .filter(Boolean)
                .map((part) => part?.[0])
                .join('')
                .toLocaleUpperCase('ru-RU')
            ) : (
              <WorkspaceIcon name="person" />
            )}
          </div>
          <div>
            <h2>{[user.firstName, user.lastName].filter(Boolean).join(' ') || 'Имя не указано'}</h2>
            <p>{roleLabels[user.role]}</p>
          </div>
        </div>
        <dl className="workspace-details">
          <div>
            <dt>Электронная почта</dt>
            <dd>{user.email}</dd>
            <dd className="hint">
              {user.emailVerified ? 'Почта подтверждена' : 'Почта не подтверждена'}
            </dd>
          </div>
          <div>
            <dt>Телефон</dt>
            <dd>{user.phone || 'Не указан'}</dd>
          </div>
          <div>
            <dt>Компания</dt>
            <dd>{user.companyName || 'Не указана'}</dd>
          </div>
        </dl>
      </div>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!user.readOnly && (
        <details className="workspace-panel">
          <summary>Редактировать профиль</summary>
          <form onSubmit={profile}>
            <fieldset disabled={user.readOnly || busy}>
              <label>
                Имя
                <input
                  name="firstName"
                  defaultValue={user.firstName || ''}
                  required
                  maxLength={100}
                />
              </label>
              <label>
                Фамилия
                <input
                  name="lastName"
                  defaultValue={user.lastName || ''}
                  required={user.role === 'CLIENT'}
                  maxLength={100}
                />
              </label>
              <label>
                Телефон
                <input name="phone" defaultValue={user.phone || ''} maxLength={32} />
              </label>
              <label>
                Компания
                <input
                  name="companyName"
                  defaultValue={user.companyName || ''}
                  required={user.role === 'CLIENT'}
                  maxLength={190}
                />
              </label>
              <button>Сохранить профиль</button>
            </fieldset>
          </form>
        </details>
      )}
      <section className="workspace-panel">
        <h2>Безопасность</h2>
        {!user.readOnly && <Link to="/change-password">Изменить пароль</Link>}
        {!user.readOnly && (
          <details>
            <summary>Изменить электронную почту</summary>
            <form onSubmit={email}>
              <fieldset disabled={user.readOnly || busy}>
                <label>
                  Новая почта
                  <input name="email" type="email" autoComplete="email" required maxLength={254} />
                </label>
                <label>
                  Текущий пароль
                  <input
                    name="currentPassword"
                    type="password"
                    autoComplete="current-password"
                    required
                    maxLength={128}
                  />
                </label>
                <button>Подтвердить новый адрес</button>
              </fieldset>
            </form>
          </details>
        )}
      </section>
      <section className="workspace-panel">
        <h2>Активная сессия</h2>
        <p className="hint">
          Новый вход завершает предыдущую сессию. Автоматического срока действия нет.
        </p>
        {sessions.map((session) => (
          <p key={session.id}>
            {session.current ? 'Это устройство' : 'Другое устройство'} ·{' '}
            {new Date(session.createdAt).toLocaleString('ru-RU')}
            <br />
            <small>{session.userAgent}</small>
          </p>
        ))}
        <button
          className="secondary"
          disabled={busy}
          onClick={() =>
            void perform(async () => {
              await auth.logout();
              navigate('/login');
            }, '')
          }
        >
          Выйти из аккаунта
        </button>
      </section>
    </WorkspaceLayout>
  );
}
