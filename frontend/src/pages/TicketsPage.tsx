import { useState, useEffect } from 'react';
import type { FormEvent } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom';
import type { TicketPage, OrganizationView, CategoryView } from '@insource/shared';
import {
  ticketPriorities,
  ticketPriorityLabels,
  ticketStatuses,
  ticketStatusLabels,
} from '@insource/shared';
import { useAuth } from '../features/auth/AuthProvider';
import { api, errorMessage } from '../api/client';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
export function TicketsPage() {
  const { organizationId } = useParams(),
    [params, setParams] = useSearchParams(),
    { user } = useAuth();
  const [loaded, setLoaded] = useState<{ query: string; data: TicketPage }>(),
    [organizations, setOrganizations] = useState<OrganizationView[]>([]),
    [organizationsLoading, setOrganizationsLoading] = useState(true),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true);
  const [categories, setCategories] = useState<CategoryView[]>([]);
  const selectedOrganization = organizationId || params.get('organizationId') || '';
  const query = new URLSearchParams(params);
  if (organizationId) query.set('organizationId', organizationId);
  const queryString = query.toString();
  const result = loaded?.query === queryString ? loaded.data : undefined;
  useEffect(() => {
    if (!['CLIENT', 'ORG_DIRECTOR', 'ORG_EMPLOYEE'].includes(user?.role || '')) return;
    let active = true;
    api<{ organizations: OrganizationView[] }>('/organizations/')
      .then((r) => {
        if (active) setOrganizations(r.organizations);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      })
      .finally(() => {
        if (active) setOrganizationsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user?.role]);
  useEffect(() => {
    if (!selectedOrganization) return;
    let active = true;
    api<{ categories: CategoryView[] }>(`/categories/${selectedOrganization}`)
      .then((r) => {
        if (active) setCategories(r.categories);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [selectedOrganization]);
  useEffect(() => {
    if ((user?.role === 'ORG_DIRECTOR' || user?.role === 'ORG_EMPLOYEE') && !organizationId) return;
    if (
      (user?.role === 'PLATFORM_ADMIN' || user?.role === 'PLATFORM_SUPPORT') &&
      !params.get('platformReason')
    )
      return;
    const controller = new AbortController();
    api<TicketPage>(`/tickets/?${queryString}`, { signal: controller.signal })
      .then((r) => {
        if (controller.signal.aborted) return;
        setLoaded({ query: queryString, data: r });
        setError('');
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorMessage(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [queryString, user?.role, organizationId, params]);
  function filter(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget),
      next = new URLSearchParams();
    for (const [key, value] of f) if (String(value)) next.set(key, String(value));
    if (next.toString() === params.toString()) return;
    setLoading(true);
    setParams(next);
  }
  const currentView =
    params.get('ticketType') === 'COMMON'
      ? 'common'
      : params.get('status') === 'NEW' && !params.get('ticketType')
        ? 'new'
        : !params.get('status') && !params.get('ticketType')
          ? 'all'
          : undefined;
  function selectView(view: 'all' | 'new' | 'common') {
    const next = new URLSearchParams(params);
    next.delete('page');
    next.delete('status');
    next.delete('ticketType');
    if (view === 'new') next.set('status', 'NEW');
    if (view === 'common') next.set('ticketType', 'COMMON');
    if (next.toString() === params.toString()) return;
    setLoading(true);
    setParams(next);
  }
  const staff = user?.role === 'ORG_EMPLOYEE' || user?.role === 'ORG_DIRECTOR',
    system = user?.role === 'PLATFORM_ADMIN' || user?.role === 'PLATFORM_SUPPORT';
  const link = (id: string) =>
    `/tickets/${id}${organizationId ? `?organizationId=${organizationId}` : params.get('platformReason') ? `?platformReason=${encodeURIComponent(params.get('platformReason')!)}` : ''}`;
  function page(value: number) {
    const next = new URLSearchParams(params);
    next.set('page', String(value));
    setLoading(true);
    setParams(next);
  }
  if (staff && !organizationId) {
    const own = organizations.find(
      (o) => o.access === (user?.role === 'ORG_DIRECTOR' ? 'DIRECTOR' : 'EMPLOYEE'),
    );
    if (own) {
      const filters = new URLSearchParams(params);
      filters.delete('organizationId');
      return <Navigate replace to={`/organizations/${own.id}/tickets?${filters}`} />;
    }
    return (
      <WorkspaceLayout title="Тикеты">
        {error ? (
          <p role="alert">{error}</p>
        ) : (
          <p role="status">
            {organizationsLoading
              ? 'Загрузка тикетов организации…'
              : 'Вы пока не подключены к организации.'}
          </p>
        )}
      </WorkspaceLayout>
    );
  }
  return (
    <WorkspaceLayout
      variant="wide"
      title="Тикеты"
      actions={
        user?.role === 'CLIENT' && (
          <Link className="workspace-button" to="/tickets/new">
            Создать тикет
          </Link>
        )
      }
    >
      {(!staff || organizationId) && (
        <>
          <nav className="ticket-views" aria-label="Подборки тикетов">
            {(['all', 'new', 'common'] as const).map((view) => (
              <button
                type="button"
                className="secondary"
                key={view}
                aria-pressed={view === currentView}
                disabled={system && !params.get('platformReason')}
                onClick={() => selectView(view)}
              >
                {{ all: 'Все', new: 'Новые', common: 'Общие' }[view]}
              </button>
            ))}
          </nav>
          <form className="ticket-query" onSubmit={filter} key={queryString}>
            <div className="ticket-search">
              <label>
                Поиск
                <input
                  type="search"
                  placeholder="По названию или описанию"
                  name="search"
                  defaultValue={params.get('search') || ''}
                  maxLength={200}
                />
              </label>
              <button type="submit">Найти</button>
            </div>
            <details className="ticket-filters">
              <summary>Фильтры</summary>
              <div className="ticket-filter-grid">
                {user?.role === 'CLIENT' && (
                  <label>
                    Организация
                    <select
                      name="organizationId"
                      defaultValue={params.get('organizationId') || ''}
                      onChange={(e) => {
                        const next = new URLSearchParams(params);
                        if (e.target.value) next.set('organizationId', e.target.value);
                        else next.delete('organizationId');
                        next.delete('categoryId');
                        next.delete('page');
                        setLoading(true);
                        setParams(next);
                      }}
                    >
                      <option value="">Все мои организации</option>
                      {organizations.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {system && (
                  <>
                    {(
                      [
                        ['organizationId', 'Организация (UUID)'],
                        ['clientId', 'Клиент (UUID)'],
                        ['assigneeId', 'Исполнитель (UUID)'],
                        ['createdFrom', 'Создан с'],
                        ['createdTo', 'Создан по'],
                      ] as const
                    ).map(([field, label]) => (
                      <label key={field}>
                        {label}
                        <input
                          name={field}
                          type={field.startsWith('created') ? 'date' : 'text'}
                          defaultValue={params.get(field) || ''}
                        />
                      </label>
                    ))}
                  </>
                )}
                {selectedOrganization && (
                  <label>
                    Категория
                    <select name="categoryId" defaultValue={params.get('categoryId') || ''}>
                      <option value="">Все категории</option>
                      {categories.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label>
                  Статус
                  <select name="status" defaultValue={params.get('status') || ''}>
                    <option value="">Все статусы</option>
                    {ticketStatuses.map((s) => (
                      <option key={s} value={s}>
                        {ticketStatusLabels[s]}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Приоритет
                  <select name="priority" defaultValue={params.get('priority') || ''}>
                    <option value="">Все приоритеты</option>
                    {ticketPriorities.map((p) => (
                      <option key={p} value={p}>
                        {ticketPriorityLabels[p]}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Сортировка
                  <select name="sort" defaultValue={params.get('sort') || 'created'}>
                    <option value="created">Дата создания</option>
                    <option value="deadline">Желаемый срок</option>
                    <option value="priority">Приоритет</option>
                  </select>
                </label>
                <label>
                  Порядок
                  <select name="direction" defaultValue={params.get('direction') || 'desc'}>
                    <option value="desc">По убыванию</option>
                    <option value="asc">По возрастанию</option>
                  </select>
                </label>
                <label>
                  <input
                    type="checkbox"
                    name="overdue"
                    value="true"
                    defaultChecked={params.get('overdue') === 'true'}
                  />{' '}
                  Только просроченные
                </label>
                {staff && (
                  <label>
                    <input
                      type="checkbox"
                      name="pool"
                      value="true"
                      defaultChecked={params.get('pool') === 'true'}
                    />{' '}
                    Только свободные
                  </label>
                )}
                {user?.role === 'ORG_EMPLOYEE' && (
                  <label>
                    <input
                      type="checkbox"
                      name="mine"
                      value="true"
                      defaultChecked={params.get('mine') === 'true'}
                    />{' '}
                    Назначенные мне
                  </label>
                )}
              </div>
              <button type="submit">Применить фильтры</button>
            </details>
            {system && (
              <label>
                Причина системного просмотра
                <input
                  name="platformReason"
                  required
                  minLength={10}
                  maxLength={1000}
                  defaultValue={params.get('platformReason') || ''}
                />
              </label>
            )}
          </form>
        </>
      )}
      {loading && (!staff || !!organizationId) && (!system || !!params.get('platformReason')) && (
        <p role="status">Загрузка…</p>
      )}
      {error && <p role="alert">{error}</p>}
      {result && !error && (
        <>
          <p>Найдено: {result.total}</p>
          {!!result.total && (
            <table className="ticket-table" role="table" aria-label="Список тикетов">
              <thead role="rowgroup">
                <tr role="row">
                  {[
                    'Название',
                    'Статус',
                    'Приоритет',
                    'Организация',
                    'Исполнитель',
                    'Желаемый срок',
                  ].map((label) => (
                    <th key={label} scope="col" role="columnheader">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody role="rowgroup">
                {result.tickets.map((t) => (
                  <tr key={t.id} role="row">
                    <td role="cell">
                      <Link to={link(t.id)}>{t.title}</Link>
                      <small>
                        {t.client.name}
                        {t.category ? ` · ${t.category.name}` : ''}
                      </small>
                    </td>
                    <td role="cell">
                      <span className="ticket-cell-label" aria-hidden="true">
                        Статус
                      </span>
                      <span className="workspace-tag">
                        {ticketStatusLabels[t.status as keyof typeof ticketStatusLabels] ||
                          t.status}
                      </span>
                    </td>
                    <td role="cell">
                      <span className="ticket-cell-label" aria-hidden="true">
                        Приоритет
                      </span>
                      {ticketPriorityLabels[t.priority]}
                    </td>
                    <td role="cell">
                      <span className="ticket-cell-label" aria-hidden="true">
                        Организация
                      </span>
                      {t.organizationName || 'Общий тикет'}
                    </td>
                    <td role="cell">
                      <span className="ticket-cell-label" aria-hidden="true">
                        Исполнитель
                      </span>
                      {t.assignee?.name || 'Не назначен'}
                    </td>
                    <td role="cell" className={t.overdue ? 'overdue' : undefined}>
                      <span className="ticket-cell-label" aria-hidden="true">
                        Желаемый срок
                      </span>
                      {t.desiredDeadline
                        ? new Date(t.desiredDeadline).toLocaleString('ru-RU')
                        : '—'}
                      {t.overdue && <small className="overdue">Просрочен</small>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {!result.total && <p>Тикетов по выбранным условиям нет.</p>}
          <nav>
            <button disabled={loading || result.page <= 1} onClick={() => page(result.page - 1)}>
              Назад
            </button>
            <span>Страница {result.page}</span>
            <button
              disabled={loading || result.page * result.pageSize >= result.total}
              onClick={() => page(result.page + 1)}
            >
              Далее
            </button>
          </nav>
        </>
      )}
    </WorkspaceLayout>
  );
}
