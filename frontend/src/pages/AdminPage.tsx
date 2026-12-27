import { FieldInput } from '../components/FormValidation';
import { ActionForm, ActionMenu, useConfirm } from '../components/Ui';
import { ExportsPanel } from './ExportsPanel';
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  roleLabels,
  supportQueueAccessReason,
  type ChatSupportQueue,
  type Role,
} from '@insource/shared';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
import { api, errorMessage } from '../api/client';
import { useBranding } from '../features/BrandingProvider';
import { useAuth } from '../features/auth/AuthProvider';
import './admin.css';

const sections = [
  ['overview', 'Обзор'],
  ['organizations', 'Организации'],
  ['users', 'Пользователи'],
  ['support', 'Сотрудники поддержки'],
  ['support-requests', 'Запросы поддержки'],
  ['tickets', 'Тикеты'],
  ['tariffs', 'Тарифы'],
  ['subscriptions', 'Подписки'],
  ['finance', 'Финансы'],
  ['category-templates', 'Шаблоны категорий'],
  ['archive', 'Архив'],
  ['exports', 'История экспортов'],
  ['settings', 'Настройки'],
  ['audit', 'Журнал действий'],
  ['diagnostics', 'Состояние системы'],
] as const;
type Section = (typeof sections)[number][0];
type Row = Record<string, string | number | boolean | null | undefined>;
const labels: Record<string, string> = {
  id: 'Идентификатор',
  name: 'Название',
  title: 'Тикет',
  requestedAt: 'Время запроса',
  email: 'Почта',
  directorEmail: 'Почта директора',
  firstName: 'Имя',
  lastName: 'Фамилия',
  role: 'Роль',
  status: 'Состояние',
  createdAt: 'Создано',
  emailVerifiedAt: 'Подтверждение почты',
  organization: 'Организация',
  subscriptionStatus: 'Подписка',
  startsAt: 'Начало',
  endsAt: 'Окончание',
  tariff: 'Тариф',
  version: 'Версия',
  employeeLimit: 'Лимит сотрудников',
  count: 'Количество',
  added: 'Новые за период',
  endingSoon: 'Заканчиваются за 7 дней',
  unassignedCommon: 'Непринятые общие',
  overdue: 'Просроченные',
  scope: 'Область',
  provider: 'Контур',
  purpose: 'Назначение',
  amount: 'Сумма',
  currency: 'Валюта',
  received: 'Поступления',
  returned: 'Возвраты',
  day: 'Дата',
  applicationStatus: 'Применение',
  action: 'Действие',
  entity: 'Объект',
  actorName: 'Инициатор',
  reason: 'Основание',
  before: 'До изменения',
  after: 'После изменения',
  active: 'Применять к новым организациям',
  externalId: 'Идентификатор банка',
  confirmedAt: 'Подтверждено',
  nextCheckAt: 'Следующая проверка',
  attempts: 'Попытки',
  processedAt: 'Обработано',
  blockedReason: 'Причина блокировки',
  blockedAt: 'Заблокирована',
  archivedAt: 'Архивирована',
  remainingSeconds: 'Остаток оплаченного времени (сек.)',
  processing: 'Обработка',
  isCurrent: 'Текущий период',
  subscriptionId: 'Период подписки',
};
const states: Record<string, string> = {
  ACTIVE: 'Активно',
  BLOCKED: 'Заблокировано',
  PENDING: 'Ожидает',
  DELETED: 'Удалено',
  ARCHIVED: 'В архиве',
  PENDING_CONFIRMATION: 'Ожидает подтверждения',
  PUBLISHED: 'Опубликовано',
  NEW: 'Новое',
  IN_PROGRESS: 'В работе',
  AWAITING_CONFIRMATION: 'Ожидает подтверждения',
  CLOSED: 'Закрыто',
  TRIAL: 'Пробный',
  PAUSED: 'Приостановлено',
  EXPIRED: 'Истекло',
  CANCELLED: 'Отменено',
  UNPAID: 'Не оплачено',
  SUCCEEDED: 'Подтверждено',
  FAILED: 'Ошибка',
  APPLIED: 'Применено',
  REVIEW: 'Требует проверки',
  REFUNDED: 'Возвращено',
  PARTIALLY_REFUNDED: 'Частичный возврат',
  PROVISION: 'Подключение',
  RENEWAL: 'Продление',
  CHANGE: 'Смена тарифа',
  up: 'Работает',
  unavailable: 'Недоступно',
  unknown: 'Неизвестно',
  'tbank-demo': 'Т-Банк (режим проверки)',
  'local-simulation': 'Локальная оплата',
  tbank: 'Т-Банк',
};
function format(value: Row[string], key: string) {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'Да' : 'Нет';
  if (key === 'role') return roleLabels[value as Role] ?? String(value);
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value))
    return new Date(value).toLocaleString('ru-RU');
  return states[String(value)] ?? String(value);
}
function Table({
  items,
  keys,
  href,
}: {
  items: Row[];
  keys: string[];
  href?: (row: Row) => string | undefined;
}) {
  const { user } = useAuth();
  if (!items.length) return <p>Записей нет.</p>;
  return (
    <div className="admin-table-scroll" tabIndex={0} role="region" aria-label="Результаты">
      <table className="admin-table">
        <thead>
          <tr>
            {keys.map((key) => (
              <th key={key} scope="col">
                {labels[key] ?? key}
              </th>
            ))}
            {href && <th scope="col">Карточка</th>}
          </tr>
        </thead>
        <tbody>
          {items.map((row, i) => (
            <tr key={String(row.id ?? i)}>
              {keys.map((key) => (
                <td key={key} data-label={labels[key] ?? key}>
                  {format(row[key], key)}
                </td>
              ))}
              {href && (
                <td>
                  {href(row) ? (
                    <ActionMenu label="Действия с записью">
                      <Link to={href(row)!}>Просмотреть</Link>
                      {user?.role === 'PLATFORM_ADMIN' &&
                        !user.readOnly &&
                        row.role !== 'PLATFORM_ADMIN' &&
                        /\/admin\/(organizations|users)\//.test(href(row)!) && (
                          <>
                            {row.status === 'ACTIVE' && (
                              <Link to={href(row)! + '?action=BLOCK'}>Заблокировать</Link>
                            )}
                            {row.status === 'BLOCKED' && (
                              <Link to={href(row)! + '?action=UNBLOCK'}>Разблокировать</Link>
                            )}
                            {href(row)!.includes('/organizations/') &&
                              ['ACTIVE', 'BLOCKED', 'ARCHIVED'].includes(String(row.status)) &&
                              (row.status === 'ARCHIVED' ? (
                                <Link to={href(row)! + '?action=RESTORE'}>Восстановить</Link>
                              ) : (
                                <Link to={href(row)! + '?action=ARCHIVE'}>Архивировать</Link>
                              ))}
                          </>
                        )}
                    </ActionMenu>
                  ) : (
                    '—'
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function Details({ data, keys }: { data: Row; keys: string[] }) {
  return (
    <dl className="workspace-details">
      {keys.map((key) => (
        <div key={key}>
          <dt>{labels[key] ?? key}</dt>
          <dd>{format(data[key], key)}</dd>
        </div>
      ))}
    </dl>
  );
}
function useLoad<T>(path: string, revision: number) {
  const [response, setResponse] = useState<{ path: string; data?: T; error?: string }>();
  useEffect(() => {
    const abort = new AbortController();
    if (path)
      void api<T>(path, { signal: abort.signal })
        .then((data) => setResponse({ path, data }))
        .catch((error) => {
          if (!abort.signal.aborted) setResponse({ path, error: errorMessage(error) });
        });
    return () => abort.abort();
  }, [path, revision]);
  return response?.path === path ? response : undefined;
}

interface DashboardData {
  organizations: Row[];
  users: Row[];
  tickets: Row[];
  subscriptions: Row[];
  changes: Row[];
  pauses: Row[];
  capabilities: Row[];
  from: string;
  to: string;
  financial?: { payments: Row[]; refunds: Row[]; daily: Row[]; liveEnabled: boolean };
}
function Dashboard({ query }: { query: string }) {
  const result = useLoad<DashboardData>('/admin/dashboard?' + query, 0);
  if (!result) return <p role="status">Загружаем статистику…</p>;
  if (!result.data) return <p role="alert">{result.error}</p>;
  const d = result.data;
  const total = (rows: Row[]) => rows.reduce((sum, row) => sum + Number(row.count ?? 0), 0);
  const items = [
    ['Организации', d.organizations, 'organizations'],
    ['Пользователи', d.users, 'users'],
    ['Тикеты', d.tickets, 'tickets'],
    ['Подписки', d.subscriptions, 'subscriptions'],
  ] as const;
  return (
    <>
      <p className="hint">
        Период с {d.from} по {d.to}, UTC
      </p>
      <div className="workspace-grid admin-metrics">
        {items.map(([name, rows, path]) => (
          <Link
            className="workspace-tile"
            key={path}
            to={path === 'tickets' ? '/tickets' : '/admin/' + path}
          >
            <span>{name}</span>
            <strong>{total(rows)}</strong>
          </Link>
        ))}
      </div>
      <div className="admin-columns">
        <section>
          <h2>Организации</h2>
          <Table items={d.organizations} keys={['status', 'count', 'added']} />
        </section>
        <section>
          <h2>Пользователи по ролям</h2>
          <Table items={d.users} keys={['role', 'status', 'count', 'added']} />
        </section>
        <section>
          <h2>Тикеты по статусам</h2>
          <Table items={d.tickets} keys={['status', 'count', 'unassignedCommon', 'overdue']} />
        </section>
        <section>
          <h2>Текущие периоды подписок</h2>
          <Table items={d.subscriptions} keys={['tariff', 'status', 'count', 'endingSoon']} />
        </section>
        <section>
          <h2>Смена тарифа</h2>
          <Table items={d.changes} keys={['status', 'count']} />
        </section>
        <section>
          <h2>Действующие паузы и права</h2>
          <Table items={d.pauses} keys={['scope', 'count']} />
          <p>Временных возможностей: {total(d.capabilities)}</p>
        </section>
      </div>
      {d.financial && (
        <section>
          <h2>Финансы</h2>
          <p className="notice">Рабочий платёжный терминал отключён. Контуры показаны отдельно.</p>
          <Table
            items={d.financial.payments}
            keys={['provider', 'currency', 'status', 'count', 'received']}
          />
          <h3>Возвраты</h3>
          <Table
            items={d.financial.refunds}
            keys={['provider', 'currency', 'status', 'count', 'returned']}
          />
          <h3>Поступления по дням</h3>
          <Table items={d.financial.daily} keys={['day', 'provider', 'currency', 'received']} />
        </section>
      )}
    </>
  );
}

const listColumns: Partial<Record<Section, string[]>> = {
  organizations: ['name', 'directorEmail', 'status', 'createdAt'],
  archive: ['name', 'directorEmail', 'status', 'createdAt'],
  users: ['email', 'firstName', 'lastName', 'role', 'status', 'createdAt'],
  support: ['email', 'firstName', 'status', 'createdAt'],
  subscriptions: ['organization', 'tariff', 'version', 'status', 'startsAt', 'endsAt'],
  finance: [
    'id',
    'organization',
    'purpose',
    'amount',
    'currency',
    'provider',
    'status',
    'applicationStatus',
  ],
  audit: ['createdAt', 'actorName', 'role', 'action', 'entity', 'status'],
};
const operations: Record<string, string> = {
  BLOCK: 'Заблокировать',
  UNBLOCK: 'Разблокировать',
  DELETE: 'Удалить аккаунт с сохранением истории',
  REVOKE_SESSIONS: 'Завершить сеансы пользователя',
  RESET_PASSWORD: 'Отправить ссылку сброса пароля',
  RENAME: 'Изменить название',
  ARCHIVE: 'Архивировать организацию',
  RESTORE: 'Восстановить организацию',
};
function Entity({ section, id, canWrite }: { section: Section; id: string; canWrite: boolean }) {
  const confirm = useConfirm();
  const [actionParams] = useSearchParams();
  const requestedAction = actionParams.get('action') || '';
  const [reason, setReason] = useState('');
  const [revision, setRevision] = useState(0);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const type = section === 'archive' ? 'organizations' : section === 'support' ? 'users' : section;
  const path =
    type === 'audit'
      ? '/admin/audit/' + id
      : reason
        ? '/admin/' + type + '/' + id + '?platformReason=' + encodeURIComponent(reason)
        : '';
  const bank = useLoad<{ mode: string }>(
    type === 'finance' && canWrite ? '/payments/availability' : '',
    0,
  );
  const result = useLoad<Record<string, Row | Row[]> | Row>(path, revision);
  if (!path)
    return (
      <ActionForm
        title="Основание просмотра"
        initiallyOpen
        onSubmit={(e) => {
          e.preventDefault();
          setReason(String(new FormData(e.currentTarget).get('reason')));
        }}
      >
        <label>
          Основание просмотра
          <input name="reason" required minLength={10} maxLength={1000} />
        </label>
        <button>Открыть карточку</button>
      </ActionForm>
    );
  if (!result) return <p role="status">Загружаем карточку…</p>;
  if (!result.data) return <p role="alert">{result.error}</p>;
  if (type === 'audit')
    return (
      <Details
        data={result.data as Row}
        keys={[
          'id',
          'createdAt',
          'actorName',
          'role',
          'action',
          'entity',
          'status',
          'reason',
          'before',
          'after',
        ]}
      />
    );
  const d = result.data as Record<string, Row | Row[]>;
  const record =
    type === 'finance'
      ? (d.order as Row)
      : type === 'users'
        ? (d.user as Row)
        : (d.organization as Row);
  if (!record) return <p>Карточка недоступна.</p>;
  const isOrg = type === 'organizations';
  const choices = isOrg
    ? record.status === 'ARCHIVED'
      ? ['RESTORE']
      : record.status === 'BLOCKED'
        ? ['UNBLOCK', 'RENAME', 'ARCHIVE']
        : record.status === 'ACTIVE'
          ? ['BLOCK', 'RENAME', 'ARCHIVE']
          : ['RENAME']
    : record.role === 'PLATFORM_ADMIN' || record.status === 'DELETED'
      ? []
      : [
          ...(record.status === 'ACTIVE'
            ? ['BLOCK', 'RESET_PASSWORD', 'REVOKE_SESSIONS']
            : record.status === 'BLOCKED'
              ? ['UNBLOCK', 'REVOKE_SESSIONS']
              : []),
          ...(record.role === 'ORG_DIRECTOR' ? [] : ['DELETE']),
        ];
  return (
    <>
      <Details
        data={record}
        keys={
          type === 'finance'
            ? [
                'id',
                'organization',
                'provider',
                'status',
                'applicationStatus',
                'amount',
                'currency',
                'tariff',
                'version',
                'externalId',
                'subscriptionId',
                'confirmedAt',
                'nextCheckAt',
                'attempts',
              ]
            : isOrg
              ? [
                  'name',
                  'status',
                  'directorEmail',
                  'tariff',
                  'subscriptionStatus',
                  'endsAt',
                  'employeeLimit',
                  'blockedReason',
                  'blockedAt',
                  'archivedAt',
                ]
              : ['email', 'firstName', 'lastName', 'role', 'status', 'emailVerifiedAt', 'createdAt']
        }
      />
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {isOrg && (
        <nav aria-label="Данные организации">
          <Link
            to={'/tickets?organizationId=' + id + '&platformReason=' + encodeURIComponent(reason)}
          >
            Тикеты и переписки
          </Link>
          <Link to={'/billing/admin/' + id}>Подписка и лимиты</Link>
          {canWrite && (
            <>
              <Link to={'/admin/finance?organizationId=' + id}>Платежи организации</Link>
              <Link to={'/admin/exports?organizationId=' + id}>Экспорт</Link>
            </>
          )}
          {canWrite && record.directorId && (
            <Link to={'/admin/users/' + record.directorId}>Карточка директора</Link>
          )}
        </nav>
      )}
      {canWrite && type !== 'finance' && choices.length > 0 && (
        <ActionForm
          title={operations[requestedAction] || 'Действия с записью'}
          initiallyOpen={!!requestedAction}
          key={String(record.status)}
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy) return;
            const f = new FormData(e.currentTarget),
              operation = String(f.get('operation'));
            if (operation !== 'ARCHIVE' && !(await confirm({ title: operations[operation] + '?' })))
              return;
            setBusy(true);
            setError('');
            setMessage('');
            try {
              await api('/admin/' + type + '/' + id + '/actions', {
                method: 'POST',
                body: {
                  operation,
                  reason: f.get('reason'),
                  ...(operation === 'RENAME' ? { name: f.get('name') } : {}),
                },
              });
              setMessage('Действие выполнено');
              setRevision((v) => v + 1);
            } catch (err) {
              setError(errorMessage(err));
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Операция
            <select name="operation" defaultValue={requestedAction || undefined}>
              {choices.map((c) => (
                <option key={c} value={c}>
                  {operations[c]}
                </option>
              ))}
            </select>
          </label>
          {isOrg && (
            <label>
              Новое название (для переименования)
              <input name="name" maxLength={190} defaultValue={String(record.name ?? '')} />
            </label>
          )}
          <label>
            Основание
            <input name="reason" required minLength={10} maxLength={1000} />
          </label>
          <button disabled={busy}>Подтвердить действие</button>
        </ActionForm>
      )}
      {type === 'finance' &&
        canWrite &&
        bank?.data?.mode === 'demo' &&
        record.provider === 'tbank-demo' &&
        record.status === 'SUCCEEDED' &&
        (((d.refunds as Row[]) ?? []).every(
          (row) => row.status !== 'PROCESSING' && row.status !== 'SUCCEEDED',
        ) ||
          record.applicationStatus === 'REVIEW') && (
          <ActionForm
            title={'Финансовая операция'}
            onSubmit={async (e) => {
              e.preventDefault();
              if (busy) return;
              const f = new FormData(e.currentTarget),
                retry = record.applicationStatus === 'REVIEW';
              if (
                !(await confirm({
                  title: retry
                    ? 'Повторить применение подтверждённого платежа?'
                    : `Вернуть полную сумму ${record.amount} ${record.currency} в режиме DEMO?`,
                }))
              )
                return;
              setBusy(true);
              setError('');
              setMessage('');
              try {
                await api('/payments/admin/' + id + (retry ? '/retry' : '/refunds'), {
                  method: 'POST',
                  body: {
                    reason: f.get('reason'),
                    ...(!retry ? { operationId: crypto.randomUUID() } : {}),
                  },
                });
                setMessage(
                  retry ? 'Платёж поставлен на повторную обработку.' : 'Запрос на возврат принят.',
                );
                setRevision((v) => v + 1);
              } catch (err) {
                setError(errorMessage(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            {record.applicationStatus !== 'REVIEW' && (
              <p>
                Доступный полный возврат: {record.amount} {record.currency}.
              </p>
            )}
            <label>
              Основание
              <input name="reason" required minLength={10} maxLength={1000} />
            </label>
            <button disabled={busy || record.applicationStatus === 'PENDING'}>
              {record.applicationStatus === 'REVIEW'
                ? 'Повторить применение'
                : 'Подтвердить полный возврат'}
            </button>
          </ActionForm>
        )}
      {Object.entries({
        employees: 'Сотрудники',
        clients: 'Клиенты',
        organizations: 'Организации',
        history: 'Действия',
        archive: 'Архивирование и восстановление',
        events: 'События платежа',
        refunds: 'Возвраты',
      }).map(([field, label]) => {
        const rows = d[field];
        if (!Array.isArray(rows)) return null;
        const keys =
          field === 'events'
            ? ['createdAt', 'status', 'processing']
            : field === 'refunds'
              ? ['amount', 'currency', 'status', 'reason', 'processedAt']
              : field === 'archive'
                ? ['action', 'createdAt', 'reason', 'tariff', 'remainingSeconds']
                : field === 'history'
                  ? ['action', 'status', 'createdAt']
                  : field === 'organizations'
                    ? ['name', 'status']
                    : ['firstName', 'lastName', 'status'];
        return (
          <section key={field}>
            <h2>{label}</h2>
            <Table
              items={rows}
              keys={keys}
              href={
                field === 'organizations' ? (row) => '/admin/organizations/' + row.id : undefined
              }
            />
          </section>
        );
      })}
    </>
  );
}

function Special({ section, canWrite }: { section: Section; canWrite: boolean }) {
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const path = section === 'support' ? '' : '/admin/' + section;
  const settings = useLoad<{
    branding: { name: string; revision: number };
    policies: Record<string, { value: number | string[]; revision: number }>;
    contact: { value: string | null; revision: number };
    systemEmail: { value: string | null; revision: number };
    senderOptions: string[];
    defaultSender: string;
    logoRevision: number;
    logoMaxBytes: number;
    storageMaxBytes: number;
    formats: string[];
    filesPerMessage: number;
    messageBytes: number;
  }>(section === 'settings' ? path : '', revision);
  const templates = useLoad<{ items: Row[] }>(
    section === 'category-templates' ? path : '',
    revision,
  );
  const diagnostics = useLoad<Record<string, Row[] | string>>(
    section === 'diagnostics' ? path : '',
    revision,
  );
  async function save(url: string, method: string, body: unknown, success: string) {
    if (busy) return;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await api(url, { method, body });
      if (
        url === '/admin/settings/platform-name' ||
        url === '/admin/settings/logo' ||
        url.endsWith('/platform_contact_email')
      )
        window.dispatchEvent(new Event('insource:branding'));
      setNotice(success);
      setRevision((n) => n + 1);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  const notices = (
    <>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </>
  );
  if (section === 'support')
    return (
      canWrite && (
        <>
          <h2>Пригласить сотрудника поддержки</h2>
          {notices}
          <ActionForm
            title={'Пригласить сотрудника поддержки'}
            validateFields
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void save(
                '/admin/support',
                'POST',
                { email: f.get('email'), reason: f.get('reason') },
                'Письмо активации поставлено в очередь.',
              );
            }}
          >
            <label>
              Электронная почта
              <FieldInput type="email" name="email" required maxLength={254} />
            </label>
            <label>
              Основание
              <FieldInput name="reason" required minLength={10} maxLength={1000} />
            </label>
            <button disabled={busy}>Отправить приглашение</button>
          </ActionForm>
        </>
      )
    );
  if (section === 'settings') {
    if (!settings) return <p role="status">Загружаем настройки…</p>;
    if (!settings.data) return <p role="alert">{settings.error}</p>;
    const {
      branding,
      policies,
      storageMaxBytes,
      formats,
      systemEmail,
      contact,
      senderOptions,
      defaultSender,
      logoRevision,
      logoMaxBytes,
      filesPerMessage,
      messageBytes,
    } = settings.data;
    const policyForm = (key: string, label: string, min?: number, max?: number) => {
      const policy = policies[key]!;
      const value = policy.value;
      return (
        <div className="entity-row" key={key + ':' + policy.revision}>
          <div className="entity-row-main">
            <h3>{label}</h3>
            <p>{Array.isArray(value) ? value.join(', ') : String(value)}</p>
          </div>
          {canWrite && (
            <ActionMenu label={'Настройка ' + label}>
              <ActionForm
                title={'Изменить: ' + label}
                key={key + ':' + policy.revision}
                aria-label={label}
                onSubmit={(event) => {
                  event.preventDefault();
                  const fields = new FormData(event.currentTarget);
                  void save(
                    '/admin/settings/policies/' + key,
                    'PATCH',
                    {
                      revision: policy.revision,
                      reason: fields.get('reason'),
                      value:
                        typeof value === 'number'
                          ? Number(fields.get('value'))
                          : fields.getAll('mime'),
                    },
                    'Настройка сохранена.',
                  );
                }}
              >
                <fieldset disabled={!canWrite || busy}>
                  {typeof value === 'number' ? (
                    <label>
                      {label}
                      <input
                        type="number"
                        name="value"
                        min={min}
                        max={max}
                        required
                        defaultValue={
                          key === 'max_file_size_bytes' ? Math.min(value, storageMaxBytes) : value
                        }
                      />
                    </label>
                  ) : (
                    <>
                      <legend>{label}</legend>
                      {formats.map((mime) => (
                        <label key={mime}>
                          <input
                            type="checkbox"
                            name="mime"
                            value={mime}
                            defaultChecked={value.includes(mime)}
                          />{' '}
                          {mime}
                        </label>
                      ))}
                    </>
                  )}
                  {canWrite && (
                    <>
                      <label>
                        Основание
                        <input name="reason" required minLength={10} maxLength={1000} />
                      </label>
                      <button>Сохранить</button>
                    </>
                  )}
                </fieldset>
              </ActionForm>
            </ActionMenu>
          )}
        </div>
      );
    };
    return (
      <>
        {notices}
        <section>
          <h2>Безопасность</h2>
          <p>Сессия действует до выхода или серверного отзыва.</p>
          {policyForm('minimum_password_length', 'Минимальная длина пароля', 10, 128)}
          {policyForm('failed_login_limit', 'Попыток до временной блокировки', 1, 5)}
        </section>
        <section>
          <h2>Вложения</h2>
          <p>
            До {filesPerMessage} файлов, {messageBytes / 1048576} MiB на сообщение. Квоты
            организации нет.
          </p>
          {policyForm(
            'max_file_size_bytes',
            'Максимальный размер файла (байт)',
            1,
            storageMaxBytes,
          )}
          {policyForm('allowed_mime_types', 'Разрешённые форматы')}
        </section>
        <h2>Общие настройки</h2>
        {(
          [
            ['platform_contact_email', 'Контактная почта', contact],
            ['system_email', 'Системная почта', systemEmail],
          ] as const
        ).map(([key, label, setting]) => (
          <div className="entity-row" key={key + ':' + setting.revision}>
            <div className="entity-row-main">
              <h3>{label}</h3>
              <p>{String(setting.value || 'Не указана')}</p>
            </div>
            {canWrite && (
              <ActionMenu label={'Настройка ' + label}>
                <ActionForm
                  title={'Изменить: ' + label}
                  validateFields
                  key={key + ':' + setting.revision}
                  onSubmit={(event) => {
                    event.preventDefault();
                    const fields = new FormData(event.currentTarget);
                    void save(
                      '/admin/settings/general/' + key,
                      'PATCH',
                      {
                        value: fields.get('email') || null,
                        revision: setting.revision,
                        reason: fields.get('reason'),
                      },
                      'Адрес сохранён.',
                    );
                  }}
                >
                  <fieldset disabled={!canWrite || busy}>
                    <label>
                      {label}
                      {key === 'system_email' ? (
                        <select name="email" defaultValue={setting.value ?? ''}>
                          <option value="">По умолчанию ({defaultSender})</option>
                          {senderOptions.map((sender) => (
                            <option key={sender} value={sender}>
                              {sender}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <FieldInput
                          type="email"
                          name="email"
                          maxLength={254}
                          defaultValue={setting.value ?? ''}
                        />
                      )}
                    </label>
                    {canWrite && (
                      <>
                        <label>
                          Основание
                          <FieldInput name="reason" required minLength={10} maxLength={1000} />
                        </label>
                        <button>Сохранить</button>
                      </>
                    )}
                  </fieldset>
                </ActionForm>
              </ActionMenu>
            )}
          </div>
        ))}
        {canWrite && (
          <ActionForm
            title={'Изменить логотип'}
            key={'logo:' + logoRevision}
            onSubmit={(event) => {
              event.preventDefault();
              const fields = new FormData(event.currentTarget);
              const file = fields.get('logo');
              const remove =
                (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'remove';
              const payload = { revision: logoRevision, reason: fields.get('reason') };
              if (remove) {
                void save(
                  '/admin/settings/logo',
                  'PUT',
                  { ...payload, image: null },
                  'Логотип удалён.',
                );
                return;
              }
              if (
                !(file instanceof File) ||
                !file.size ||
                file.size > logoMaxBytes ||
                !['image/png', 'image/jpeg'].includes(file.type)
              ) {
                setError('Выберите PNG или JPEG размером до ' + logoMaxBytes / 1024 + ' KiB.');
                return;
              }
              const reader = new FileReader();
              reader.onerror = () => setError('Не удалось открыть изображение.');
              reader.onload = () => {
                const base64 = String(reader.result).split(',')[1];
                void save(
                  '/admin/settings/logo',
                  'PUT',
                  {
                    ...payload,
                    image: { mime: file.type, base64 },
                  },
                  'Логотип сохранён.',
                );
              };
              reader.readAsDataURL(file);
            }}
          >
            <fieldset disabled={busy}>
              <legend>Логотип</legend>
              <label>
                Изображение
                <input type="file" name="logo" accept="image/png,image/jpeg" />
              </label>
              <label>
                Основание
                <input name="reason" required minLength={10} maxLength={1000} />
              </label>
              <button value="save">Загрузить логотип</button>
              <button value="remove">Убрать логотип</button>
            </fieldset>
          </ActionForm>
        )}
        <ActionForm
          title={'Название платформы'}
          key={branding.revision}
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void save(
              '/admin/settings/platform-name',
              'PATCH',
              { name: f.get('name'), reason: f.get('reason'), revision: branding.revision },
              'Название сохранено.',
            );
          }}
        >
          <fieldset disabled={!canWrite || busy}>
            <label>
              Название платформы
              <input name="name" required maxLength={100} defaultValue={branding.name} />
            </label>
            {canWrite && (
              <>
                <label>
                  Основание
                  <input name="reason" required minLength={10} maxLength={1000} />
                </label>
                <button>Сохранить</button>
              </>
            )}
          </fieldset>
        </ActionForm>
      </>
    );
  }
  if (section === 'category-templates') {
    if (!templates) return <p role="status">Загружаем шаблоны…</p>;
    if (!templates.data) return <p role="alert">{templates.error}</p>;
    return (
      <>
        {notices}
        <p>
          Активные шаблоны копируются при создании организации. Её собственные категории можно
          менять отдельно.
        </p>
        {!canWrite ? (
          <Table items={templates.data.items} keys={['name', 'active']} />
        ) : (
          [{ id: undefined, name: '', active: true } as Row, ...templates.data.items].map((row) => (
            <div className="entity-row" key={String(row.id ?? 'new')}>
              <div className="entity-row-main">
                <h3>{String(row.name || 'Новый шаблон')}</h3>
                {row.id ? <p>{row.active ? 'Активен' : 'Отключён'}</p> : null}
              </div>
              <ActionMenu
                label={row.id ? 'Действия с шаблоном ' + String(row.name) : 'Создание шаблона'}
              >
                <ActionForm
                  title={row.id ? 'Изменить шаблон' : 'Создать шаблон'}
                  key={String(row.id ?? 'new') + ':' + String(row.revision ?? revision)}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    void save(
                      '/admin/category-templates' + (row.id ? '/' + row.id : ''),
                      row.id ? 'PATCH' : 'POST',
                      {
                        name: f.get('name'),
                        active: f.get('active') === 'on',
                        reason: f.get('reason'),
                        ...(row.id ? { revision: row.revision } : {}),
                      },
                      'Шаблон сохранён.',
                    );
                  }}
                >
                  <label>
                    Название шаблона
                    <input
                      name="name"
                      required
                      maxLength={120}
                      defaultValue={String(row.name ?? '')}
                    />
                  </label>
                  <label>
                    <input name="active" type="checkbox" defaultChecked={!!row.active} />
                    Применять к новым организациям
                  </label>
                  <label>
                    Основание
                    <input name="reason" required minLength={10} maxLength={1000} />
                  </label>
                  <button disabled={busy}>{row.id ? 'Сохранить шаблон' : 'Добавить шаблон'}</button>
                </ActionForm>
              </ActionMenu>
            </div>
          ))
        )}
      </>
    );
  }
  if (!diagnostics) return <p role="status">Проверяем сервисы…</p>;
  if (!diagnostics.data) return <p role="alert">{diagnostics.error}</p>;
  const status = diagnostics.data;
  return (
    <>
      <button className="secondary" onClick={() => setRevision((n) => n + 1)}>
        Обновить
      </button>
      <dl className="workspace-details">
        {Object.entries({
          backend: 'Backend',
          mysql: 'MySQL',
          redis: 'Redis',
          worker: 'Worker',
          storage: 'Файлы',
        }).map(([key, label]) => (
          <div key={key}>
            <dt>{label}</dt>
            <dd>{format(String(status[key] ?? 'unknown'), key)}</dd>
          </div>
        ))}
      </dl>
      {Object.entries({
        mail: 'Почтовая очередь',
        queue: 'Системная очередь BullMQ',
        notifications: 'Очередь уведомлений',
        payments: 'Подтверждённые платежи в обработке',
      }).map(
        ([key, label]) =>
          Array.isArray(status[key]) && (
            <section key={key}>
              <h2>{label}</h2>
              <Table items={status[key] as Row[]} keys={['status', 'count']} />
            </section>
          ),
      )}
    </>
  );
}

function Directory({ section, canWrite }: { section: Section; canWrite: boolean }) {
  const [params, setParams] = useSearchParams();
  const actual =
    section === 'archive' ? 'organizations' : section === 'support' ? 'users' : section;
  const query = new URLSearchParams(params);
  if (section === 'archive') query.set('status', 'ARCHIVED');
  if (section === 'support') query.set('role', 'PLATFORM_SUPPORT');
  const path = '/admin/' + actual + '?' + query.toString();
  const result = useLoad<{ items: Row[]; page: number; hasNext: boolean }>(path, 0);
  const update = (values: Record<string, string>) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) if (value) next.set(key, value);
    setParams(next);
  };
  return (
    <>
      {section === 'support' && <Special section={section} canWrite={canWrite} />}
      {section === 'finance' && (
        <p className="notice">
          Рабочая платёжная интеграция отключена. Локальные операции не приводят к списанию денег.
        </p>
      )}
      <form
        className="admin-filters"
        key={params.toString()}
        onSubmit={(e) => {
          e.preventDefault();
          update(
            Object.fromEntries([...new FormData(e.currentTarget)].map(([k, v]) => [k, String(v)])),
          );
        }}
      >
        <label>
          Поиск
          <input
            type="search"
            name="search"
            maxLength={120}
            defaultValue={params.get('search') ?? ''}
          />
        </label>
        {section !== 'archive' && (
          <label>
            Статус
            <select name="status" defaultValue={params.get('status') ?? ''}>
              <option value="">Все</option>
              {Object.entries(states)
                .filter(([k]) => /^[A-Z_]+$/.test(k))
                .map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
            </select>
          </label>
        )}
        {section === 'users' && (
          <label>
            Роль
            <select name="role" defaultValue={params.get('role') ?? ''}>
              <option value="">Все</option>
              {Object.entries(roleLabels).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        )}
        {['finance', 'subscriptions'].includes(section) && (
          <label>
            Организация (UUID)
            <input name="organizationId" defaultValue={params.get('organizationId') ?? ''} />
          </label>
        )}
        {section === 'audit' && (
          <>
            <label>
              Идентификатор инициатора
              <input name="actor" defaultValue={params.get('actor') ?? ''} />
            </label>
            <label>
              Действие
              <input name="action" maxLength={120} defaultValue={params.get('action') ?? ''} />
            </label>
            <label>
              Тип объекта
              <input name="entity" maxLength={80} defaultValue={params.get('entity') ?? ''} />
            </label>
          </>
        )}
        <label>
          С даты
          <input name="from" type="date" defaultValue={params.get('from') ?? ''} />
        </label>
        <label>
          По дату
          <input name="to" type="date" defaultValue={params.get('to') ?? ''} />
        </label>
        <label>
          Сортировка
          <select name="sort" defaultValue={params.get('sort') ?? 'newest'}>
            <option value="newest">Сначала новые</option>
            <option value="oldest">Сначала старые</option>
            <option value="name">По названию</option>
          </select>
        </label>
        <button>Применить фильтры</button>
      </form>
      {!result ? (
        <p role="status">Загружаем список…</p>
      ) : !result.data ? (
        <p role="alert">{result.error}</p>
      ) : (
        <>
          <Table
            items={result.data.items}
            keys={listColumns[section] ?? []}
            href={(row) =>
              section === 'subscriptions'
                ? '/billing/admin/' + row.organizationId
                : '/admin/' + section + '/' + row.id
            }
          />
          {(result.data.page > 1 || result.data.hasNext) && (
            <nav aria-label="Страницы списка">
              <button
                type="button"
                disabled={result.data.page <= 1}
                onClick={() =>
                  update({ ...Object.fromEntries(params), page: String(result.data!.page - 1) })
                }
              >
                Назад
              </button>
              <span>Страница {result.data.page}</span>
              <button
                type="button"
                disabled={!result.data.hasNext}
                onClick={() =>
                  update({ ...Object.fromEntries(params), page: String(result.data!.page + 1) })
                }
              >
                Далее
              </button>
            </nav>
          )}
        </>
      )}
    </>
  );
}

function SupportQueue() {
  const { contactEmail } = useBranding();
  const [params, setParams] = useSearchParams();
  const [revision, revise] = useState(0);
  const before = params.get('before');
  const query = before ? '?before=' + encodeURIComponent(before) : '';
  const result = useLoad<ChatSupportQueue>('/chat/support/requests' + query, revision);
  return (
    <>
      <div className="workspace-actions">
        <button type="button" onClick={() => revise((value) => value + 1)}>
          Обновить
        </button>
        {contactEmail && <a href={'mailto:' + contactEmail}>Передать администратору</a>}
      </div>
      {!result ? (
        <p role="status">Загружаем запросы…</p>
      ) : !result.data ? (
        <p role="alert">{result.error}</p>
      ) : result.data.items.length ? (
        <Table
          items={result.data.items.map((row) => ({
            ...row,
            status: row.state === 'REQUESTED' ? 'Ожидает подключения' : 'Вы участвуете',
          }))}
          keys={['title', 'requestedAt', 'status']}
          href={(row) =>
            '/tickets/' +
            row.ticketId +
            '?platformReason=' +
            encodeURIComponent(supportQueueAccessReason)
          }
        />
      ) : (
        <p>Нет доступных запросов на участие в переписке.</p>
      )}
      {(before || result?.data?.nextCursor) && (
        <nav className="workspace-actions" aria-label="Страницы запросов поддержки">
          {before && (
            <button type="button" onClick={() => setParams({})}>
              К началу
            </button>
          )}
          {result?.data?.nextCursor && (
            <button type="button" onClick={() => setParams({ before: result.data!.nextCursor! })}>
              Далее
            </button>
          )}
        </nav>
      )}
    </>
  );
}

export function AdminPage() {
  const { user } = useAuth();
  const route = useParams(),
    [params, setParams] = useSearchParams();
  const section = sections.find(([key]) => key === (route.section ?? 'overview'));
  const admin = user?.role === 'PLATFORM_ADMIN',
    support = user?.role === 'PLATFORM_SUPPORT';
  const canWrite = admin && !user?.readOnly;
  if (!admin && !support)
    return (
      <WorkspaceLayout title="Администрирование">
        <p role="alert">У вас нет доступа к панели платформы.</p>
      </WorkspaceLayout>
    );
  return (
    <WorkspaceLayout title={section?.[1] ?? 'Администрирование'} variant="wide">
      <nav className="admin-nav" aria-label="Разделы административной панели">
        {sections
          .filter(([key]) =>
            key === 'support-requests'
              ? support
              : admin || !['finance', 'exports', 'diagnostics'].includes(key),
          )
          .map(([key, name]) => {
            const to =
              key === 'overview'
                ? '/admin'
                : key === 'tickets'
                  ? '/tickets'
                  : key === 'tariffs'
                    ? '/billing/admin'
                    : '/admin/' + key;
            return (
              <Link key={key} to={to} aria-current={key === section?.[0] ? 'page' : undefined}>
                {name}
              </Link>
            );
          })}
      </nav>
      {user?.readOnly && <p className="notice">Аккаунт доступен только для чтения.</p>}
      {!section ||
      (!admin && ['finance', 'exports', 'diagnostics'].includes(section[0])) ||
      (!support && section[0] === 'support-requests') ? (
        <p role="alert">Раздел недоступен.</p>
      ) : section[0] === 'exports' ? (
        <ExportsPanel />
      ) : section[0] === 'support-requests' ? (
        <SupportQueue />
      ) : section[0] === 'overview' ? (
        <>
          <form
            className="admin-filters"
            key={params.toString()}
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget),
                next = new URLSearchParams();
              for (const [k, v] of f) if (v) next.set(k, String(v));
              setParams(next);
            }}
          >
            <label>
              С даты
              <input name="from" type="date" defaultValue={params.get('from') ?? ''} />
            </label>
            <label>
              По дату
              <input name="to" type="date" defaultValue={params.get('to') ?? ''} />
            </label>
            <button>Показать период</button>
          </form>
          <Dashboard query={params.toString()} />
        </>
      ) : route.id && listColumns[section[0]] && section[0] !== 'subscriptions' ? (
        <Entity key={route.id} section={section[0]} id={route.id} canWrite={canWrite} />
      ) : listColumns[section[0]] ? (
        <Directory key={section[0]} section={section[0]} canWrite={canWrite} />
      ) : ['settings', 'diagnostics', 'category-templates'].includes(section[0]) ? (
        <Special key={section[0]} section={section[0]} canWrite={canWrite} />
      ) : (
        <Link to={section[0] === 'tickets' ? '/tickets' : '/billing/admin'}>Перейти к разделу</Link>
      )}
    </WorkspaceLayout>
  );
}
