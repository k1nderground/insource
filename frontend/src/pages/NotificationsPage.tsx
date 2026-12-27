import { ActionMenu } from '../components/Ui';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { NotificationPage } from '@insource/shared';
import { api, errorMessage } from '../api/client';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
import { useNotifications } from '../features/notifications/NotificationsProvider';
export function NotificationsPage() {
  const { revision, refresh, connected } = useNotifications(),
    [page, setPage] = useState(1),
    [state, setState] = useState('all'),
    [direction, setDirection] = useState('desc'),
    [data, setData] = useState<NotificationPage>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void api<NotificationPage>(
      `/notifications/?page=${page}&pageSize=20&state=${state}&direction=${direction}`,
      { signal: controller.signal },
    )
      .then((r) => {
        setData(r);
        setError('');
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorMessage(e));
      });
    return () => controller.abort();
  }, [page, state, direction, revision]);
  async function action(action: 'read' | 'hide' | 'read-all', id?: string) {
    setBusy(true);
    setError('');
    try {
      await api('/notifications/' + (id ? `${id}/${action}` : action), {
        method: 'POST',
        body: {},
      });
      await refresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <WorkspaceLayout title="Уведомления">
      <p>
        {connected
          ? 'Обновления подключены'
          : 'Сверка с сервером; переподключение выполняется автоматически.'}
      </p>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Загрузка уведомлений…</p>}
      <div className="notification-filters">
        <label>
          Состояние
          <select
            value={state}
            onChange={(e) => {
              setState(e.target.value);
              setPage(1);
            }}
          >
            <option value="all">Все</option>
            <option value="unread">Непрочитанные</option>
            <option value="read">Прочитанные</option>
          </select>
        </label>
        <label>
          Порядок
          <select
            value={direction}
            onChange={(e) => {
              setDirection(e.target.value);
              setPage(1);
            }}
          >
            <option value="desc">Сначала новые</option>
            <option value="asc">Сначала старые</option>
          </select>
        </label>
      </div>
      {data && (
        <>
          <p>Непрочитанных: {data.unreadCount}</p>
          {data.readOnly && <p>Аккаунт доступен только для чтения.</p>}
          <button
            disabled={busy || data.readOnly || !data.unreadCount}
            onClick={() => void action('read-all')}
          >
            Отметить все прочитанными
          </button>
          {!data.notifications.length && <p>Уведомлений пока нет.</p>}
          <div aria-label="Список уведомлений">
            {data.notifications.map((n) => (
              <article
                className={n.isRead ? 'notification-read' : 'notification-unread'}
                key={n.id}
                data-notification-id={n.id}
              >
                <strong>{n.title}</strong>
                {!n.isRead && <span className="unread-mark"> · Не прочитано</span>}
                <time dateTime={n.createdAt}>{new Date(n.createdAt).toLocaleString()}</time>
                {n.details && <p>{n.details}</p>}
                {n.target && (
                  <Link
                    to={n.target}
                    onClick={() => {
                      if (!data.readOnly && !n.isRead) void action('read', n.id);
                    }}
                  >
                    Открыть связанный объект
                  </Link>
                )}
                <ActionMenu label="Действия с уведомлением">
                  <button
                    disabled={busy || data.readOnly || n.isRead}
                    onClick={() => void action('read', n.id)}
                  >
                    Прочитано
                  </button>
                  <button
                    disabled={busy || data.readOnly}
                    onClick={() => void action('hide', n.id)}
                  >
                    Удалить
                  </button>
                </ActionMenu>
              </article>
            ))}
          </div>
          <nav aria-label="Страницы уведомлений">
            <button disabled={page === 1 || busy} onClick={() => setPage((p) => p - 1)}>
              Назад
            </button>
            <span>Страница {page}</span>
            <button
              disabled={page * data.pageSize >= data.total || busy}
              onClick={() => setPage((p) => p + 1)}
            >
              Далее
            </button>
          </nav>
        </>
      )}
    </WorkspaceLayout>
  );
}
