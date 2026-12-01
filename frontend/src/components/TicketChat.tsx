import { useEffect, useRef, useState, useCallback } from 'react';
import type { FormEvent } from 'react';
import { io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import type {
  ClientEvents,
  ServerEvents,
  ChatPage,
  ChatMessage,
  AttachmentView,
} from '@insource/shared';
import { CHAT_LIMITS } from '@insource/shared';
import { api, errorMessage, ApiError } from '../api/client';
import { clientConfig } from '../config';
import { useAuth } from '../features/auth/AuthProvider';
function Text({ value }: { value: string }) {
  return (
    <>
      {value.split(/(https?:\/\/[^\s<>]+)/g).map((part, i) =>
        /^https?:\/\//.test(part) ? (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer">
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </>
  );
}
export function TicketChat({ ticketId, suffix }: { ticketId: string; suffix: string }) {
  const { user } = useAuth(),
    [messages, setMessages] = useState<ChatMessage[]>([]),
    [page, setPage] = useState<ChatPage>(),
    [body, setBody] = useState(''),
    [files, setFiles] = useState<File[]>([]),
    [error, setError] = useState(''),
    [syncError, setSyncError] = useState(''),
    [busy, setBusy] = useState(false),
    [loadingOlder, setLoadingOlder] = useState(false),
    [connection, setConnection] = useState('Подключение…');
  const messagesRef = useRef<ChatMessage[]>([]),
    bottom = useRef<HTMLDivElement>(null),
    input = useRef<HTMLInputElement>(null),
    generation = useRef(0),
    pendingKey = useRef<string | undefined>(undefined),
    syncing = useRef(false);
  const root = `/chat/${ticketId}`,
    q = (values: Record<string, string> = {}) => {
      const params = new URLSearchParams(suffix.replace(/^\?/, ''));
      for (const [k, v] of Object.entries(values)) params.set(k, v);
      return '?' + params;
    };
  const merge = useCallback((incoming: ChatMessage[]) => {
    setMessages((old) => {
      const byId = new Map(old.map((m) => [m.id, m]));
      for (const m of incoming) byId.set(m.id, m);
      const next = [...byId.values()].sort((a, b) =>
        BigInt(a.cursor) < BigInt(b.cursor) ? -1 : BigInt(a.cursor) > BigInt(b.cursor) ? 1 : 0,
      );
      messagesRef.current = next;
      return next;
    });
  }, []);
  const query = useCallback(
    (values: Record<string, string> = {}) => {
      const params = new URLSearchParams(suffix.replace(/^\?/, ''));
      for (const [k, v] of Object.entries(values)) params.set(k, v);
      return '?' + params;
    },
    [suffix],
  );
  const sync = useCallback(async () => {
    if (syncing.current) return;
    syncing.current = true;
    const epoch = generation.current;
    try {
      if (!messagesRef.current.length) {
        const latest = await api<ChatPage>(root + '/messages' + query());
        if (epoch !== generation.current) return;
        setSyncError('');
        merge(latest.messages);
        setPage(latest);
        return;
      }
      let cursor = messagesRef.current.at(-1)!.cursor,
        more = true;
      while (more) {
        const next = await api<ChatPage>(
          root + '/messages' + query({ after: cursor, limit: '100' }),
        );
        if (epoch !== generation.current) return;
        setSyncError('');
        merge(next.messages);
        setPage((old) => ({ ...next, hasMore: old?.hasMore || false }));
        more = next.hasMore && next.messages.length > 0;
        if (next.messages.length) cursor = next.messages.at(-1)!.cursor;
      }
    } catch (e) {
      if (epoch === generation.current) {
        setSyncError(errorMessage(e));
        if (e instanceof ApiError && [401, 403, 404].includes(e.status)) {
          setPage(undefined);
          setMessages([]);
          messagesRef.current = [];
        }
      }
    } finally {
      syncing.current = false;
    }
  }, [root, query, merge]);
  useEffect(() => {
    const epoch = ++generation.current;
    queueMicrotask(() => void sync());
    const url = new URL(clientConfig.apiBase, window.location.origin);
    let alive = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      if (alive && !refreshTimer)
        refreshTimer = setTimeout(() => {
          refreshTimer = undefined;
          if (alive) void sync();
        }, 200);
    };
    const reconnect = () => {
      if (alive && !retry)
        retry = setTimeout(() => {
          retry = undefined;
          if (alive) socket.connect();
        }, 2000);
    };
    const socket: Socket<ServerEvents, ClientEvents> = io(url.origin, {
      path: clientConfig.wsPath,
      transports: ['websocket'],
      autoConnect: false,
      auth: (cb) => {
        void api<{ ticket: string }>('/auth/realtime-ticket', { method: 'POST', body: {} })
          .then((r) => cb({ token: r.ticket }))
          .catch(() => cb({}));
      },
    });
    socket.on('connect', () => {
      const scope = Object.fromEntries(new URLSearchParams(suffix.replace(/^\?/, '')));
      socket.emit('chat:subscribe', { ticketId, ...scope }, (r) => {
        setConnection(r.ok ? 'Обновления подключены' : 'Подписка недоступна');
        refresh();
      });
    });
    socket.on('chat:changed', refresh);
    socket.on('chat:revoked', () => {
      setPage(undefined);
      setMessages([]);
      messagesRef.current = [];
      setSyncError('Доступ к переписке изменён.');
    });
    socket.on('disconnect', () => {
      setConnection('Переподключение; история сохранена');
      reconnect();
    });
    socket.on('connect_error', () => {
      setConnection('Переподключение; проверяем историю через API');
      reconnect();
    });
    socket.connect();
    const timer = setInterval(() => void sync(), 5000);
    return () => {
      alive = false;
      if (retry) clearTimeout(retry);
      if (refreshTimer) clearTimeout(refreshTimer);
      generation.current = epoch + 1;
      clearInterval(timer);
      socket.emit('chat:unsubscribe');
      socket.disconnect();
    };
  }, [ticketId, suffix, sync]);
  const lastMessageId = messages.at(-1)?.id;
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [lastMessageId]);
  async function older() {
    if (!messages.length) return;
    setLoadingOlder(true);
    try {
      const r = await api<ChatPage>(root + '/messages' + q({ before: messages[0]!.cursor }));
      merge(r.messages);
      setPage((old) => (old ? { ...old, hasMore: r.hasMore } : r));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoadingOlder(false);
    }
  }
  async function send(e: FormEvent) {
    e.preventDefault();
    if (busy || (!body.trim() && !files.length) || !page?.canWrite) return;
    setBusy(true);
    setError('');
    pendingKey.current ??= crypto.randomUUID();
    try {
      const form = new FormData();
      form.set('clientMessageId', pendingKey.current);
      form.set('body', body);
      files.forEach((file) => form.append('files', file));
      const r = await api<{ message: ChatMessage }>(root + '/messages' + q(), {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(60000),
      });
      merge([r.message]);
      setBody('');
      setFiles([]);
      if (input.current) input.current.value = '';
      pendingKey.current = undefined;
      void sync();
    } catch (e) {
      setError(errorMessage(e) + ' Повторная отправка сохранит идентификатор сообщения.');
    } finally {
      setBusy(false);
    }
  }
  function select(selected: FileList | null) {
    const next = Array.from(selected || []);
    if (
      next.length > CHAT_LIMITS.files ||
      next.reduce((n, f) => n + f.size, 0) > CHAT_LIMITS.messageBytes ||
      next.some((f) => f.size > CHAT_LIMITS.fileBytes)
    ) {
      setError('До 5 файлов, до 10 MiB каждый и до 25 MiB суммарно.');
      if (input.current) input.current.value = '';
      return;
    }
    setFiles(next);
    pendingKey.current = undefined;
    setError('');
  }
  async function download(file: AttachmentView) {
    try {
      const blob = await api<Blob>(root + `/attachments/${file.id}/download` + q(), {
        responseType: 'blob',
      });
      const url = URL.createObjectURL(blob),
        link = document.createElement('a');
      link.href = url;
      link.download = file.filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  async function support(join: boolean) {
    setBusy(true);
    try {
      await api(root + `/support/${join ? 'join' : 'request'}` + q(), { method: 'POST', body: {} });
      await sync();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="ticket-chat" aria-label="Переписка тикета">
      <h2>Переписка</h2>
      <p className="muted" role="status">
        {connection}
      </p>
      {(error || syncError) && <p role="alert">{error || syncError}</p>}
      {!page && !error && !syncError && <p>Загрузка переписки…</p>}
      {page && (
        <>
          <button disabled={!page.hasMore || loadingOlder} onClick={() => void older()}>
            {loadingOlder ? 'Загрузка…' : 'Предыдущие сообщения'}
          </button>
          <div className="chat-history" role="log" aria-live="polite">
            {!messages.length && <p>Сообщений пока нет.</p>}
            {messages.map((m) => (
              <article
                className={`chat-message ${m.author.id === user?.id ? 'chat-own' : ''} ${m.type === 'SYSTEM' ? 'chat-system' : ''}`}
                key={m.id}
              >
                <header>
                  <strong>{m.author.name}</strong>
                  {m.author.role === 'PLATFORM_SUPPORT' && <span> · Техническая поддержка</span>}
                  <time dateTime={m.createdAt}>{new Date(m.createdAt).toLocaleString()}</time>
                </header>
                <p className="ticket-description">
                  <Text value={m.body} />
                </p>
                {m.attachments.map((f) => (
                  <button key={f.id} onClick={() => void download(f)}>
                    Скачать {f.filename} ({(f.size / 1024).toFixed(1)} KiB)
                  </button>
                ))}
              </article>
            ))}
            <div ref={bottom} />
          </div>
          {page.support && (
            <p>
              {page.support.state === 'ACTIVE'
                ? 'Техническая поддержка участвует до закрытия тикета.'
                : 'Участие технической поддержки запрошено.'}
            </p>
          )}
          {page.support?.canJoin && (
            <button disabled={busy} onClick={() => void support(true)}>
              Присоединиться как поддержка
            </button>
          )}
          {page.canRequestSupport && !page.support && (
            <button disabled={busy} onClick={() => void support(false)}>
              Пригласить техническую поддержку
            </button>
          )}
          {page.canWrite ? (
            <form onSubmit={(e) => void send(e)}>
              <label>
                Сообщение
                <textarea
                  value={body}
                  maxLength={16000}
                  disabled={busy}
                  onChange={(e) => {
                    setBody(e.target.value);
                    pendingKey.current = undefined;
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
              </label>
              <p className="muted">Enter — отправить, Shift+Enter — новая строка.</p>
              <label>
                Вложения
                <input
                  ref={input}
                  type="file"
                  multiple
                  accept=".png,.jpg,.jpeg,.pdf,.txt"
                  disabled={busy}
                  onChange={(e) => select(e.target.files)}
                />
              </label>
              <p className="muted">
                PNG, JPEG, PDF, UTF-8 TXT. До 10 MiB на файл, 5 файлов и 25 MiB на сообщение.
              </p>
              {files.map((file, i) => (
                <p key={i}>
                  {file.name}{' '}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setFiles((old) => old.filter((_, index) => index !== i));
                      if (input.current) input.current.value = '';
                      pendingKey.current = undefined;
                    }}
                  >
                    Убрать
                  </button>
                </p>
              ))}
              <button disabled={busy || (!body.trim() && !files.length)}>
                {busy ? 'Сохранение сообщения и файлов…' : 'Отправить'}
              </button>
              {busy && <progress aria-label="Отправка сообщения" />}
            </form>
          ) : (
            <p>Переписка доступна только для чтения.</p>
          )}
        </>
      )}
    </section>
  );
}
