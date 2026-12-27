import { FieldInput, FieldPhone, ValidatedForm } from '../components/FormValidation';
import {
  RegistrationAcceptance,
  readRegistrationAcceptance,
} from '../components/RegistrationAcceptance';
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
    const legalAcceptance = readRegistrationAcceptance(form);
    for (const field of ['personalDataConsent', 'termsAccepted', 'privacyAcknowledged'])
      form.delete(field);
    const body = employee
      ? { token, email: String(form.get('email')), legalAcceptance }
      : { ...Object.fromEntries(form.entries()), legalAcceptance };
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
      sidebar={false}
      variant="form"
      title={employee ? 'Активация места сотрудника' : 'Регистрация клиента'}
    >
      {message ? (
        <p role="status">{message}</p>
      ) : (
        <ValidatedForm onSubmit={submit}>
          {!employee && (
            <>
              <label>
                Код организации
                <FieldInput name="code" data-validate="org-code" required maxLength={43} />
              </label>
              <label>
                Имя
                <FieldInput name="firstName" required maxLength={100} />
              </label>
              <label>
                Фамилия
                <FieldInput name="lastName" required maxLength={100} />
              </label>
              <label>
                Компания
                <FieldInput name="companyName" required maxLength={190} />
              </label>
              <label>
                Телефон
                <FieldPhone name="phone" maxLength={32} />
              </label>
            </>
          )}
          <label>
            Электронная почта
            <FieldInput type="email" name="email" required maxLength={254} />
          </label>
          {!employee && (
            <label>
              Пароль
              <FieldInput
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
          <RegistrationAcceptance />
          <button disabled={busy || (employee && !token)}>
            {busy ? 'Отправляем…' : 'Продолжить'}
          </button>
        </ValidatedForm>
      )}
      <Link to="/login">Войти</Link>
    </WorkspaceLayout>
  );
}
