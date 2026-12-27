import { Link, useSearchParams } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { WorkspaceLayout, WorkspaceIcon } from '../components/WorkspaceLayout';
import { TicketChat } from '../components/TicketChat';
import { Dialog } from '../components/Ui';
import { useAuth } from '../features/auth/AuthProvider';
import { api, errorMessage } from '../api/client';
type Conversation = { id: string; name: string; preview: string; updatedAt: string };
export function SupportPage() {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const system = user?.role === 'PLATFORM_ADMIN' || user?.role === 'PLATFORM_SUPPORT';
  const platform = system && params.get('view') !== 'mine';
  const [id, setId] = useState<string | null>(null),
    [rows, setRows] = useState<Conversation[]>([]),
    [page, setPage] = useState(1),
    [hasNext, setHasNext] = useState(false),
    [selected, setSelected] = useState<Conversation>(),
    [reason, setReason] = useState(''),
    [dialog, setDialog] = useState<Conversation>(),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        if (platform) {
          const r = await api<{ items: Conversation[]; hasNext: boolean }>(
            '/support/?page=' + page,
          );
          if (alive) {
            setRows(r.items);
            setHasNext(r.hasNext);
          }
        } else {
          const r = await api<{ conversationId: string | null }>('/support/me');
          if (alive && r.conversationId) {
            if (!user?.readOnly) await api('/support/me', { method: 'POST', body: {} });
            if (alive) setId(r.conversationId);
          }
        }
      } catch (e) {
        if (alive) setError(errorMessage(e));
      } finally {
        if (alive) setLoading(false);
      }
    };
    void load();
    const timer = platform ? setInterval(() => void load(), 15000) : undefined;
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [platform, page, user?.readOnly]);
  async function start() {
    setBusy(true);
    try {
      const r = await api<{ conversationId: string }>('/support/me', { method: 'POST', body: {} });
      setId(r.conversationId);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <WorkspaceLayout
      title={selected ? 'Поддержка · ' + selected.name : 'Техническая поддержка'}
      variant="wide"
      actions={
        selected && (
          <button
            className="secondary"
            onClick={() => {
              setSelected(undefined);
              setReason('');
            }}
          >
            ← К перепискам
          </button>
        )
      }
    >
      {system && (
        <nav className="workspace-section-nav">
          <Link to="/support" onClick={() => setSelected(undefined)}>
            Входящие
          </Link>
          <Link to="/support?view=mine" onClick={() => setSelected(undefined)}>
            Моя переписка
          </Link>
        </nav>
      )}
      {error && <p role="alert">{error}</p>}
      {loading && <p role="status">Загрузка…</p>}
      {!platform &&
        !loading &&
        (id ? (
          <TicketChat key={id} ticketId={id} suffix="" general />
        ) : (
          <div>
            <WorkspaceIcon name="support" />
            <h2>Чем можем помочь?</h2>
            <p className="muted">
              Напишите о работе платформы. Для вопросов по тикету пригласите поддержку в его
              переписку.
            </p>
            <button disabled={busy || user?.readOnly} onClick={() => void start()}>
              Начать переписку
            </button>
            {user?.readOnly && <p>Аккаунт доступен только для чтения.</p>}
          </div>
        ))}
      {platform &&
        (selected ? (
          <TicketChat
            key={selected.id}
            ticketId={selected.id}
            suffix={'?platformReason=' + encodeURIComponent(reason)}
            general
          />
        ) : (
          <>
            <p className="muted">
              {user?.role === 'PLATFORM_SUPPORT'
                ? 'Отвечать может любой сотрудник поддержки.'
                : 'Просмотр переписок с указанием основания.'}
            </p>
            {!loading && !rows.length && <p>Переписок пока нет.</p>}
            {rows.map((row) => (
              <div className="entity-row" key={row.id}>
                <div className="entity-row-main">
                  <h3>{row.name}</h3>
                  <p>{row.preview || 'Сообщений пока нет'}</p>
                  <small>{new Date(row.updatedAt).toLocaleString('ru-RU')}</small>
                </div>
                <button className="secondary" onClick={() => setDialog(row)}>
                  Открыть переписку
                </button>
              </div>
            ))}
            <nav className="ui-actions" aria-label="Страницы переписок">
              <button
                className="secondary"
                disabled={page === 1}
                onClick={() => setPage((p) => p - 1)}
              >
                Назад
              </button>
              <span>{page}</span>
              <button
                className="secondary"
                disabled={!hasNext}
                onClick={() => setPage((p) => p + 1)}
              >
                Далее
              </button>
            </nav>
          </>
        ))}
      <Dialog open={!!dialog} title="Основание просмотра" onClose={() => setDialog(undefined)}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            setReason(String(f.get('reason')));
            setSelected(dialog);
            setDialog(undefined);
          }}
        >
          <label>
            Основание
            <input name="reason" required minLength={10} maxLength={1000} />
          </label>
          <button>Открыть переписку</button>
        </form>
      </Dialog>
    </WorkspaceLayout>
  );
}
