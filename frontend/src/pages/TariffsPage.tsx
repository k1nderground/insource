import { Link } from 'react-router-dom';
import { usePaymentDemo } from './CheckoutPage';
import { supportLevelLabels } from '@insource/shared';
import { useEffect, useState } from 'react';
import type { TariffView } from '@insource/shared';
import { api, errorMessage } from '../api/client';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
export function TariffCard({ tariff }: { tariff: TariffView }) {
  return (
    <article className="billing-card">
      <h2>{tariff.terms.name}</h2>
      <p>{tariff.terms.description}</p>
      <p>
        {tariff.terms.price} {tariff.terms.currency} ·{' '}
        {tariff.terms.billingPeriod === 'YEAR'
          ? 'Календарный год'
          : tariff.terms.billingPeriod === 'TRIAL'
            ? 'Пробный календарный месяц'
            : 'Календарный месяц'}
      </p>
      <p>Сотрудников: {tariff.terms.employeeLimit} · директор вне лимита</p>
      <p>Поддержка: {supportLevelLabels[tariff.terms.supportLevel]}</p>
      <p>
        Возможности:{' '}
        {Object.entries(tariff.terms.features)
          .filter(([, enabled]) => enabled)
          .map(([key]) => ({ tickets: 'тикеты', chat: 'чат', attachments: 'вложения' })[key])
          .join(', ') || 'Не включены'}
      </p>
      <p className="muted">Версия {tariff.version}</p>
      {tariff.status === 'DELETED' && (
        <p>
          Тариф удалён из каталога. Текущие условия сохраняются; продление доступно до перехода на
          другой тариф.
        </p>
      )}
    </article>
  );
}
export function TariffsPage() {
  const demo = usePaymentDemo();
  const [rows, setRows] = useState<TariffView[]>(),
    [error, setError] = useState(''),
    [page, setPage] = useState(1);
  useEffect(() => {
    const c = new AbortController();
    void api<{ tariffs: TariffView[] }>(`/tariffs/?page=${page}`, { signal: c.signal })
      .then((r) => {
        setRows(r.tariffs);
        setError('');
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(errorMessage(e));
      });
    return () => c.abort();
  }, [page]);
  return (
    <WorkspaceLayout title="Тарифы">
      <p>
        Опубликованные условия. Подключение выполняется через предусмотренный процесс оформления.
      </p>
      {error && <p role="alert">{error}</p>}
      {!rows && !error && <p>Загрузка…</p>}
      {rows?.length === 0 && <p>Доступных тарифов пока нет.</p>}
      {!!rows?.length && (
        <ul className="workspace-grid tariff-grid">
          {rows?.map((t) => (
            <li key={t.id}>
              <TariffCard tariff={t} />
              {demo && t.terms.billingPeriod !== 'TRIAL' && t.terms.price !== '0.00' && (
                <Link className="workspace-button" to={`/checkout?tariff=${t.id}`}>
                  Подключить тариф «{t.terms.name}»
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
      <nav>
        <button disabled={page === 1} onClick={() => setPage((p) => p - 1)}>
          Назад
        </button>
        <span>Страница {page}</span>
        <button disabled={!rows || rows.length < 20} onClick={() => setPage((p) => p + 1)}>
          Далее
        </button>
      </nav>
    </WorkspaceLayout>
  );
}
