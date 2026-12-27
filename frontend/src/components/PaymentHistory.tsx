import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api/client';

type PaymentRow = {
  id: string;
  purpose: string;
  provider?: string;
  amount: string;
  currency: string;
  status: string;
  createdAt: string;
};
const purposes: Record<string, string> = {
  PROVISION: 'Подключение',
  RENEWAL: 'Продление',
  CHANGE: 'Смена тарифа',
};
const statuses: Record<string, string> = {
  CREATED: 'Готовится',
  PENDING: 'Ожидает оплаты',
  SUCCEEDED: 'Оплачен',
  CANCELLED: 'Отменён',
  FAILED: 'Отклонён',
  REFUNDED: 'Возвращён',
  PARTIALLY_REFUNDED: 'Частично возвращён',
};

export function PaymentHistory({ organization }: { organization: string }) {
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ page: number; rows?: PaymentRow[]; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    void api<{ payments: PaymentRow[] }>(
      `/payments/organizations/${encodeURIComponent(organization)}/history?page=${page}`,
      { signal: controller.signal },
    )
      .then((value) => setResult({ page, rows: value.payments }))
      .catch((error) => {
        if (!controller.signal.aborted) setResult({ page, error: errorMessage(error) });
      });
    return () => controller.abort();
  }, [organization, page]);
  const current = result?.page === page ? result : undefined;
  return (
    <section aria-label="История платежей">
      <h2>История платежей</h2>
      {!current && <p role="status">Загрузка платежей…</p>}
      {current?.error && <p role="alert">{current.error}</p>}
      {current?.rows?.length === 0 && <p>На этой странице нет платежей.</p>}
      {current?.rows && current.rows.length > 0 && (
        <ul>
          {current.rows.map((payment) => (
            <li key={payment.id}>
              {new Date(payment.createdAt).toLocaleDateString()} ·{' '}
              {purposes[payment.purpose] ?? payment.purpose} · {payment.amount} {payment.currency} ·{' '}
              {statuses[payment.status] ?? payment.status}
              {payment.provider === 'local-simulation' ? ' · Имитация, без списаний' : ''}
            </li>
          ))}
        </ul>
      )}
      {(page > 1 || current?.rows?.length === 20) && (
        <nav aria-label="Страницы истории платежей">
          <button type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>
            Назад
          </button>
          <span>Страница {page}</span>
          <button
            type="button"
            disabled={current?.rows?.length !== 20}
            onClick={() => setPage(page + 1)}
          >
            Далее
          </button>
        </nav>
      )}
    </section>
  );
}
