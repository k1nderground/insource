import { ActionForm } from '../components/Ui';
import { PaymentHistory } from '../components/PaymentHistory';
import { usePaymentDemo } from './CheckoutPage';
import { billingStatusLabels, capabilityLabels } from '@insource/shared';
import { BillingHistory } from '../components/BillingHistory';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { BillingDashboard, TariffView } from '@insource/shared';
import { useAuth } from '../features/auth/AuthProvider';
import { api, errorMessage } from '../api/client';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
import { TariffCard } from './TariffsPage';
export function SubscriptionPage({ platform = false }: { platform?: boolean }) {
  const demo = usePaymentDemo();
  const adjustmentKey = useRef<string | undefined>(undefined);
  const { id } = useParams(),
    { user } = useAuth(),
    [data, setData] = useState<BillingDashboard>(),
    [tariffs, setTariffs] = useState<TariffView[]>([]),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false),
    [version, setVersion] = useState(''),
    [page, setPage] = useState(1);
  const root = `/subscriptions/${platform ? 'admin/' : ''}organizations/${id}`;
  const load = useCallback(async () => {
    const [d, t] = await Promise.all([
      api<BillingDashboard>(root + `?page=${page}`),
      api<{ tariffs: TariffView[] }>('/tariffs/?pageSize=100'),
    ]);
    setData(d);
    setTariffs(t.tariffs);
  }, [root, page]);
  useEffect(() => {
    let live = true;
    queueMicrotask(() => {
      if (live)
        void load().catch((e) => {
          if (live) setError(errorMessage(e));
        });
    });
    return () => {
      live = false;
    };
  }, [load]);
  async function action(path: string, body: unknown, method = 'POST') {
    setBusy(true);
    setError('');
    try {
      await api(root + path, { method, body });
      await load();
      if (path === '/adjust') adjustmentKey.current = undefined;
      setMessage('Изменения сохранены');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const canAdmin = platform && user?.role === 'PLATFORM_ADMIN' && !user.readOnly;
  return (
    <WorkspaceLayout title="Подписка организации">
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!data && !error && <p>Загрузка…</p>}
      {data && (
        <>
          <p>
            Доступ: {data.active ? 'активен' : 'ограничен'}
            {data.paused ? ' · отсчёт приостановлен' : ''}
          </p>
          {data.current ? (
            <>
              <TariffCard tariff={data.current.tariff} />
              <p>Состояние: {billingStatusLabels[data.current.status] || data.current.status}</p>
              <p>Начало: {new Date(data.current.startsAt).toLocaleString()}</p>
              <p>Окончание: {new Date(data.current.effectiveEndsAt).toLocaleString()}</p>
              {data.paused && (
                <p>При паузе дата окончания сдвигается с сохранением оставшегося времени.</p>
              )}
            </>
          ) : (
            <p>Подписка ещё не оформлена. Оплата не подтверждена.</p>
          )}
          <p>
            Активных сотрудников: {data.usedSeats}; лимит: {data.employeeLimit ?? 'временно снят'};
            свободных мест: {data.freeSeats}. Директор не учитывается.
          </p>
          {data.renewal && (
            <>
              <h2>Продление подписки</h2>
              {data.renewal.versionId !== data.current?.tariff.versionId && (
                <TariffCard tariff={data.renewal} />
              )}
              <p>Следующий период оформляется на условиях версии {data.renewal.version}.</p>
              {demo && !platform && !data.readOnly && (
                <Link to={`/checkout?organization=${id}`}>Оплатить продление</Link>
              )}
            </>
          )}
          {demo && !platform && id && <PaymentHistory key={id} organization={id} />}
          <h2>Следующие периоды</h2>
          {data.periods
            .filter((p) => p.waiting)
            .map((p) => (
              <p key={p.id}>
                {p.tariff.terms.name} · {new Date(p.effectiveStartsAt).toLocaleString()} —{' '}
                {new Date(p.effectiveEndsAt).toLocaleString()}
              </p>
            ))}
          {demo && !platform && !data.readOnly && data.change?.status === 'REQUESTED' && (
            <Link to={`/checkout?organization=${id}&purpose=CHANGE`}>Оплатить смену тарифа</Link>
          )}
          {data.change && (
            <p>
              Запланировано: {data.change.tariff.terms.name} ·{' '}
              {data.change.status === 'REQUESTED'
                ? 'ожидает подтверждения оплаты'
                : 'подтверждено, применяется после уже оплаченных периодов'}
            </p>
          )}
          {!platform && (
            <ActionForm
              title="Запросить смену тарифа"
              onSubmit={(e) => {
                e.preventDefault();
                void action('/change', { versionId: version });
              }}
            >
              <label>
                Новый тариф
                <select value={version} onChange={(e) => setVersion(e.target.value)} required>
                  <option value="">Выберите тариф</option>
                  {tariffs
                    .filter(
                      (t) => t.terms.billingPeriod !== 'TRIAL' && t.id !== data.current?.tariff.id,
                    )
                    .map((t) => (
                      <option key={t.id} value={t.versionId}>
                        {t.terms.name} · {t.terms.price} RUB
                      </option>
                    ))}
                </select>
              </label>
              <p>
                Запрос не подтверждает оплату. Смена применяется после уже оплаченных периодов и
                подтверждения оплаты банком.
              </p>
              <button disabled={busy || data.readOnly || !!data.change}>Запланировать смену</button>
              {data.change?.status === 'REQUESTED' && (
                <button
                  type="button"
                  disabled={busy || data.readOnly}
                  onClick={() => void action('/change/cancel', {})}
                >
                  Отменить запрос
                </button>
              )}
            </ActionForm>
          )}
          {canAdmin && (
            <>
              <h2>Корректировка срока</h2>
              <ActionForm
                title="Административное продление"
                onInput={() => {
                  adjustmentKey.current = undefined;
                }}
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  if (f.get('mode') !== 'days' && !f.get('endsAt')) {
                    setError('Укажите новую дату окончания.');
                    return;
                  }
                  void action('/adjust', {
                    operationId: (adjustmentKey.current ??= crypto.randomUUID()),
                    ...(f.get('mode') === 'days'
                      ? { days: Number(f.get('days')) }
                      : { endsAt: new Date(String(f.get('endsAt'))).toISOString() }),
                    reason: f.get('reason'),
                  });
                }}
              >
                <label>
                  Операция
                  <select name="mode">
                    <option value="days">Добавить дни бесплатно</option>
                    <option value="end">Исправить дату окончания</option>
                  </select>
                </label>
                <label>
                  Количество дней
                  <input name="days" type="number" min="1" defaultValue="1" />
                </label>
                <label>
                  Новая дата
                  <input name="endsAt" type="datetime-local" />
                </label>
                <label>
                  Основание
                  <input name="reason" minLength={10} maxLength={1000} required />
                </label>
                <button disabled={busy || !data.current}>Сохранить корректировку</button>
              </ActionForm>
              <h2>Временная возможность</h2>
              <ActionForm
                title="Временный доступ"
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget),
                    key = String(f.get('key'));
                  void action('/capabilities', {
                    key,
                    value: key === 'employeeLimit' ? Number(f.get('value')) : true,
                    startsAt: new Date(String(f.get('start'))).toISOString(),
                    endsAt: new Date(String(f.get('end'))).toISOString(),
                    reason: f.get('reason'),
                  });
                }}
              >
                <label>
                  Возможность
                  <select name="key">
                    <option value="access">Право новых операций</option>
                    <option value="employeeLimit">Лимит сотрудников</option>
                    <option value="tickets">Тикеты</option>
                    <option value="chat">Чат</option>
                    <option value="attachments">Вложения</option>
                  </select>
                </label>
                <label>
                  Лимит сотрудников
                  <input name="value" type="number" min="0" max="10000" defaultValue="1" />
                </label>
                <label>
                  Начало
                  <input name="start" type="datetime-local" required />
                </label>
                <label>
                  Окончание
                  <input name="end" type="datetime-local" required />
                </label>
                <label>
                  Основание
                  <input name="reason" minLength={10} maxLength={1000} required />
                </label>
                <button disabled={busy}>Предоставить временно</button>
              </ActionForm>
            </>
          )}
          <h2>Временные возможности</h2>
          {data.capabilities.length === 0 && <p>Нет предоставленных возможностей.</p>}
          {data.capabilities.map((c) => (
            <article className="billing-card" key={c.id}>
              <p>
                {capabilityLabels[c.key] || c.key}: {String(c.value)} ·{' '}
                {billingStatusLabels[c.status] || c.status}
              </p>
              <p>
                {new Date(c.startsAt).toLocaleString()} — {new Date(c.endsAt).toLocaleString()}
              </p>
              {canAdmin && ['ACTIVE', 'SCHEDULED'].includes(c.status) && (
                <ActionForm
                  title="Изменить временный доступ"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    if (f.get('mode') !== 'revoke' && !f.get('endsAt')) {
                      setError('Укажите новую дату окончания.');
                      return;
                    }
                    void action(
                      `/capabilities/${c.id}`,
                      {
                        revision: c.revision,
                        ...(f.get('mode') === 'revoke'
                          ? { revoke: true }
                          : { endsAt: new Date(String(f.get('endsAt'))).toISOString() }),
                        reason: f.get('reason'),
                      },
                      'PATCH',
                    );
                  }}
                >
                  <label>
                    Действие
                    <select name="mode">
                      <option value="end">Изменить окончание</option>
                      <option value="revoke">Отозвать</option>
                    </select>
                  </label>
                  <label>
                    Новое окончание
                    <input name="endsAt" type="datetime-local" />
                  </label>
                  <label>
                    Основание
                    <input name="reason" minLength={10} required />
                  </label>
                  <button disabled={busy}>Применить</button>
                </ActionForm>
              )}
            </article>
          ))}
          <h2>История</h2>

          <BillingHistory rows={data.history} />
          <h2>Запросы и временные права</h2>
          <BillingHistory rows={data.administrativeHistory} />
          <nav>
            <button disabled={page === 1} onClick={() => setPage((p) => p - 1)}>
              Ранее открытая страница
            </button>
            <span>{page}</span>
            <button
              disabled={data.history.length < 20 && data.administrativeHistory.length < 20}
              onClick={() => setPage((p) => p + 1)}
            >
              Более ранние операции
            </button>
          </nav>
        </>
      )}
      <p>
        <Link to={platform ? '/billing/admin' : `/organizations/${id}`}>Назад</Link>
      </p>
    </WorkspaceLayout>
  );
}
