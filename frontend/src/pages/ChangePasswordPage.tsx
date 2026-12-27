import { FieldInput, ValidatedForm } from '../components/FormValidation';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../api/client';
import { useAuth } from '../features/auth/AuthProvider';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
export function ChangePasswordPage() {
  const auth = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await api('/users/me/password', {
        method: 'POST',
        body: {
          currentPassword: String(data.get('currentPassword')),
          newPassword: String(data.get('newPassword')),
        },
      });
      setDone(true);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <WorkspaceLayout variant="form" title="Изменить пароль">
      {auth.user?.mustChangePassword && (
        <p className="notice">Измените первоначальный пароль перед продолжением работы.</p>
      )}
      {done ? (
        <p>
          Пароль изменён, все сессии завершены.{' '}
          <Link
            to="/login"
            onClick={() => window.dispatchEvent(new Event('insource:unauthorized'))}
          >
            Войти снова
          </Link>
        </p>
      ) : (
        <ValidatedForm onSubmit={submit}>
          <fieldset disabled={busy || auth.user?.readOnly}>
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
            <label>
              Новый пароль
              <FieldInput
                name="newPassword"
                type="password"
                autoComplete="new-password"
                required
                minLength={10}
                maxLength={128}
              />
            </label>
            <p className="hint">
              После изменения пароля потребуется новый вход на всех устройствах.
            </p>
            {error && <p role="alert">{error}</p>}
            <button>{busy ? 'Сохраняем…' : 'Изменить пароль'}</button>
          </fieldset>
        </ValidatedForm>
      )}
    </WorkspaceLayout>
  );
}
