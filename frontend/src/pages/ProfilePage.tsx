import { FieldInput, FieldPhone, ValidatedForm } from '../components/FormValidation';
import { UnsavedChanges, EditHeading, ActionForm } from '../components/Ui';
import { ClientRating } from '../components/ClientRating';
import { roleLabels } from '@insource/shared';
import { useEffect, useState } from 'react';
import { ProfileAvatar } from '../components/ProfileAvatar';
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
export function ProfilePage({ edit = false }: { edit?: boolean }) {
  const auth = useAuth();
  const user = auth.user!;
  const navigate = useNavigate();
  const [dirty, setDirty] = useState(false);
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
      setDirty(false);
      navigate('/profile');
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
    <WorkspaceLayout
      title={edit ? 'Настройки профиля' : 'Ваш профиль'}
      actions={
        !edit &&
        !user.readOnly && (
          <Link className="icon-button" to="/profile/edit" aria-label="Настройки профиля">
            <WorkspaceIcon name="gear" />
          </Link>
        )
      }
    >
      <UnsavedChanges dirty={dirty} />
      {edit && <EditHeading />}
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
      {!edit && (
        <div className="workspace-profile">
          <div className="workspace-profile-lead">
            <ProfileAvatar user={user} />
            <div>
              <h2>
                {[user.firstName, user.lastName].filter(Boolean).join(' ') || 'Имя не указано'}
              </h2>
              <p>{roleLabels[user.role]}</p>
              {user.role === 'CLIENT' && <ClientRating />}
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
      )}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {edit && !user.readOnly && (
        <section className="profile-editor">
          <h2>Личные данные</h2>
          <ProfileAvatar user={user} editable />
          <ValidatedForm onSubmit={profile} onChange={() => setDirty(true)}>
            <fieldset disabled={user.readOnly || busy}>
              <label>
                Имя
                <FieldInput
                  name="firstName"
                  defaultValue={user.firstName || ''}
                  required
                  maxLength={100}
                />
              </label>
              <label>
                Фамилия
                <FieldInput
                  name="lastName"
                  defaultValue={user.lastName || ''}
                  required={user.role === 'CLIENT'}
                  maxLength={100}
                />
              </label>
              <label>
                Телефон
                <FieldPhone name="phone" defaultValue={user.phone || ''} maxLength={32} />
              </label>
              <label>
                Компания
                <FieldInput
                  name="companyName"
                  defaultValue={user.companyName || ''}
                  required={user.role === 'CLIENT'}
                  maxLength={190}
                />
              </label>
              <div className="ui-actions">
                <button>Сохранить профиль</button>
                <Link className="text-button" to="/profile">
                  Отмена
                </Link>
              </div>
            </fieldset>
          </ValidatedForm>
        </section>
      )}
      {edit && (
        <section className="workspace-panel">
          <h2>Безопасность</h2>
          {!user.readOnly && (
            <div className="profile-security-actions">
              <Link className="profile-security-link" to="/change-password">
                Изменить пароль
              </Link>
              <ActionForm
                title="Изменить электронную почту"
                onSubmit={email}
                triggerClassName="profile-security-link"
                validateFields
              >
                <fieldset disabled={user.readOnly || busy}>
                  <label>
                    Новая почта
                    <FieldInput
                      name="email"
                      type="email"
                      autoComplete="email"
                      required
                      maxLength={254}
                    />
                  </label>
                  <label>
                    Текущий пароль
                    <FieldInput
                      name="currentPassword"
                      type="password"
                      autoComplete="current-password"
                      required
                      maxLength={128}
                    />
                  </label>
                  <button>Подтвердить новый адрес</button>
                </fieldset>
              </ActionForm>
            </div>
          )}
        </section>
      )}
      <section className="workspace-panel">
        <h2>Активная сессия</h2>
        <p className="hint">
          Новый вход завершает предыдущую сессию. Автоматического срока действия нет.
        </p>
        {sessions.map((session) => (
          <div className="profile-session" key={session.id}>
            {session.current ? 'Это устройство' : 'Другое устройство'} ·{' '}
            {new Date(session.createdAt).toLocaleString('ru-RU')}
            <br />
            <details>
              <summary>Сведения об устройстве</summary>
              <small>{session.userAgent}</small>
            </details>
          </div>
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
