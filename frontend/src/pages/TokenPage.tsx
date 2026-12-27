import { FieldInput, ValidatedForm } from '../components/FormValidation';
import {
  RegistrationAcceptance,
  readRegistrationAcceptance,
} from '../components/RegistrationAcceptance';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../api/client';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
export function TokenPage({ mode }: { mode: 'reset' | 'verify' | 'activate' }) {
  const [token] = useState(
    () => new URLSearchParams(window.location.hash.slice(1)).get('token') || '',
  );
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    window.history.replaceState(null, '', window.location.pathname);
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const body =
        mode === 'verify'
          ? { token }
          : mode === 'activate'
            ? {
                token,
                password: String(form.get('password')),
                firstName: String(form.get('firstName')),
                legalAcceptance: readRegistrationAcceptance(form),
              }
            : { token, password: String(form.get('password')) };
      await api(
        mode === 'verify'
          ? '/auth/email/verify'
          : mode === 'activate'
            ? '/auth/activation'
            : '/auth/password/reset',
        { method: 'POST', body },
      );
      window.dispatchEvent(new Event('insource:unauthorized'));
      setDone(true);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <WorkspaceLayout
      sidebar={false}
      variant="form"
      title={
        mode === 'verify'
          ? 'Подтвердить почту'
          : mode === 'activate'
            ? 'Активировать аккаунт'
            : 'Новый пароль'
      }
    >
      {done ? (
        <p role="status">
          Готово. <Link to="/login">Войдите в аккаунт</Link>.
        </p>
      ) : !token ? (
        <p role="alert">В ссылке нет токена. Запросите новое письмо.</p>
      ) : (
        <ValidatedForm onSubmit={submit}>
          {mode === 'activate' && (
            <label>
              Имя
              <FieldInput name="firstName" autoComplete="given-name" required maxLength={100} />
            </label>
          )}
          {mode !== 'verify' && (
            <>
              <label>
                Новый пароль
                <FieldInput
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  minLength={10}
                  maxLength={128}
                  required
                />
              </label>
              <p className="hint">От 10 символов; используйте непредсказуемую парольную фразу.</p>
            </>
          )}
          {error && <p role="alert">{error}</p>}
          {mode === 'activate' && <RegistrationAcceptance />}
          <button disabled={busy}>
            {busy ? 'Проверяем…' : mode === 'verify' ? 'Подтвердить почту' : 'Сохранить пароль'}
          </button>
        </ValidatedForm>
      )}
    </WorkspaceLayout>
  );
}
