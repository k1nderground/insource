import { useState, useEffect } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../api/client';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
export function ClientRegistrationPage({ employee = false }: { employee?: boolean }) {
  const [token] = useState(
    () => new URLSearchParams(window.location.hash.slice(1)).get('token') || '',
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  useEffect(() => {
    if (employee) window.history.replaceState(null, '', window.location.pathname);
  }, [employee]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    const body = employee
      ? { token, email: String(form.get('email')) }
      : Object.fromEntries(form.entries());
    try {
      await api(employee ? '/employees/claim' : '/clients/register', { method: 'POST', body });
      setMessage(
        'Если данные подходят для регистрации, письмо отправлено. Проверьте почту и завершите активацию.',
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <WorkspaceLayout
      variant="form"
      title={employee ? 'Активация места сотрудника' : 'Регистрация клиента'}
    >
      {message ? (
        <p role="status">{message}</p>
      ) : (
        <form onSubmit={submit}>
          {!employee && (
            <>
              <label>
                Код организации
                <input name="code" required maxLength={43} />
              </label>
              <label>
                Имя
                <input name="firstName" required maxLength={100} />
              </label>
              <label>
                Фамилия
                <input name="lastName" required maxLength={100} />
              </label>
              <label>
                Компания
                <input name="companyName" required maxLength={190} />
              </label>
              <label>
                Телефон
                <input name="phone" maxLength={32} />
              </label>
            </>
          )}
          <label>
            Электронная почта
            <input type="email" name="email" required maxLength={254} />
          </label>
          {!employee && (
            <label>
              Пароль
              <input
                type="password"
                name="password"
                required
                minLength={10}
                maxLength={128}
                autoComplete="new-password"
              />
            </label>
          )}
          {employee && !token && (
            <p role="alert">Откройте полную ссылку, полученную от директора.</p>
          )}
          {error && <p role="alert">{error}</p>}
          <button disabled={busy || (employee && !token)}>
            {busy ? 'Отправляем…' : 'Продолжить'}
          </button>
        </form>
      )}
      <Link to="/login">Войти</Link>
    </WorkspaceLayout>
  );
}
