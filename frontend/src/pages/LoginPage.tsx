import { FieldInput, ValidatedForm } from '../components/FormValidation';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../features/auth/AuthProvider';
import { errorMessage } from '../api/client';
import { IdentityLayout } from '../components/IdentityLayout';
export function LoginPage() {
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await auth.login(String(form.get('email')), String(form.get('password')));
      const target = (location.state as { from?: string } | null)?.from;
      navigate(target?.startsWith('/') && !target.startsWith('//') ? target : '/profile', {
        replace: true,
      });
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <IdentityLayout
      title="Войти в InSource"
      navigation={<Link to="/register-client">Регистрация клиента</Link>}
    >
      <p>Укажите электронную почту и пароль вашей учётной записи.</p>
      <ValidatedForm onSubmit={submit}>
        <label>
          Электронная почта
          <FieldInput name="email" type="email" autoComplete="username" maxLength={254} required />
        </label>
        <label>
          Пароль
          <FieldInput
            name="password"
            type="password"
            autoComplete="current-password"
            maxLength={128}
            required
          />
        </label>
        {error && <p role="alert">{error}</p>}
        <button disabled={busy}>{busy ? 'Входим…' : 'Войти'}</button>
      </ValidatedForm>
      <div className="links">
        <Link to="/forgot-password">Забыли пароль?</Link>
      </div>
    </IdentityLayout>
  );
}
