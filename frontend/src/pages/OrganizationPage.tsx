import './organization.css';
import { Dialog, useConfirm } from '../components/Ui';
import { ActionMenu } from '../components/Ui';
import { EditorForm } from '../components/Ui';
import { ActionForm } from '../components/Ui';
import { useState, useEffect } from 'react';
import type { FormEvent } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import type {
  OrganizationDetail,
  EmployeeView,
  CategoryView,
  ClientConnectionView,
} from '@insource/shared';
import { api, errorMessage } from '../api/client';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
const memberStates: Record<string, string> = {
  PREACCOUNT: 'Свободное место',
  PENDING: 'Ожидает одобрения',
  INVITED: 'Приглашён',
  DELETED: 'Удалён',
  ACTIVE: 'Активен',
  DEACTIVATED: 'Неактивен',
  CONNECTED: 'Подключён',
  DISCONNECTED: 'Отключён',
  REJECTED: 'Отклонён',
};
export function OrganizationPage() {
  const { id, editorId } = useParams();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [org, setOrg] = useState<OrganizationDetail>(),
    [employees, setEmployees] = useState<EmployeeView[]>([]),
    [categories, setCategories] = useState<CategoryView[]>([]),
    [clients, setClients] = useState<ClientConnectionView[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [secret, setSecret] = useState(''),
    [copyStatus, setCopyStatus] = useState(''),
    [categoryFilter, setCategoryFilter] = useState('all'),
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
      if (editorId) navigate('/organizations/' + id);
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
  const selectedCategory = categories.some((c) => c.id === categoryFilter)
    ? categoryFilter
    : categoryFilter === 'uncategorized'
      ? categoryFilter
      : 'all';
  const membersByCategory = new Map(
    categories.map((c) => [c.id, employees.filter((e) => e.categoryIds.includes(c.id))]),
  );
  const uncategorizedMembers = employees.filter((e) => e.categoryIds.length === 0);
  const groups = [
    ...categories.map((c) => ({ ...c, members: membersByCategory.get(c.id) ?? [] })),
    { id: 'uncategorized', name: 'Без категории', members: uncategorizedMembers },
  ].filter((group) =>
    selectedCategory === 'all' ? group.members.length > 0 : selectedCategory === group.id,
  );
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
            <nav
              className="workspace-section-nav organization-section-nav"
              aria-label="Разделы организации"
            >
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
              <EditorForm
                editorId="name"
                title="Название организации"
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
              </EditorForm>
              <EditorForm
                editorId="settings"
                title="Настройки организации"
                key={JSON.stringify(org.settings)}
                onSubmit={settings}
              >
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
              </EditorForm>
              <h2 id="code">Код организации</h2>
              <p>Новый код отображается один раз. Старый код перестаёт действовать.</p>
              <button
                disabled={readonly}
                onClick={async () => {
                  if (await confirm({ title: 'Заменить код организации?' }))
                    await (() =>
                      void perform(async () => {
                        setSecret(
                          (
                            await api<{ code: string }>(`/organizations/${id}/code`, {
                              method: 'POST',
                            })
                          ).code,
                        );
                      }))();
                }}
              >
                Создать новый код
              </button>
              <button
                disabled={readonly}
                onClick={async () => {
                  if (await confirm({ title: 'Отозвать код организации?' }))
                    await (() =>
                      void perform(async () => {
                        await api(`/organizations/${id}/code`, { method: 'DELETE' });
                        setSecret('');
                      }))();
                }}
              >
                Отозвать код
              </button>
              <section
                className="organization-members organization-employees"
                aria-labelledby="employees"
              >
                <h2 id="employees">Сотрудники</h2>
                <div className="organization-roster-tools">
                  <button
                    disabled={readonly}
                    onClick={() => void perform(() => api(`/employees/${id}`, { method: 'POST' }))}
                  >
                    Добавить свободное место
                  </button>
                  <label>
                    Категория сотрудников
                    <select
                      value={selectedCategory}
                      onChange={(e) => setCategoryFilter(e.target.value)}
                    >
                      <option value="all">Все категории</option>
                      <option value="uncategorized">Без категории</option>
                      {categories.map((category) => (
                        <option key={category.id} value={category.id}>
                          {category.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                {groups.length === 0 && <p>Пока нет сотрудников.</p>}
                {groups.map((group) => (
                  <section
                    key={group.id}
                    className="organization-roster-group"
                    aria-label={group.name}
                  >
                    <h3>{group.name}</h3>
                    {group.members.length === 0 && <p>В этой категории пока нет сотрудников.</p>}
                    {group.members.map((employee) => (
                      <article key={employee.id}>
                        <h4>
                          {[employee.user?.firstName, employee.user?.lastName]
                            .filter(Boolean)
                            .join(' ') || `Место ${employee.id}`}
                        </h4>
                        <p>
                          {employee.user?.email} ·{' '}
                          {memberStates[employee.status] || employee.status}
                        </p>
                        <ActionMenu
                          label={
                            'Действия с сотрудником ' + (employee.user?.firstName || employee.id)
                          }
                        >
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
                              onClick={async () => {
                                if (await confirm({ title: 'Изменить доступ сотрудника?' }))
                                  await (() =>
                                    void perform(() =>
                                      api(`/employees/${id}/${employee.id}`, {
                                        method: 'PATCH',
                                        body: { active: employee.status === 'DEACTIVATED' },
                                      }),
                                    ))();
                              }}
                            >
                              {employee.status === 'DEACTIVATED'
                                ? 'Активировать'
                                : 'Деактивировать'}
                            </button>
                          )}
                          <ActionForm
                            title="Категории сотрудника"
                            key={employee.categoryIds.join(',') + employee.recommendedIds.join(',')}
                            onSubmit={(e) => {
                              e.preventDefault();
                              const f = new FormData(e.currentTarget);
                              const categoryIds = f.getAll('categoryIds');
                              void perform(() =>
                                api(`/employees/${id}/${employee.id}/categories`, {
                                  method: 'PUT',
                                  body: {
                                    categoryIds,
                                    recommendedIds: f
                                      .getAll('recommendedIds')
                                      .filter((id) => categoryIds.includes(id)),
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
                          </ActionForm>
                        </ActionMenu>
                      </article>
                    ))}
                  </section>
                ))}
              </section>
              <h2 id="categories">Категории</h2>
              <ActionForm
                title="Создать категорию"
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
              </ActionForm>
              {categories.map((c) => (
                <div className="entity-row" key={c.id}>
                  <div className="entity-row-main">
                    <h3>{c.name}</h3>
                    <p className="hint">
                      {(membersByCategory.get(c.id) ?? [])
                        .map(
                          (employee) =>
                            [employee.user?.firstName, employee.user?.lastName]
                              .filter(Boolean)
                              .join(' ') || `Место ${employee.id}`,
                        )
                        .join(', ') || 'Нет сотрудников'}
                    </p>
                  </div>
                  <ActionMenu label={'Действия с категорией ' + c.name}>
                    <EditorForm
                      editorId={'category-' + c.id}
                      title="Изменить категорию"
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
                        onClick={async () => {
                          if (await confirm({ title: 'Отключить категорию?' }))
                            await (() =>
                              void perform(() =>
                                api(`/categories/${id}/${c.id}`, { method: 'DELETE' }),
                              ))();
                        }}
                      >
                        Отключить категорию
                      </button>
                    </EditorForm>
                  </ActionMenu>
                </div>
              ))}
              <section
                className="organization-members organization-clients"
                aria-labelledby="clients"
              >
                <h2 id="clients">Подключения клиентов</h2>
                {clients.length === 0 && <p>Пока нет подключённых клиентов.</p>}
                {clients.map((c) => (
                  <article key={c.id}>
                    <p>
                      {c.user.firstName} {c.user.lastName} · {c.user.companyName} ·{' '}
                      {memberStates[c.status] || c.status}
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
                          onClick={async () => {
                            if (await confirm({ title: 'Отклонить подключение клиента?' }))
                              await (() =>
                                void perform(() =>
                                  api(`/clients/${id}/${c.id}`, {
                                    method: 'PATCH',
                                    body: { approved: false },
                                  }),
                                ))();
                          }}
                        >
                          Отклонить
                        </button>
                      </>
                    )}
                  </article>
                ))}
              </section>
            </>
          )}
          {org.access === 'EMPLOYEE' && (
            <p>
              Вы подключены как сотрудник. Доступные и назначенные тикеты находятся в списке
              организации.
            </p>
          )}
          {org.access === 'CLIENT' && <p>Вы подключены как клиент этой организации.</p>}
        </>
      )}
      <Dialog
        open={!!secret}
        title={secret.startsWith('http') ? 'Ссылка для сотрудника' : 'Код организации'}
        onClose={() => {
          setSecret('');
          setCopyStatus('');
        }}
      >
        <p>
          {secret.startsWith('http')
            ? 'Передайте ссылку сотруднику. Он откроет её, укажет свою почту и получит письмо для активации аккаунта. Автоматически сотруднику эта ссылка не отправляется.'
            : 'Передайте код клиенту для подключения к организации.'}
        </p>
        <label>
          {' '}
          {secret.startsWith('http') ? 'Ссылка приглашения' : 'Код подключения'}
          <textarea readOnly value={secret} onFocus={(e) => e.currentTarget.select()} />
        </label>
        <button
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(secret);
              setCopyStatus('Скопировано');
            } catch {
              setCopyStatus('Выделите ссылку или код и скопируйте вручную.');
            }
          }}
        >
          Скопировать
        </button>
        {copyStatus && <p role="status">{copyStatus}</p>}
      </Dialog>
      <Link to={`/organizations/${id}/tickets`}>Тикеты организации</Link> ·{' '}
      <Link to="/profile">Мой профиль</Link>
      {org?.access === 'CLIENT' && (
        <>
          {' '}
          · <Link to="/organizations">Мои организации</Link>
        </>
      )}
    </WorkspaceLayout>
  );
}
