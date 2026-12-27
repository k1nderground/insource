import { FieldInput, ValidatedForm } from '../components/FormValidation';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { api, errorMessage } from '../api/client';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
export function MailRequestPage({ verification = false }: { verification?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await api(verification ? '/auth/email/resend' : '/auth/password/recovery', {
        method: 'POST',
        body: { email: String(form.get('email')) },
      });
      setMessage(
        'Если учётная запись подходит для этого действия, письмо будет отправлено. Повторный запрос — через 5 минут.',
      );
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <WorkspaceLayout
      variant="form"
      title={verification ? 'Письмо подтверждения' : 'Восстановление пароля'}
    >
      <p>
        {verification
          ? 'Ссылка подтверждения действует 7 дней.'
          : 'Укажите подтверждённую почту. Ссылка восстановления действует 30 минут.'}
      </p>
      <ValidatedForm onSubmit={submit}>
        <label>
          Электронная почта
          <FieldInput name="email" type="email" autoComplete="email" required maxLength={254} />
        </label>
        {error && <p role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        <button disabled={busy || !!message}>{busy ? 'Отправляем…' : 'Отправить письмо'}</button>
      </ValidatedForm>
    </WorkspaceLayout>
  );
}
