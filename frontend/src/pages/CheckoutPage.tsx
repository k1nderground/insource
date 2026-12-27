import { FieldInput, FieldPhone, ValidatedForm } from '../components/FormValidation';
import {
  RegistrationAcceptance,
  readRegistrationAcceptance,
} from '../components/RegistrationAcceptance';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { QRCodeCanvas } from 'qrcode.react';
import type { TariffView } from '@insource/shared';
import { api, errorMessage } from '../api/client';
import { WorkspaceLayout } from '../components/WorkspaceLayout';

type CheckoutQuote = {
  id: string;
  amount: string;
  currency: string;
  status: string | null;
  applicationStatus: string | null;
};
type CheckoutState = CheckoutQuote & { qr: string | null };

export function usePaymentMode() {
  const [mode, setMode] = useState<'disabled' | 'demo' | 'simulation'>('disabled');
  useEffect(() => {
    const controller = new AbortController();
    void api<{ mode: string }>('/payments/availability', { signal: controller.signal })
      .then((r) =>
        setMode(r.mode === 'simulation' ? 'simulation' : r.mode === 'demo' ? 'demo' : 'disabled'),
      )
      .catch(() => {});
    return () => controller.abort();
  }, []);
  return mode;
}
export function usePaymentDemo() {
  return usePaymentMode() !== 'disabled';
}

export function CheckoutPage() {
  const [params] = useSearchParams();
  const tariffId = params.get('tariff');
  const org = params.get('organization');
  const change = params.get('purpose') === 'CHANGE';
  const [proof] = useState(() => {
    const hash = new URLSearchParams(window.location.hash.slice(1));
    const id = hash.get('order');
    const token = hash.get('token');
    return id && token ? { id, token } : undefined;
  });
  // Keep mail tokens out of the HTTP URL, browser history after mount and persistent storage.
  useEffect(() => {
    if (proof)
      window.history.replaceState(
        window.history.state,
        '',
        window.location.pathname + window.location.search,
      );
  }, [proof]);
  const mode = usePaymentMode(),
    demo = mode !== 'disabled';
  const [tariff, setTariff] = useState<TariffView>();
  const [state, setState] = useState<CheckoutState>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sentTo, setSentTo] = useState('');
  const [resent, setResent] = useState(false);
  const [quote, setQuote] = useState<CheckoutQuote>();
  const key = useRef<string | undefined>(undefined);

  useEffect(() => {
    const controller = new AbortController();
    if (tariffId)
      void api<{ tariff: TariffView }>(`/tariffs/${encodeURIComponent(tariffId)}`, {
        signal: controller.signal,
      })
        .then((response) => setTariff(response.tariff))
        .catch((err) => {
          if (!controller.signal.aborted) setError(errorMessage(err));
        });
    if (demo && proof)
      void api<CheckoutQuote>('/payments/guest/status', {
        method: 'POST',
        body: proof,
        signal: controller.signal,
      })
        .then(setQuote)
        .catch((err) => {
          if (!controller.signal.aborted) setError(errorMessage(err));
        });
    return () => controller.abort();
  }, [tariffId, demo, proof]);

  useEffect(() => {
    if (
      !state ||
      !demo ||
      state.applicationStatus === 'APPLIED' ||
      ['FAILED', 'CANCELLED'].includes(state.status || '')
    )
      return;
    let alive = true,
      pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const next = proof
          ? await api<CheckoutQuote>('/payments/guest/status', { method: 'POST', body: proof })
          : org
            ? await api<CheckoutState>(
                `/payments/organizations/${encodeURIComponent(org)}/orders/${state.id}/start`,
                { method: 'POST' },
              )
            : undefined;
        if (alive && next) {
          setQuote(next);
          setState((old) =>
            old ? { ...old, ...next, qr: next.status === 'SUCCEEDED' ? null : old.qr } : old,
          );
        }
      } catch (e) {
        if (alive) setError(errorMessage(e));
      } finally {
        pending = false;
      }
    };
    const timer = setInterval(() => void refresh(), 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [state, demo, proof, org]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function openPayment() {
    if (proof) {
      setState(await api<CheckoutState>('/payments/guest/start', { method: 'POST', body: proof }));
    } else if (org) {
      const path = `/payments/organizations/${encodeURIComponent(org)}/orders`;
      key.current ??= crypto.randomUUID();
      if (!quote) {
        setQuote(
          await api<CheckoutQuote>(path, {
            method: 'POST',
            body: { purpose: change ? 'CHANGE' : 'RENEWAL', operationId: key.current },
          }),
        );
        return;
      }
      setState(await api<CheckoutState>(`${path}/${quote.id}/start`, { method: 'POST' }));
    }
  }
  const current = state ?? quote;
  if (current?.applicationStatus === 'APPLIED')
    return (
      <WorkspaceLayout sidebar={false} variant="form" title="Оформление завершено">
        <p>
          {mode === 'simulation'
            ? 'Имитация оплаты подтверждена. Деньги не списывались.'
            : 'Оплата подтверждена.'}
        </p>
        {org ? (
          <>
            <p>Подписка обновлена.</p>
            <Link className="workspace-button" to={'/organizations/' + org + '/subscription'}>
              Перейти к подписке
            </Link>
          </>
        ) : (
          <>
            <p>
              Организация создана. На почту отправлена ссылка для активации аккаунта директора и
              установки пароля.
            </p>
            <Link className="workspace-button" to="/login">
              Перейти ко входу
            </Link>
          </>
        )}
      </WorkspaceLayout>
    );
  return (
    <WorkspaceLayout variant="form" sidebar={false} title="Оформление тарифа">
      {!demo && (
        <p role="status">
          Оформление подписки станет доступно после подключения платёжного сервиса.
        </p>
      )}
      {mode === 'simulation' ? (
        <p className="simulation-note">Имитация оплаты. Деньги не списываются.</p>
      ) : (
        demo && <p className="muted">Режим проверки Т-Банка</p>
      )}
      {error && <p role="alert">{error}</p>}
      {tariff && !sentTo && (
        <ValidatedForm
          onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            const inn = String(fields.get('inn') ?? '').trim();
            key.current ??= crypto.randomUUID();
            void run(async () => {
              await api('/payments/provision', {
                method: 'POST',
                body: {
                  tariffId,
                  operationId: key.current,
                  name: fields.get('name'),
                  inn,
                  legalAcceptance: readRegistrationAcceptance(fields),
                  email: fields.get('email'),
                  seats: Number(fields.get('seats')),
                  phone: fields.get('phone') || undefined,
                },
              });
              setSentTo(String(fields.get('email')));
            });
          }}
        >
          <p>
            {tariff.terms.name} · {tariff.terms.price} {tariff.terms.currency}
          </p>
          <label>
            Название организации
            <FieldInput name="name" maxLength={190} required />
          </label>
          <label>
            ИНН организации или ИП
            <FieldInput
              name="inn"
              inputMode="numeric"
              data-validate="inn"
              maxLength={12}
              required
              aria-describedby="checkout-inn-hint"
            />
          </label>
          <p id="checkout-inn-hint">10 цифр для организации или 12 цифр для ИП.</p>
          <label>
            Email директора
            <FieldInput type="email" name="email" maxLength={254} required />
          </label>
          <label>
            Телефон (необязательно)
            <FieldPhone name="phone" maxLength={32} />
          </label>
          <label>
            Количество сотрудников
            <FieldInput
              type="number"
              name="seats"
              min={0}
              max={tariff.terms.employeeLimit}
              defaultValue={tariff.terms.employeeLimit}
              required
            />
          </label>
          <RegistrationAcceptance />
          <button disabled={busy || !demo}>Отправить ссылку подтверждения</button>
        </ValidatedForm>
      )}
      {sentTo && (
        <>
          <p role="status">
            Если адрес доступен для оформления, на него придёт ссылка для подтверждения и оплаты.
          </p>
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await api('/payments/provision/resend', {
                  method: 'POST',
                  body: { email: sentTo },
                });
                setResent(true);
              })
            }
          >
            Запросить ссылку повторно
          </button>
          {resent && (
            <p role="status">Повторная отправка доступна через пять минут после предыдущей.</p>
          )}
        </>
      )}
      {demo && (quote || org) && (
        <>
          {quote && (
            <p>
              К оплате {quote.amount} {quote.currency}
            </p>
          )}
          {current?.status === 'SUCCEEDED' && (
            <p role="status">
              {current.applicationStatus === 'APPLIED'
                ? 'Оплата подтверждена, подписка оформлена.'
                : current.applicationStatus === 'REVIEW'
                  ? 'Оплата подтверждена. Оформление проверяет администратор.'
                  : mode === 'simulation'
                    ? 'Имитация оплаты подтверждена. Оформляем подписку.'
                    : 'Банк подтвердил оплату. Оформляем подписку.'}
            </p>
          )}
          {current?.applicationStatus !== 'APPLIED' && (
            <button disabled={busy} onClick={() => void run(openPayment)}>
              {state || current?.status
                ? 'Обновить статус'
                : proof
                  ? 'Подтвердить email и получить QR'
                  : quote
                    ? 'Получить QR для оплаты'
                    : 'Рассчитать стоимость'}
            </button>
          )}
          {state?.qr && (
            <>
              <p>
                {mode === 'simulation'
                  ? 'Отсканируйте QR-код камерой телефона. Откроется страница имитации оплаты.'
                  : 'Отсканируйте QR-код в банковском приложении.'}
              </p>
              <QRCodeCanvas
                value={state.qr}
                size={192}
                marginSize={4}
                title={
                  mode === 'simulation'
                    ? 'QR-код для имитации оплаты'
                    : 'QR-код для оплаты через СБП'
                }
              />
              <p>
                <a href={state.qr} target="_blank" rel="noreferrer">
                  {mode === 'simulation'
                    ? 'Открыть страницу имитации оплаты'
                    : 'Открыть оплату через СБП'}
                </a>
              </p>
            </>
          )}
          {state?.status === 'CREATED' && (
            <p role="status">Банк обрабатывает запрос. Обновите статус позже.</p>
          )}
          {['FAILED', 'CANCELLED'].includes(state?.status ?? '') && (
            <p role="status">Оплата не выполнена.</p>
          )}
        </>
      )}
    </WorkspaceLayout>
  );
}
