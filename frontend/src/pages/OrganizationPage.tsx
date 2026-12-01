import { useState, useEffect } from 'react';
import type { FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import type {
  OrganizationDetail,
  EmployeeView,
  CategoryView,
  ClientConnectionView,
} from '@insource/shared';
import { api, errorMessage } from '../api/client';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
export function OrganizationPage() {
  const { id } = useParams();
  const [org, setOrg] = useState<OrganizationDetail>(),
    [employees, setEmployees] = useState<EmployeeView[]>([]),
    [categories, setCategories] = useState<CategoryView[]>([]),
    [clients, setClients] = useState<ClientConnectionView[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [secret, setSecret] = useState(''),
    [uncategorized, setUncategorized] = useState(false),
    [message, setMessage] = useState('');
  async function load() {
    const o = (await api<{ organization: OrganizationDetail }>(`/organizations/${id}`))
      .organization;
    setOrg(o);
    setCategories((await api<{ categories: CategoryView[] }>(`/categories/${id}`)).categories);
    if (o.access === 'DIRECTOR') {
      setEmployees((await api<{ employees: EmployeeView[] }>(`/employees/${id}`)).employees);
      setClients((await api<{ clients: ClientConnectionView[] }>(`/clients/${id}`)).clients);
    }
  }
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const o = (await api<{ organization: OrganizationDetail }>(`/organizations/${id}`))
          .organization;
        if (!active) return;
        setOrg(o);
        const c = await api<{ categories: CategoryView[] }>(`/categories/${id}`);
        if (active) setCategories(c.categories);
        if (o.access === 'DIRECTOR') {
          const [e, cl] = await Promise.all([
            api<{ employees: EmployeeView[] }>(`/employees/${id}`),
            api<{ clients: ClientConnectionView[] }>(`/clients/${id}`),
          ]);
          if (active) {
            setEmployees(e.employees);
            setClients(cl.clients);
          }
        }
      } catch (e) {
        if (active) setError(errorMessage(e));
      }
    })();
    return () => {
      active = false;
    };
  }, [id]);
  async function perform(run: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await run();
      await load();
      setMessage('Изменения сохранены');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  function settings(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    void perform(() =>
      api(`/organizations/${id}/settings`, {
        method: 'PUT',
        body: {
          clientConnectionMode: String(f.get('mode')),
          clientRegistrationEnabled: f.get('enabled') === 'on',
          timezone: String(f.get('timezone')),
          acceptsCommonTickets: f.get('common') === 'on',
        },
      }),
    );
  }
  const readonly = busy || org?.readOnly;
  return (
    <WorkspaceLayout
      variant="wide"
      title={org?.name || 'Организация'}
      actions={
        org?.access === 'DIRECTOR' && (
          <Link className="workspace-button" to={`/organizations/${id}/subscription`}>
            Тариф и подписка
          </Link>
        )
      }
    >
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!org && !error && <p>Загрузка…</p>}
      {org && (
        <>
          <dl className="workspace-details">
            <div>
              <dt>Состояние</dt>
              <dd>
                {{
                  ACTIVE: 'Активна',
                  BLOCKED: 'Заблокирована',
                  ARCHIVED: 'В архиве',
                  PENDING_CONFIRMATION: 'Ожидает подтверждения',
                }[org.status] || org.status}
              </dd>
            </div>
            <div>
              <dt>Доступ</dt>
              <dd>{org.readOnly ? 'Только чтение' : 'Рабочий'}</dd>
            </div>
            {org.settings?.timezone && (
              <div>
                <dt>Часовой пояс</dt>
                <dd>{org.settings.timezone}</dd>
              </div>
            )}
          </dl>
          <p>
            Директор в лимит сотрудников не входит.
            {org.access === 'DIRECTOR' &&
              ' Актуальные ограничения и свободные места — в разделе «Тариф и подписка».'}
          </p>
          {org.access === 'DIRECTOR' && (
            <nav className="workspace-section-nav" aria-label="Разделы организации">
              <a href="#settings">Настройки</a>
              <a href="#code">Код организации</a>
              <a href="#employees">Сотрудники</a>
              <a href="#categories">Категории</a>
              <a href="#clients">Клиенты</a>
            </nav>
          )}
          {org.access === 'DIRECTOR' && (
            <>
              <h2 id="settings">Профиль и настройки</h2>
              <form
                key={`name-${org.name}`}
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = String(new FormData(e.currentTarget).get('name'));
                  void perform(() =>
                    api(`/organizations/${id}`, { method: 'PATCH', body: { name } }),
                  );
                }}
              >
                <label>
                  Название
                  <input
                    name="name"
                    defaultValue={org.name}
                    required
                    maxLength={190}
                    disabled={readonly}
                  />
                </label>
                <button disabled={readonly}>Сохранить название</button>
              </form>
              <form key={JSON.stringify(org.settings)} onSubmit={settings}>
                <label>
                  Подключение клиентов
                  <select
                    name="mode"
                    defaultValue={org.settings.clientConnectionMode}
                    disabled={readonly}
                  >
                    <option value="APPROVAL">После одобрения директора</option>
                    <option value="AUTO">Автоматически по коду</option>
                  </select>
                </label>
                <label>
                  <input
                    type="checkbox"
                    name="enabled"
                    defaultChecked={org.settings.clientRegistrationEnabled}
                    disabled={readonly}
                  />{' '}
                  Разрешить регистрацию клиентов
                </label>
                <label>
                  <input
                    type="checkbox"
                    name="common"
                    defaultChecked={org.settings.acceptsCommonTickets}
                    disabled={readonly}
                  />{' '}
                  Принимать общие тикеты (ожидание бессрочное)
                </label>
                <label>
                  Часовой пояс
                  <input
                    name="timezone"
                    defaultValue={org.settings.timezone}
                    required
                    disabled={readonly}
                  />
                </label>
                <button disabled={readonly}>Сохранить настройки</button>
              </form>
              <h2 id="code">Код организации</h2>
              <p>Новый код отображается один раз. Старый код перестаёт действовать.</p>
              <button
                disabled={readonly}
                onClick={() =>
                  void perform(async () => {
                    setSecret(
                      (await api<{ code: string }>(`/organizations/${id}/code`, { method: 'POST' }))
                        .code,
                    );
                  })
                }
              >
                Создать новый код
              </button>
              <button
                disabled={readonly}
                onClick={() =>
                  void perform(async () => {
                    await api(`/organizations/${id}/code`, { method: 'DELETE' });
                    setSecret('');
                  })
                }
              >
                Отозвать код
              </button>
              <h2 id="employees">Сотрудники</h2>
              <button
                disabled={readonly}
                onClick={() => void perform(() => api(`/employees/${id}`, { method: 'POST' }))}
              >
                Добавить свободное место
              </button>
              <label>
                <input
                  type="checkbox"
                  checked={uncategorized}
                  onChange={(e) => setUncategorized(e.target.checked)}
                />{' '}
                Только без категории
              </label>
              {employees
                .filter((e) => !uncategorized || e.categoryIds.length === 0)
                .map((employee) => (
                  <article key={employee.id}>
                    <h3>{employee.user?.firstName || `Место ${employee.id}`}</h3>
                    <p>
                      {employee.user?.email} · {employee.status}
                    </p>
                    {employee.status === 'PREACCOUNT' ? (
                      <button
                        disabled={readonly}
                        onClick={() =>
                          void perform(async () => {
                            setSecret(
                              (
                                await api<{ url: string }>(
                                  `/employees/${id}/${employee.id}/invitation`,
                                  { method: 'POST' },
                                )
                              ).url,
                            );
                          })
                        }
                      >
                        Получить ссылку сотруднику
                      </button>
                    ) : (
                      <button
                        disabled={readonly}
                        onClick={() =>
                          void perform(() =>
                            api(`/employees/${id}/${employee.id}`, {
                              method: 'PATCH',
                              body: { active: employee.status === 'DEACTIVATED' },
                            }),
                          )
                        }
                      >
                        {employee.status === 'DEACTIVATED' ? 'Активировать' : 'Деактивировать'}
                      </button>
                    )}
                    <form
                      key={employee.categoryIds.join(',') + employee.recommendedIds.join(',')}
                      onSubmit={(e) => {
                        e.preventDefault();
                        const f = new FormData(e.currentTarget);
                        void perform(() =>
                          api(`/employees/${id}/${employee.id}/categories`, {
                            method: 'PUT',
                            body: {
                              categoryIds: f.getAll('categoryIds'),
                              recommendedIds: f.getAll('recommendedIds'),
                            },
                          }),
                        );
                      }}
                    >
                      {categories.map((c) => (
                        <div key={c.id}>
                          <label>
                            <input
                              type="checkbox"
                              name="categoryIds"
                              value={c.id}
                              defaultChecked={employee.categoryIds.includes(c.id)}
                              disabled={readonly}
                            />{' '}
                            {c.name}
                          </label>
                          <label>
                            <input
                              type="checkbox"
                              name="recommendedIds"
                              value={c.id}
                              defaultChecked={employee.recommendedIds.includes(c.id)}
                              disabled={readonly}
                            />{' '}
                            Рекомендуемый
                          </label>
                        </div>
                      ))}
                      <button disabled={readonly}>Сохранить категории сотрудника</button>
                    </form>
                  </article>
                ))}
              <h2 id="categories">Категории</h2>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = String(new FormData(e.currentTarget).get('name'));
                  void perform(() => api(`/categories/${id}`, { method: 'POST', body: { name } }));
                }}
              >
                <label>
                  Новая категория
                  <input name="name" required maxLength={120} disabled={readonly} />
                </label>
                <button disabled={readonly}>Добавить категорию</button>
              </form>
              {categories.map((c) => (
                <form
                  key={c.id + c.name}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const name = String(new FormData(e.currentTarget).get('name'));
                    void perform(() =>
                      api(`/categories/${id}/${c.id}`, { method: 'PATCH', body: { name } }),
                    );
                  }}
                >
                  <label>
                    Категория
                    <input
                      name="name"
                      defaultValue={c.name}
                      required
                      maxLength={120}
                      disabled={readonly}
                    />
                  </label>
                  <button disabled={readonly}>Переименовать</button>
                  <button
                    type="button"
                    disabled={readonly}
                    onClick={() =>
                      void perform(() => api(`/categories/${id}/${c.id}`, { method: 'DELETE' }))
                    }
                  >
                    Отключить категорию
                  </button>
                </form>
              ))}
              <h2 id="clients">Подключения клиентов</h2>
              {clients.map((c) => (
                <article key={c.id}>
                  <p>
                    {c.user.firstName} {c.user.lastName} · {c.user.companyName} · {c.status}
                  </p>
                  {c.status === 'PENDING' && (
                    <>
                      <button
                        disabled={readonly}
                        onClick={() =>
                          void perform(() =>
                            api(`/clients/${id}/${c.id}`, {
                              method: 'PATCH',
                              body: { approved: true },
                            }),
                          )
                        }
                      >
                        Одобрить
                      </button>
                      <button
                        disabled={readonly}
                        onClick={() =>
                          void perform(() =>
                            api(`/clients/${id}/${c.id}`, {
                              method: 'PATCH',
                              body: { approved: false },
                            }),
                          )
                        }
                      >
                        Отклонить
                      </button>
                    </>
                  )}
                </article>
              ))}
            </>
          )}
          {org.access === 'EMPLOYEE' && (
            <p>
              Вы подключены как сотрудник. Доступные и назначенные тикеты находятся в списке
              организации.
            </p>
          )}
          {org.access === 'CLIENT' && <p>Вы подключены как клиент этой организации.</p>}
          {secret && (
            <div role="status">
              <p>Скопируйте код или ссылку и передайте адресату безопасным способом:</p>
              <textarea readOnly value={secret} />
              <button onClick={() => setSecret('')}>Скрыть</button>
            </div>
          )}
        </>
      )}
      <Link to={`/organizations/${id}/tickets`}>Тикеты организации</Link> ·{' '}
      <Link to="/organizations">Все мои организации</Link> · <Link to="/profile">Мой профиль</Link>
    </WorkspaceLayout>
  );
}
