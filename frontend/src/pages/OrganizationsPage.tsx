import { ActionForm } from '../components/Ui';
import { useState, useEffect } from 'react';
import type { FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import type { OrganizationView, OwnConnectionView } from '@insource/shared';
import { api, errorMessage } from '../api/client';
import { useAuth } from '../features/auth/AuthProvider';
import { WorkspaceIcon, WorkspaceLayout } from '../components/WorkspaceLayout';
const accessLabels = { DIRECTOR: 'Директор', EMPLOYEE: 'Сотрудник', CLIENT: 'Клиент' };
const statusLabels = {
  ACTIVE: 'Активна',
  PENDING_CONFIRMATION: 'Ожидает подтверждения',
  BLOCKED: 'Заблокирована',
  ARCHIVED: 'В архиве',
};
export function OrganizationsPage() {
  const { user } = useAuth();
  const [connections, setConnections] = useState<OwnConnectionView[]>([]);
  const [rows, setRows] = useState<OrganizationView[]>([]),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [message, setMessage] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    api<{ organizations: OrganizationView[] }>('/organizations/', { signal: controller.signal })
      .then((r) => setRows(r.organizations))
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorMessage(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (user?.role !== 'CLIENT') return;
    let active = true;
    api<{ connections: OwnConnectionView[] }>('/clients/connections')
      .then((r) => {
        if (active) setConnections(r.connections);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [user?.role]);
  async function connect(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api<{ status: string }>('/clients/connections', {
        method: 'POST',
        body: { code: String(new FormData(e.currentTarget).get('code')) },
      });
      setConnections(
        (await api<{ connections: OwnConnectionView[] }>('/clients/connections')).connections,
      );
      setMessage(
        r.status === 'CONNECTED' ? 'Организация подключена' : 'Запрос ожидает одобрения директора',
      );
      setRows((await api<{ organizations: OrganizationView[] }>('/organizations/')).organizations);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  if (user?.role === 'ORG_DIRECTOR' || user?.role === 'ORG_EMPLOYEE') {
    const own = rows.find(
      (o) => o.access === (user.role === 'ORG_DIRECTOR' ? 'DIRECTOR' : 'EMPLOYEE'),
    );
    if (own) return <Navigate replace to={`/organizations/${own.id}`} />;
    return (
      <WorkspaceLayout title="Организация">
        {error ? (
          <p role="alert">{error}</p>
        ) : (
          <p role="status">
            {loading ? 'Загрузка организации…' : 'Вы пока не подключены к организации.'}
          </p>
        )}
      </WorkspaceLayout>
    );
  }
  return (
    <WorkspaceLayout title="Мои организации">
      <p>Выберите организацию для дальнейшей работы.</p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <ul className="workspace-grid" aria-label="Доступные организации">
        {rows.map((o) => (
          <li className="workspace-tile" key={o.id}>
            <WorkspaceIcon name="organization" />
            <h2>
              <Link to={`/organizations/${o.id}`}>{o.name}</Link>
            </h2>
            <p>
              {accessLabels[o.access]} · {statusLabels[o.status]}
            </p>
            {o.readOnly && <p className="workspace-tag">Только чтение</p>}
          </li>
        ))}
      </ul>
      {connections
        .filter((c) => c.status !== 'CONNECTED')
        .map((c) => (
          <p key={c.organization.id}>
            {c.organization.name} ·{' '}
            {c.status === 'PENDING'
              ? 'Ожидает одобрения'
              : c.status === 'REJECTED'
                ? 'Запрос отклонён'
                : 'Отключена'}
          </p>
        ))}
      {loading && <p role="status">Загружаем организации…</p>}
      {!loading && !error && !rows.length && <p>Доступных организаций пока нет.</p>}
      {user?.role === 'CLIENT' && (
        <ActionForm title="Подключить организацию" onSubmit={connect}>
          <label>
            Подключить организацию по коду
            <input name="code" required maxLength={43} />
          </label>
          <button disabled={busy || user.readOnly}>Подключить</button>
        </ActionForm>
      )}
    </WorkspaceLayout>
  );
}
