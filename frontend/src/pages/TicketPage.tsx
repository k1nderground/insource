import './ticket-detail.css';
import { clientConfig } from '../config';
import { ActionForm, ActionMenu } from '../components/Ui';
import { EditorForm } from '../components/Ui';
import { useAuth } from '../features/auth/AuthProvider';
import { ClientRating } from '../components/ClientRating';
import { TicketChat } from '../components/TicketChat';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ticketPriorities, ticketPriorityLabels, ticketStatusLabels } from '@insource/shared';
import type {
  CategoryView,
  OrganizationView,
  TicketAction,
  TicketEmployeeChoice,
  TicketHistoryItem,
  TicketView,
} from '@insource/shared';
import { api, errorMessage } from '../api/client';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
const events: Record<string, string> = {
  CREATED: 'Создан',
  UPDATED: 'Изменены параметры',
  ACCEPT: 'Принят сотрудником',
  ASSIGN: 'Исполнитель назначен',
  TRANSFER: 'Передан сотруднику',
  DECLINE: 'Возвращён в свободные',
  COMPLETE: 'Работа выполнена',
  CONFIRM: 'Выполнение подтверждено',
  REJECT: 'Возвращён в работу клиентом',
  CLOSE: 'Закрыт с причиной',
  ORGANIZATION_ARCHIVED: 'Организация архивирована',
  REOPEN: 'Открыт повторно',
  MOVED: 'Перенесён в другую организацию',
  CREATED_FROM_TRANSFER: 'Создан переносом',
};
const closeReasons: Record<string, string> = {
  CLIENT_CONFIRMED: 'Выполнение подтверждено клиентом',
  CLIENT_CLOSED: 'Закрыт клиентом',
  ORGANIZATION_ARCHIVED: 'Организация архивирована',
  CLIENT_CANCELLED_COMMON: 'Ожидание отменено клиентом',
  DIRECTOR_CLOSED: 'Завершён по решению директора',
  CLIENT_MOVED: 'Клиент перешёл в другую организацию',
};
function HistoryChanges({ changes }: { changes: Record<string, unknown> }) {
  const labels: Record<string, string> = {
    title: 'Название',
    description: 'Описание',
    desiredDeadline: 'Желаемый срок',
    priority: 'Приоритет',
    categoryId: 'Категория',
    assignee: 'Исполнитель',
  };
  const format = (value: unknown, key: string) => {
    if (value === null || value === undefined) return 'Не задано';
    if (key === 'priority' && typeof value === 'string')
      return ticketPriorityLabels[value as keyof typeof ticketPriorityLabels] || value;
    if (key === 'desiredDeadline' && typeof value === 'string')
      return new Date(value).toLocaleString();
    const text = String(value);
    return text.length > 200 ? text.slice(0, 200) + '…' : text;
  };
  return (
    <>
      {Object.entries(changes)
        .filter(
          ([key, value]) =>
            labels[key] &&
            typeof value === 'object' &&
            value !== null &&
            'from' in value &&
            'to' in value,
        )
        .map(([key, value]) => {
          const change = value as { from: unknown; to: unknown };
          return (
            <p className="ticket-description" key={key}>
              {labels[key]}: {format(change.from, key)} → {format(change.to, key)}
            </p>
          );
        })}
    </>
  );
}
function localDate(value: string | null) {
  if (!value) return '';
  const d = new Date(value);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function TicketDescriptionImage({ path }: { path: string }) {
  const [preview, setPreview] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const reader = new FileReader();
    reader.onload = () => {
      if (!controller.signal.aborted && typeof reader.result === 'string')
        setPreview(reader.result);
    };
    api<Blob>(path, { responseType: 'blob', signal: controller.signal })
      .then((blob) => {
        if (
          !controller.signal.aborted &&
          blob.size &&
          ['image/png', 'image/jpeg', 'image/webp'].includes(blob.type)
        )
          reader.readAsDataURL(blob);
      })
      .catch(() => {});
    return () => {
      controller.abort();
      if (reader.readyState === FileReader.LOADING) reader.abort();
    };
  }, [path]);
  const href = clientConfig.apiBase + path;
  return preview ? (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Открыть изображение к описанию"
    >
      <img src={preview} alt="Изображение к описанию тикета" className="ticket-description-image" />
    </a>
  ) : null;
}
export function TicketPage() {
  const { user } = useAuth();
  const { id, editorId } = useParams(),
    [params] = useSearchParams(),
    navigate = useNavigate();
  const scope = new URLSearchParams();
  for (const key of ['organizationId', 'platformReason'])
    if (params.get(key)) scope.set(key, params.get(key)!);
  const suffix = scope.toString() ? `?${scope}` : '',
    base = `/tickets/${id}`;
  const [ticket, setTicket] = useState<TicketView>(),
    [history, setHistory] = useState<TicketHistoryItem[]>([]),
    [historyPage, setHistoryPage] = useState(1),
    [employees, setEmployees] = useState<TicketEmployeeChoice[]>([]),
    [categories, setCategories] = useState<CategoryView[]>([]),
    [organizations, setOrganizations] = useState<OrganizationView[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [reason, setReason] = useState(''),
    [employeeId, setEmployeeId] = useState(''),
    [target, setTarget] = useState(''),
    [targetCategories, setTargetCategories] = useState<CategoryView[]>([]),
    [targetCategory, setTargetCategory] = useState('');
  async function load() {
    const t = (await api<{ ticket: TicketView }>(base + suffix)).ticket;
    setTicket(t);
    if (t.capabilities.history)
      setHistory(
        (
          await api<{ history: TicketHistoryItem[] }>(
            `${base}/history${suffix}${suffix ? '&' : '?'}page=${historyPage}&pageSize=20`,
          )
        ).history,
      );
    if (t.capabilities.assign || t.capabilities.transfer)
      setEmployees(
        (await api<{ employees: TicketEmployeeChoice[] }>(`${base}/employees${suffix}`)).employees,
      );
    if (t.capabilities.category && t.organizationId)
      setCategories(
        (await api<{ categories: CategoryView[] }>(`/categories/${t.organizationId}`)).categories,
      );
    if (t.capabilities.crossOrganizationTransfer)
      setOrganizations(
        (await api<{ organizations: OrganizationView[] }>('/organizations/')).organizations.filter(
          (o) => o.status === 'ACTIVE' && o.id !== t.organizationId,
        ),
      );
  }
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const t = (await api<{ ticket: TicketView }>(base + suffix)).ticket;
        if (!active) return;
        setTicket(t);
        if (t.capabilities.history) {
          const h = await api<{ history: TicketHistoryItem[] }>(
            `${base}/history${suffix}${suffix ? '&' : '?'}page=${historyPage}&pageSize=20`,
          );
          if (active) setHistory(h.history);
        }
        if (t.capabilities.assign || t.capabilities.transfer) {
          const e = await api<{ employees: TicketEmployeeChoice[] }>(`${base}/employees${suffix}`);
          if (active) setEmployees(e.employees);
        }
        if (t.capabilities.category && t.organizationId) {
          const c = await api<{ categories: CategoryView[] }>(`/categories/${t.organizationId}`);
          if (active) setCategories(c.categories);
        }
        if (t.capabilities.crossOrganizationTransfer) {
          const o = await api<{ organizations: OrganizationView[] }>('/organizations/');
          if (active)
            setOrganizations(
              o.organizations.filter((o) => o.status === 'ACTIVE' && o.id !== t.organizationId),
            );
        }
      } catch (e) {
        if (active) setError(errorMessage(e));
      }
    })();
    return () => {
      active = false;
    };
  }, [base, suffix, historyPage]);
  useEffect(() => {
    if (!target) return;
    let active = true;
    api<{ categories: CategoryView[] }>(`/categories/${target}`)
      .then((r) => {
        if (active) setTargetCategories(r.categories);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [target]);
  async function perform(run: () => Promise<{ ticket: TicketView }>) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const r = await run();
      if (r.ticket.id !== id) {
        navigate(`/tickets/${r.ticket.id}`);
        return;
      }
      setTicket(r.ticket);
      await load();
      setMessage('Изменения сохранены');
    } catch (e) {
      setError(errorMessage(e));
      await load().catch(() => {});
    } finally {
      setBusy(false);
    }
  }
  function patch(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!ticket) return;
    const f = new FormData(e.currentTarget),
      c = ticket.capabilities;
    const body = {
      version: ticket.version,
      ...(c.edit
        ? { title: String(f.get('title')), description: String(f.get('description')) }
        : {}),
      ...(c.deadline
        ? {
            desiredDeadline: f.get('deadline')
              ? new Date(String(f.get('deadline'))).toISOString()
              : null,
          }
        : {}),
      ...(c.priority ? { priority: String(f.get('priority')) } : {}),
      ...(c.category ? { categoryId: String(f.get('categoryId')) || null } : {}),
    };
    void perform(async () => {
      const result = await api<{ ticket: TicketView }>(base + suffix, { method: 'PATCH', body });
      if (editorId) navigate(base + suffix);
      return result;
    });
  }
  function action(name: TicketAction) {
    if (!ticket) return;
    const body = {
      version: ticket.version,
      ...(reason ? { reason } : {}),
      ...(['assign', 'transfer'].includes(name) ? { employeeId } : {}),
      ...(name === 'move'
        ? {
            targetOrganizationId: target,
            ...(targetCategory
              ? { categoryId: targetCategory === 'none' ? null : targetCategory }
              : {}),
          }
        : {}),
    };
    void perform(() =>
      api<{ ticket: TicketView }>(`${base}/actions/${name}${suffix}`, { method: 'POST', body }),
    );
  }
  const c = ticket?.capabilities;
  const canEditParameters = c && (c.edit || c.deadline || c.priority || c.category);
  return (
    <WorkspaceLayout variant="wide" title={ticket?.title || 'Тикет'}>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!ticket && !error && <p>Загрузка…</p>}
      {ticket && c && (
        <>
          <div className="ticket-overview">
            <section aria-label="Описание" className="workspace-panel ticket-description-panel">
              <h2>Описание</h2>
              <p className="ticket-description">{ticket.description}</p>
              <TicketDescriptionImage
                key={base + suffix}
                path={base + '/description-image' + suffix}
              />
            </section>
            <div className="ticket-properties">
              <div className="workspace-actions">
                <span className="workspace-tag">
                  {ticketStatusLabels[ticket.status as keyof typeof ticketStatusLabels] ||
                    ticket.status}
                </span>
                <span className="workspace-tag">{ticketPriorityLabels[ticket.priority]}</span>
              </div>
              <dl className="workspace-details">
                <div>
                  <dt>Организация</dt>
                  <dd>{ticket.organizationName || 'Общий тикет'}</dd>
                </div>
                <div>
                  <dt>Клиент</dt>
                  <dd>{ticket.client.name}</dd>
                  <dd className="hint">
                    {ticket.client.email
                      ? [ticket.client.email, ticket.client.phone, ticket.client.companyName]
                          .filter(Boolean)
                          .join(' · ')
                      : 'Контактные данные скрыты до принятия.'}
                  </dd>
                </div>
                <div>
                  <dt>Исполнитель</dt>
                  <dd>{ticket.assignee?.name || 'Не назначен'}</dd>
                </div>
                <div>
                  <dt>Категория</dt>
                  <dd>{ticket.category?.name || 'Без категории'}</dd>
                </div>
                {ticket.desiredDeadline && (
                  <div>
                    <dt>Желаемый срок</dt>
                    <dd className={ticket.overdue ? 'overdue' : undefined}>
                      {new Date(ticket.desiredDeadline).toLocaleString('ru-RU')}
                      {ticket.overdue ? ' · Просрочен' : ''}
                    </dd>
                  </div>
                )}
              </dl>
            </div>
          </div>
          {ticket.ticketType === 'COMMON' &&
            !ticket.organizationId &&
            ticket.status !== 'CLOSED' && (
              <p>Ожидание бессрочное. Таймеров отмены и продления нет.</p>
            )}
          {ticket.closedReason && (
            <p>
              {closeReasons[ticket.closedReason] || ticket.closedReason}. Подробности — в истории.
            </p>
          )}
          {canEditParameters && editorId === 'parameters' && (
            <EditorForm
              editorId="parameters"
              title="Параметры тикета"
              onSubmit={patch}
              key={ticket.version}
            >
              <fieldset disabled={busy}>
                <h2>Параметры тикета</h2>
                {c.edit && (
                  <>
                    <label>
                      Название
                      <input name="title" defaultValue={ticket.title} required maxLength={200} />
                    </label>
                    <label>
                      Описание
                      <textarea
                        name="description"
                        defaultValue={ticket.description}
                        required
                        maxLength={20000}
                        rows={5}
                      />
                    </label>
                  </>
                )}
                {c.deadline && (
                  <label>
                    Желаемый срок
                    <input
                      type="datetime-local"
                      name="deadline"
                      defaultValue={localDate(ticket.desiredDeadline)}
                    />
                  </label>
                )}
                {c.priority && (
                  <label>
                    Приоритет
                    <select name="priority" defaultValue={ticket.priority}>
                      {ticketPriorities.map((p) => (
                        <option key={p} value={p}>
                          {ticketPriorityLabels[p]}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {c.category && (
                  <label>
                    Категория
                    <select name="categoryId" defaultValue={ticket.category?.id || ''}>
                      <option value="">Без категории</option>
                      {ticket.category &&
                        !categories.some((cat) => cat.id === ticket.category!.id) && (
                          <option value={ticket.category.id}>
                            {ticket.category.name} (неактивна)
                          </option>
                        )}
                      {categories.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <button>Сохранить параметры</button>
              </fieldset>
            </EditorForm>
          )}
          <fieldset disabled={busy}>
            <h2>Действия</h2>
            {c.accept && <button onClick={() => action('accept')}>Принять в работу</button>}
            {(c.assign || c.transfer) && (
              <ActionForm title="Назначить или передать" onSubmit={(e) => e.preventDefault()}>
                <label>
                  Сотрудник
                  <select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
                    <option value="">Выберите сотрудника</option>
                    {employees.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </select>
                </label>
                {c.assign && (
                  <button disabled={!employeeId} onClick={() => action('assign')}>
                    Назначить исполнителя
                  </button>
                )}
                {c.transfer && (
                  <button disabled={!employeeId} onClick={() => action('transfer')}>
                    Передать сотруднику
                  </button>
                )}
              </ActionForm>
            )}
            {c.complete && <button onClick={() => action('complete')}>Работа выполнена</button>}
            {c.confirm && <button onClick={() => action('confirm')}>Подтвердить выполнение</button>}
            {(canEditParameters || c.decline || c.reject || c.close) && (
              <ActionMenu label="Другие действия с тикетом">
                {canEditParameters && (
                  <Link to={base + '/edit/parameters' + (params.size ? '?' + params : '')}>
                    Параметры тикета
                  </Link>
                )}
                {(c.decline || c.reject || c.close) && (
                  <ActionForm
                    title="Отказ или завершение с причиной"
                    onSubmit={(e) => e.preventDefault()}
                  >
                    {' '}
                    {(c.decline || c.reject || c.close) && (
                      <label>
                        Причина
                        <textarea
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                          maxLength={2000}
                        />
                      </label>
                    )}
                    {c.decline && (
                      <button disabled={!reason.trim()} onClick={() => action('decline')}>
                        Отказаться с причиной
                      </button>
                    )}
                    {c.reject && (
                      <button disabled={!reason.trim()} onClick={() => action('reject')}>
                        Проблема не решена
                      </button>
                    )}
                    {c.close && (
                      <button disabled={!reason.trim()} onClick={() => action('close')}>
                        {!ticket.organizationId
                          ? 'Отменить общий тикет'
                          : c.confirm
                            ? 'Закрыть с причиной'
                            : 'Завершить с причиной'}
                      </button>
                    )}
                  </ActionForm>
                )}
              </ActionMenu>
            )}{' '}
            {c.reopen && <button onClick={() => action('reopen')}>Открыть повторно</button>}
            {c.crossOrganizationTransfer && (
              <>
                <h2>Обратиться в другую организацию</h2>
                <p>
                  Будет создан новый тикет с названием и описанием. Старый закроется; его история не
                  переносится.
                </p>
                <label>
                  Новая организация
                  <select
                    className="ticket-transfer-select"
                    value={target}
                    onChange={(e) => {
                      setTarget(e.target.value);
                      setTargetCategory('');
                    }}
                  >
                    <option value="">Выберите организацию</option>
                    {organizations.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                </label>
                {target && (
                  <label>
                    Категория в новой организации
                    <select
                      className="ticket-transfer-select"
                      value={targetCategory}
                      onChange={(e) => setTargetCategory(e.target.value)}
                    >
                      <option value="">Совпадающая категория, если доступна</option>
                      <option value="none">Без категории</option>
                      {targetCategories.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <button disabled={!target} onClick={() => action('move')}>
                  Перенести в другую организацию
                </button>
              </>
            )}
          </fieldset>
          {c.history && (
            <details className="workspace-panel">
              <summary>
                История изменений <span aria-hidden="true">⌄</span>
              </summary>
              {history.map((h) => (
                <article key={h.id}>
                  <p>
                    {new Date(h.createdAt).toLocaleString()} · {h.actor?.name || 'Система'}
                  </p>
                  <p>
                    {events[h.event] || h.event}
                    {h.oldStatus !== h.newStatus
                      ? `: ${ticketStatusLabels[h.newStatus as keyof typeof ticketStatusLabels] || h.newStatus}`
                      : ''}
                  </p>
                  {h.reason && <p className="ticket-description">{h.reason}</p>}
                  <HistoryChanges changes={h.changes} />
                </article>
              ))}
              <nav>
                <button
                  disabled={busy || historyPage === 1}
                  onClick={() => setHistoryPage((p) => p - 1)}
                >
                  Ранее открытая страница
                </button>
                <span>Страница истории {historyPage}</span>
                <button
                  disabled={busy || history.length < 20}
                  onClick={() => setHistoryPage((p) => p + 1)}
                >
                  Более ранние события
                </button>
              </nav>
            </details>
          )}
        </>
      )}
      {ticket && id && user?.role !== 'CLIENT' && (
        <ClientRating key={'rating' + id + suffix} ticketId={id} suffix={suffix} />
      )}
      {ticket && id && <TicketChat key={id + suffix} ticketId={id} suffix={suffix} />}
      <Link
        to={
          params.get('organizationId')
            ? `/organizations/${params.get('organizationId')}/tickets`
            : params.get('platformReason')
              ? `/tickets?platformReason=${encodeURIComponent(params.get('platformReason')!)}`
              : '/tickets'
        }
      >
        К списку тикетов
      </Link>{' '}
      · <Link to="/profile">Профиль</Link>
    </WorkspaceLayout>
  );
}
