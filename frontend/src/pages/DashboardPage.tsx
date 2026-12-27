import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { OrganizationView, TicketPage, TicketStatistics, UserProfile } from '@insource/shared';
import { ticketStatusLabels } from '@insource/shared';
import { api, errorMessage } from '../api/client';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
import { CompletionChart } from '../components/CompletionChart';
type Overview = {
  organization?: OrganizationView;
  recent: TicketPage;
  counts: number[];
  confirmation?: TicketPage;
};
function TicketList({
  page,
  organizationId,
  empty,
}: {
  page: TicketPage;
  organizationId?: string;
  empty: string;
}) {
  return page.tickets.length ? (
    <ul className="dashboard-tickets">
      {page.tickets.map((t) => (
        <li key={t.id}>
          <Link
            to={'/tickets/' + t.id + (organizationId ? '?organizationId=' + organizationId : '')}
          >
            {t.title}
          </Link>
          <span>{ticketStatusLabels[t.status as keyof typeof ticketStatusLabels] || t.status}</span>
        </li>
      ))}
    </ul>
  ) : (
    <p className="muted">{empty}</p>
  );
}
export function DashboardPage({ user }: { user: UserProfile }) {
  const [data, setData] = useState<Overview>(),
    [error, setError] = useState('');
  const [tab, setTab] = useState('tickets'),
    [employeeId, setEmployeeId] = useState('');
  const [statistics, setStatistics] = useState<TicketStatistics>(),
    [statisticsError, setStatisticsError] = useState('');
  const staff = user.role === 'ORG_DIRECTOR' || user.role === 'ORG_EMPLOYEE',
    employee = user.role === 'ORG_EMPLOYEE';
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      let organization: OrganizationView | undefined;
      if (staff) {
        const result = await api<{ organizations: OrganizationView[] }>('/organizations/', {
          signal: controller.signal,
        });
        organization = result.organizations.find(
          (o) => o.access === (employee ? 'EMPLOYEE' : 'DIRECTOR'),
        );
        if (!organization) {
          if (!controller.signal.aborted)
            setData({ recent: { tickets: [], total: 0, page: 1, pageSize: 5 }, counts: [] });
          return;
        }
      }
      if (employee) {
        if (!controller.signal.aborted)
          setData({
            organization,
            recent: { tickets: [], total: 0, page: 1, pageSize: 5 },
            counts: [],
          });
        return;
      }
      const scope = organization ? 'organizationId=' + organization.id + '&' : '';
      if (!staff) {
        const pages = await Promise.all(
          ['NEW', 'IN_PROGRESS', 'AWAITING_CONFIRMATION'].map((status) =>
            api<TicketPage>('/tickets/?status=' + status + '&pageSize=5', {
              signal: controller.signal,
            }),
          ),
        );
        if (controller.signal.aborted) return;
        const tickets = [...pages[0]!.tickets, ...pages[1]!.tickets]
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, 5);
        setData({
          recent: { ...pages[0]!, tickets, total: pages[0]!.total + pages[1]!.total },
          counts: [],
          confirmation: pages[2],
        });
        return;
      }
      const [recent, ...counts] = await Promise.all([
        api<TicketPage>('/tickets/?' + scope + 'pageSize=5', { signal: controller.signal }),
        ...['status=NEW', 'status=IN_PROGRESS', 'status=AWAITING_CONFIRMATION'].map((q) =>
          api<TicketPage>('/tickets/?' + scope + q + '&pageSize=1', { signal: controller.signal }),
        ),
      ]);
      if (!controller.signal.aborted)
        setData({ organization, recent, counts: counts.map((c) => c.total) });
    })().catch((e) => {
      if (!controller.signal.aborted) setError(errorMessage(e));
    });
    return () => controller.abort();
  }, [staff, employee, user.id]);
  const organizationId = data?.organization?.id;
  const statisticsQuery = organizationId
    ? '/tickets/statistics?organizationId=' +
      organizationId +
      (employeeId ? '&employeeId=' + employeeId : '')
    : undefined;
  const [loadedQuery, setLoadedQuery] = useState('');
  useEffect(() => {
    if (!statisticsQuery || (!employee && tab !== 'employees')) return;
    const controller = new AbortController();
    void api<TicketStatistics>(statisticsQuery, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) {
          setStatistics(result);
          setLoadedQuery(statisticsQuery);
          setStatisticsError('');
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setStatisticsError(errorMessage(e));
      });
    return () => controller.abort();
  }, [statisticsQuery, employee, tab]);
  const stats = loadedQuery === statisticsQuery ? statistics : undefined;
  return (
    <WorkspaceLayout
      variant="wide"
      title="Главная"
      actions={
        !staff && (
          <Link className="workspace-button" to="/tickets/new">
            Создать тикет
          </Link>
        )
      }
    >
      <p className="dashboard-intro">
        {user.firstName ? `Здравствуйте, ${user.firstName}.` : 'Добро пожаловать в InSource.'}{' '}
        {data?.organization?.name}
      </p>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p role="status">Загрузка рабочей панели…</p>}
      {data &&
        (staff && !organizationId ? (
          <p>
            Вы пока не подключены к организации. <Link to="/profile">Мой профиль</Link>
          </p>
        ) : (
          <>
            {!employee && (!staff || tab === 'tickets') && (
              <section aria-label="Сводка тикетов" className="overview-cards">
                {(staff
                  ? [
                      ['Ожидают подтверждения', data.counts[2]],
                      ['Новые тикеты', data.counts[0]],
                      ['В работе', data.counts[1]],
                      ['Всего тикетов', data.recent.total],
                    ]
                  : [
                      ['Открытые тикеты', data.recent.total],
                      ['Требуют подтверждения', data.confirmation?.total || 0],
                    ]
                ).map(([label, count]) => (
                  <div className="overview-card" key={label}>
                    <span>{label}</span>
                    <strong>{count}</strong>
                  </div>
                ))}
              </section>
            )}
            {staff && (employee || tab === 'employees') && (
              <section className="dashboard-performance" aria-label="Динамика выполнения тикетов">
                <div className="dashboard-panel">
                  <div className="dashboard-panel-heading">
                    <h2>{employee ? 'Моя динамика' : 'Выполнение тикетов'}</h2>
                    {!employee && (
                      <label>
                        Показать
                        <select
                          aria-label="Статистика организации или сотрудника"
                          value={employeeId}
                          onChange={(e) => setEmployeeId(e.target.value)}
                        >
                          <option value="">Вся организация</option>
                          {statistics?.employees.map((e) => (
                            <option key={e.id} value={e.id}>
                              {e.name}
                              {e.active ? '' : ' (неактивен)'}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                  {statisticsError && <p role="alert">{statisticsError}</p>}
                  {!stats && !statisticsError && <p role="status">Загрузка статистики…</p>}
                  {stats && <CompletionChart data={stats} />}
                </div>
                <aside className="performance-summary">
                  {stats &&
                    (employee ? (
                      <>
                        <div className="overview-card">
                          <span>Выполнено за этот месяц</span>
                          <strong>{stats.completed}</strong>
                        </div>
                        <div className="overview-card">
                          <span>Сейчас в работе</span>
                          <strong>{stats.inProgress}</strong>
                        </div>
                        <div className="overview-card">
                          <span>Среднее по остальным сотрудникам за месяц</span>
                          <strong>
                            {stats.peersAverage === null
                              ? '—'
                              : stats.peersAverage.toLocaleString('ru-RU', {
                                  maximumFractionDigits: 2,
                                })}
                          </strong>
                          {stats.peersAverage === null && (
                            <small>Других активных сотрудников нет</small>
                          )}
                        </div>
                      </>
                    ) : (
                      <>
                        {[
                          ['Лучший результат', stats.leaders],
                          ['Наименьший результат', stats.laggards],
                        ].map(([label, rows]) => (
                          <div className="overview-card" key={label as string}>
                            <h3>{label as string}</h3>
                            {(rows as TicketStatistics['leaders']).length ? (
                              (rows as TicketStatistics['leaders']).map((e) => (
                                <div className="performance-person" key={e.id}>
                                  <span>{e.name}</span>
                                  <strong>{e.completed}</strong>
                                  <small>завершено за этот месяц</small>
                                </div>
                              ))
                            ) : (
                              <p className="muted">Пока нет данных для сравнения</p>
                            )}
                          </div>
                        ))}
                      </>
                    ))}
                </aside>
              </section>
            )}
            {staff && !employee && (
              <fieldset className="dashboard-switch">
                <legend className="sr-only">Раздел главной панели</legend>
                {[
                  ['tickets', 'Тикеты'],
                  ['employees', 'Сотрудники'],
                ].map(([value, label]) => (
                  <label key={value} className={tab === value ? 'selected' : ''}>
                    <input
                      type="radio"
                      name="dashboard-view"
                      value={value}
                      checked={tab === value}
                      onChange={() => setTab(value!)}
                    />
                    {label}
                  </label>
                ))}
              </fieldset>
            )}
            {!employee && (
              <div className="dashboard-ticket-panels">
                <section
                  className="dashboard-panel"
                  aria-label={staff ? 'Последние тикеты' : 'Открытые тикеты'}
                >
                  <h2>{staff ? 'Последние тикеты' : 'Открытые тикеты'}</h2>
                  <TicketList
                    page={data.recent}
                    organizationId={organizationId}
                    empty={staff ? 'Тикетов пока нет.' : 'Открытых тикетов пока нет.'}
                  />
                </section>
                {!staff && data.confirmation && (
                  <section className="dashboard-panel" aria-label="Требуют подтверждения">
                    <h2>Требуют подтверждения</h2>
                    <TicketList
                      page={data.confirmation}
                      empty="Нет тикетов, требующих подтверждения."
                    />
                  </section>
                )}
              </div>
            )}
          </>
        ))}
    </WorkspaceLayout>
  );
}
