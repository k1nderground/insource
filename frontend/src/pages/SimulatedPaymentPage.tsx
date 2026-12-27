import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
import { clientConfig } from '../config';
type Payment = { amount: string; currency: string; status: string; expiresAt: string };
export function SimulatedPaymentPage() {
  const { id } = useParams(),
    [token] = useState(() => new URLSearchParams(location.hash.slice(1)).get('token') || '');
  const [payment, setPayment] = useState<Payment>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    history.replaceState(history.state, '', location.pathname);
  }, []);
  const request = useCallback(
    async (action: string) => {
      const r = await fetch(clientConfig.apiBase + '/payments/simulation/' + id + '/' + action, {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok)
        throw Error(
          r.status === 409
            ? 'Срок этой оплаты истёк. Создайте новый заказ.'
            : 'Ссылка недействительна или имитация оплаты недоступна.',
        );
      return r.json();
    },
    [id, token],
  );
  useEffect(() => {
    let alive = true;
    if (token)
      void request('preview')
        .then((p) => {
          if (alive) setPayment(p);
        })
        .catch((e) => {
          if (alive) setError(e.message);
        });
    return () => {
      alive = false;
    };
  }, [request, token]);
  return (
    <WorkspaceLayout sidebar={false} title="Имитация оплаты" variant="form">
      <p className="simulation-note">
        Локальный режим оплаты. Деньги не списываются, банковские данные не нужны.
      </p>
      {!token && <p role="alert">Откройте полную ссылку из QR-кода.</p>}
      {error && <p role="alert">{error}</p>}
      {token && !payment && !error && <p role="status">Загрузка суммы…</p>}
      {payment && (
        <>
          <h2 className="simulation-amount">
            {payment.amount} {payment.currency}
          </h2>
          {payment.status === 'SUCCEEDED' ? (
            <p role="status">
              Имитация оплаты завершена. Можно вернуться к странице с QR-кодом — она обновится
              автоматически.
            </p>
          ) : payment.status === 'PENDING' && new Date(payment.expiresAt) > new Date() ? (
            <button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  await request('pay');
                  setPayment({ ...payment, status: 'SUCCEEDED' });
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? 'Подтверждаем…' : 'Оплатить'}
            </button>
          ) : (
            <p role="status">Эта сессия оплаты завершена. Создайте новый заказ.</p>
          )}
        </>
      )}
    </WorkspaceLayout>
  );
}
