import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ticketPriorities, ticketPriorityLabels } from '@insource/shared';
import type { CategoryView, OrganizationView, TicketView } from '@insource/shared';
import { useAuth } from '../features/auth/AuthProvider';
import { api, errorMessage } from '../api/client';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
export function TicketCreatePage() {
  const { user } = useAuth(),
    navigate = useNavigate();
  const [organizations, setOrganizations] = useState<OrganizationView[]>([]),
    [organizationId, setOrganizationId] = useState(''),
    [common, setCommon] = useState(false),
    [categories, setCategories] = useState<CategoryView[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api<{ organizations: OrganizationView[] }>('/organizations/')
      .then((r) => {
        if (active)
          setOrganizations(r.organizations.filter((o) => o.status === 'ACTIVE' && !o.readOnly));
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!organizationId || common) return;
    let active = true;
    api<{ categories: CategoryView[] }>(`/categories/${organizationId}`)
      .then((r) => {
        if (active) setCategories(r.categories);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [organizationId, common]);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    try {
      const result = await api<{ ticket: TicketView }>('/tickets/', {
        method: 'POST',
        body: {
          title: String(f.get('title')),
          description: String(f.get('description')),
          ticketType: common ? 'COMMON' : 'ORGANIZATION',
          ...(common ? {} : { organizationId, categoryId: String(f.get('categoryId')) || null }),
          priority: String(f.get('priority')),
          desiredDeadline: f.get('deadline')
            ? new Date(String(f.get('deadline'))).toISOString()
            : null,
        },
      });
      navigate(`/tickets/${result.ticket.id}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <WorkspaceLayout variant="form" title="Создать тикет">
      {user?.role !== 'CLIENT' ? (
        <p>Создание доступно клиентам.</p>
      ) : (
        <form onSubmit={submit}>
          <fieldset disabled={busy || user.readOnly}>
            <label>
              Название
              <input name="title" required maxLength={200} />
            </label>
            <label>
              Описание
              <textarea name="description" required maxLength={20000} rows={6} />
            </label>
            <label>
              <input
                type="checkbox"
                checked={common}
                onChange={(e) => setCommon(e.target.checked)}
              />{' '}
              Любая доступная организация
            </label>
            {common ? (
              <p>
                Общий тикет ждёт бессрочно. Его примет одна из подключённых организаций, разрешивших
                общие тикеты; до принятия контактные данные скрыты. Вы можете отменить ожидание.
              </p>
            ) : (
              <>
                <label>
                  Организация
                  <select
                    value={organizationId}
                    onChange={(e) => setOrganizationId(e.target.value)}
                    required
                  >
                    <option value="">Выберите организацию</option>
                    {organizations.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Категория
                  <select name="categoryId" key={organizationId}>
                    <option value="">Без категории</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            <label>
              Приоритет
              <select name="priority" defaultValue="NORMAL">
                {ticketPriorities.map((p) => (
                  <option key={p} value={p}>
                    {ticketPriorityLabels[p]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Желаемый срок
              <input type="datetime-local" name="deadline" />
            </label>
            <p>Срок информационный: просрочка не вызывает штрафов или автоматического закрытия.</p>
            {error && <p role="alert">{error}</p>}
            <button disabled={!organizations.length}>{busy ? 'Создаём…' : 'Создать тикет'}</button>
            {!organizations.length && <p>Нужна активная подключённая организация.</p>}
          </fieldset>
        </form>
      )}
      <Link to="/tickets">К списку тикетов</Link>
    </WorkspaceLayout>
  );
}
