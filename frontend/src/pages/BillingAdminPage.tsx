import { BillingHistoryPanel, type BillingHistoryData } from '../components/BillingHistory';
import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { TariffView, TariffTerms } from '@insource/shared';
import { api, errorMessage } from '../api/client';
import { useAuth } from '../features/auth/AuthProvider';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
import { TariffCard } from './TariffsPage';
type Schedule = {
  id: string;
  tariffId: string;
  scheduled_at: string;
  change_type: string;
  status: string;
  revision: number;
};
type Pause = {
  id: string;
  scope: string;
  status: string;
  reason: string;
  started_at: string;
  resumed_at: string | null;
};
export function BillingAdminPage() {
  const { user } = useAuth(),
    [tariffs, setTariffs] = useState<TariffView[]>([]),
    [orgs, setOrgs] = useState<{ id: string; name: string }[]>([]),
    [schedules, setSchedules] = useState<Schedule[]>([]),
    [pauses, setPauses] = useState<Pause[]>([]),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false),
    [editing, setEditing] = useState<TariffView>(),
    [history, setHistory] = useState<BillingHistoryData>(),
    [page, setPage] = useState(1);
  const canWrite = user?.role === 'PLATFORM_ADMIN' && !user.readOnly;
  const load = useCallback(async () => {
    const [t, o, s, p] = await Promise.all([
      api<{ tariffs: TariffView[] }>(`/tariffs/admin?page=${page}`),
      api<{ organizations: { id: string; name: string }[] }>(
        `/subscriptions/admin/organizations?page=${page}`,
      ),
      api<{ changes: Schedule[] }>(`/tariffs/scheduled?page=${page}`),
      api<{ pauses: Pause[] }>(`/subscriptions/admin/pauses?page=${page}`),
    ]);
    setTariffs(t.tariffs);
    setOrgs(o.organizations);
    setSchedules(s.changes);
    setPauses(p.pauses);
  }, [page]);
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
      await api(path, { method, body });
      await load();
      setEditing(undefined);
      setMessage('Изменения сохранены');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  function terms(f: FormData): TariffTerms {
    const period = f.get('period') as TariffTerms['billingPeriod'];
    return {
      name: String(f.get('name')),
      description: String(f.get('description')) || null,
      billingPeriod: period,
      price: period === 'TRIAL' ? '0.00' : Number(f.get('price')).toFixed(2),
      currency: 'RUB',
      employeeLimit: Number(f.get('limit')),
      features: {
        tickets: period === 'TRIAL' || f.get('tickets') === 'on',
        chat: period === 'TRIAL' || f.get('chat') === 'on',
        attachments: period === 'TRIAL' || f.get('attachments') === 'on',
      },
      supportLevel: f.get('support') as TariffTerms['supportLevel'],
    };
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget),
      reason = String(f.get('reason'));
    if (editing && f.get('at'))
      void action(`/tariffs/${editing.id}/scheduled`, {
        revision: editing.revision,
        at: new Date(String(f.get('at'))).toISOString(),
        change: 'UPDATE',
        terms: terms(f),
        reason,
      });
    else
      void action(
        editing ? `/tariffs/${editing.id}/versions` : '/tariffs/',
        editing
          ? { revision: editing.revision, terms: terms(f), reason }
          : { code: f.get('code'), terms: terms(f), reason },
      );
  }
  if (!user || !['PLATFORM_ADMIN', 'PLATFORM_SUPPORT'].includes(user.role))
    return (
      <WorkspaceLayout variant="wide" title="Тарифы и подписки">
        <p>Недостаточно прав.</p>
      </WorkspaceLayout>
    );
  return (
    <WorkspaceLayout variant="wide" title="Управление тарифами и подписками">
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <nav className="workspace-section-nav" aria-label="Разделы управления тарифами">
        <a href="#billing-tariffs">Тарифы</a>
        <a href="#billing-schedule">Расписание</a>
        <a href="#billing-organizations">Подписки организаций</a>
        {canWrite && <a href="#billing-access">Временный доступ</a>}
        <a href="#billing-pauses">Паузы</a>
      </nav>
      <h2 id="billing-tariffs">Тарифы</h2>
      {canWrite && (
        <>
          <h2>{editing ? 'Новая версия' : 'Создать тариф'}</h2>
          <form key={editing?.versionId || 'new'} onSubmit={save}>
            <label>
              Код
              <input
                name="code"
                defaultValue={editing?.code}
                disabled={!!editing}
                pattern="[a-z][a-z0-9_-]{1,63}"
                required
              />
            </label>
            <label>
              Название
              <input name="name" defaultValue={editing?.terms.name} maxLength={120} required />
            </label>
            <label>
              Описание
              <textarea name="description" defaultValue={editing?.terms.description || ''} />
            </label>
            <label>
              Период
              <select name="period" defaultValue={editing?.terms.billingPeriod || 'MONTH'}>
                <option value="TRIAL">Пробный календарный месяц</option>
                <option value="MONTH">Календарный месяц</option>
                <option value="YEAR">Календарный год</option>
              </select>
            </label>
            <label>
              Стоимость RUB
              <input
                name="price"
                type="number"
                step="0.01"
                min="0"
                max="9999999999.99"
                defaultValue={editing?.terms.price || '0.00'}
                required
              />
            </label>
            <label>
              Лимит сотрудников
              <input
                name="limit"
                type="number"
                min="0"
                max="10000"
                defaultValue={editing?.terms.employeeLimit ?? 0}
                required
              />
            </label>
            {(['tickets', 'chat', 'attachments'] as const).map((key) => (
              <label key={key}>
                <input
                  type="checkbox"
                  name={key}
                  defaultChecked={editing ? editing.terms.features[key] : true}
                />
                {{ tickets: 'Тикеты', chat: 'Чат', attachments: 'Вложения' }[key]}
              </label>
            ))}
            <label>
              Поддержка
              <select name="support" defaultValue={editing?.terms.supportLevel || 'BUSINESS_HOURS'}>
                <option value="TRIAL">Пробная</option>
                <option value="BUSINESS_HOURS">Рабочие часы</option>
                <option value="PRIORITY">Приоритетная</option>
              </select>
            </label>
            {editing && (
              <label>
                Применить с даты (пусто — сейчас)
                <input name="at" type="datetime-local" />
              </label>
            )}
            <label>
              Основание
              <input name="reason" minLength={10} maxLength={1000} required />
            </label>
            <button disabled={busy}>Сохранить тариф</button>
            {editing && (
              <button type="button" onClick={() => setEditing(undefined)}>
                Создать другой тариф
              </button>
            )}
          </form>
        </>
      )}
      {tariffs.length === 0 && <p>Тарифов пока нет.</p>}
      {tariffs.map((t) => (
        <article key={t.id}>
          <TariffCard tariff={t} />
          <p>{t.status}</p>
          <button
            disabled={busy}
            onClick={() => {
              void api<BillingHistoryData>(`/tariffs/${t.id}/versions`)
                .then(setHistory)
                .catch((e) => setError(errorMessage(e)));
            }}
          >
            Версии и история {t.terms.name}
          </button>
          {canWrite && (
            <>
              <button onClick={() => setEditing(t)}>Изменить {t.terms.name}</button>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  if (f.get('at'))
                    void action(`/tariffs/${t.id}/scheduled`, {
                      revision: t.revision,
                      at: new Date(String(f.get('at'))).toISOString(),
                      change: 'DELETE',
                      reason: f.get('reason'),
                    });
                  else
                    void action(
                      `/tariffs/${t.id}/state`,
                      { revision: t.revision, status: f.get('status'), reason: f.get('reason') },
                      'PUT',
                    );
                }}
              >
                <label>
                  Состояние
                  <select name="status" defaultValue={t.status}>
                    <option value="DRAFT">Черновик</option>
                    <option value="PUBLISHED">Опубликовать / восстановить</option>
                    <option value="DISABLED">Отключить</option>
                    <option value="DELETED">Удалить из каталога</option>
                  </select>
                </label>
                <label>
                  Запланировать удаление на дату
                  <input name="at" type="datetime-local" />
                </label>
                <label>
                  Основание
                  <input name="reason" minLength={10} required />
                </label>
                <button disabled={busy}>Применить состояние</button>
              </form>
            </>
          )}
        </article>
      ))}
      {history && <BillingHistoryPanel data={history} />}
      <h2 id="billing-schedule">Запланированные изменения</h2>
      {schedules.map((s) => (
        <article key={s.id} className="billing-card">
          <p>
            {s.change_type} · {new Date(s.scheduled_at).toLocaleString()} · {s.status}
          </p>
          {canWrite && s.status === 'SCHEDULED' && (
            <>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  void action(
                    `/tariffs/scheduled/${s.id}`,
                    {
                      revision: s.revision,
                      at: new Date(String(f.get('at'))).toISOString(),
                      reason: f.get('reason'),
                    },
                    'PATCH',
                  );
                }}
              >
                <label>
                  Новая дата
                  <input name="at" type="datetime-local" required />
                </label>
                <label>
                  Основание изменения
                  <input name="reason" minLength={10} required />
                </label>
                <button disabled={busy}>Изменить дату</button>
              </form>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void action(`/tariffs/scheduled/${s.id}/cancel`, {
                    reason: new FormData(e.currentTarget).get('reason'),
                  });
                }}
              >
                <label>
                  Причина отмены
                  <input name="reason" minLength={10} required />
                </label>
                <button disabled={busy}>Отменить изменение</button>
              </form>
            </>
          )}
        </article>
      ))}
      <h2 id="billing-organizations">Подписки организаций</h2>
      {orgs.map((o) => (
        <p key={o.id}>
          <Link to={'/billing/admin/' + o.id}>{o.name}</Link>
        </p>
      ))}
      <h2 id="billing-access">Временная возможность нескольким организациям</h2>
      {canWrite && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget),
              key = String(f.get('key'));
            void action('/subscriptions/admin/capabilities', {
              organizationIds: f.getAll('org'),
              capability: {
                key,
                value: key === 'employeeLimit' ? Number(f.get('value')) : true,
                startsAt: new Date(String(f.get('start'))).toISOString(),
                endsAt: new Date(String(f.get('end'))).toISOString(),
                reason: f.get('reason'),
              },
            });
          }}
        >
          <label>
            Организации
            <select name="org" multiple required>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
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
            <input name="reason" minLength={10} required />
          </label>
          <button disabled={busy}>Предоставить выбранным</button>
        </form>
      )}
      <h2 id="billing-pauses">Приостановка отсчёта</h2>
      {canWrite && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void action('/subscriptions/admin/pauses', {
              scope: f.get('scope'),
              organizationIds: f.getAll('org'),
              reason: f.get('reason'),
            });
          }}
        >
          <label>
            Область
            <select name="scope">
              <option value="GLOBAL">Все платные подписки</option>
              <option value="SELECTED_ORGANIZATIONS">Выбранные организации</option>
            </select>
          </label>
          <label>
            Организации (только для выборочной паузы)
            <select name="org" multiple>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Причина
            <input name="reason" minLength={10} required />
          </label>
          <button disabled={busy}>Приостановить отсчёт</button>
        </form>
      )}
      {pauses.map((p) => (
        <article className="billing-card" key={p.id}>
          <p>
            {p.scope} · {p.status}
          </p>
          <p>
            {p.reason} · {new Date(p.started_at).toLocaleString()}
          </p>
          <button
            onClick={() => {
              void api<BillingHistoryData>(`/subscriptions/admin/pauses/${p.id}/history`)
                .then(setHistory)
                .catch((e) => setError(errorMessage(e)));
            }}
          >
            История паузы
          </button>
          {canWrite && p.status === 'ACTIVE' && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void action(`/subscriptions/admin/pauses/${p.id}/resume`, {
                  reason: new FormData(e.currentTarget).get('reason'),
                });
              }}
            >
              <label>
                Основание возобновления
                <input name="reason" minLength={10} required />
              </label>
              <button disabled={busy}>Возобновить отсчёт</button>
            </form>
          )}
        </article>
      ))}
      <nav>
        <button disabled={page === 1} onClick={() => setPage((p) => p - 1)}>
          Назад
        </button>
        <span>Страница {page}</span>
        <button
          disabled={[tariffs, orgs, schedules, pauses].every((r) => r.length < 20)}
          onClick={() => setPage((p) => p + 1)}
        >
          Далее
        </button>
      </nav>
    </WorkspaceLayout>
  );
}
