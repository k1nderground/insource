import { WorkspaceIcon } from './Icons';
import { ActionMenu } from './Ui';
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
function chatMessageId() {
  // randomUUID is unavailable on plain HTTP LAN demo hosts.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 15) | 64;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}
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
export function TicketChat({
  ticketId,
  suffix,
  general = false,
}: {
  ticketId: string;
  suffix: string;
  general?: boolean;
}) {
  const { user } = useAuth(),
    [messages, setMessages] = useState<ChatMessage[]>([]),
    [page, setPage] = useState<ChatPage>(),
    [body, setBody] = useState(''),
    [files, setFiles] = useState<File[]>([]),
    [error, setError] = useState(''),
    [syncError, setSyncError] = useState(''),
    [busy, setBusy] = useState(false),
    [loadingOlder, setLoadingOlder] = useState(false),
    [connection, setConnection] = useState('Подключение…'),
    [newMessages, setNewMessages] = useState(false);
  const messagesRef = useRef<ChatMessage[]>([]),
    bottom = useRef<HTMLDivElement>(null),
    history = useRef<HTMLDivElement>(null),
    nearBottom = useRef(true),
    preserve = useRef<{ height: number; top: number } | null>(null),
    textarea = useRef<HTMLTextAreaElement>(null),
    input = useRef<HTMLInputElement>(null),
    generation = useRef(0),
    pendingKey = useRef<string | undefined>(undefined),
    syncing = useRef(false);
  const root = `/${general ? 'support' : 'chat'}/${ticketId}`,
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
    messagesRef.current = [];
    nearBottom.current = true;
    queueMicrotask(() => {
      setMessages([]);
      setPage(undefined);
      setBody('');
      setFiles([]);
      pendingKey.current = undefined;
      void sync();
    });
    if (general) {
      const timer = setInterval(() => void sync(), 5000);
      return () => {
        generation.current = epoch + 1;
        clearInterval(timer);
      };
    }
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
      setConnection('Восстанавливаем соединение. История сохранена.');
      reconnect();
    });
    socket.on('connect_error', () => {
      setConnection('Связь прервана. Восстанавливаем переписку…');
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
  }, [ticketId, suffix, sync, general]);
  const lastMessageId = messages.at(-1)?.id;
  useEffect(() => {
    const node = history.current;
    if (!node) return;
    if (preserve.current) {
      node.scrollTop = preserve.current.top + node.scrollHeight - preserve.current.height;
      preserve.current = null;
      return;
    }
    if (nearBottom.current) {
      node.scrollTop = node.scrollHeight;
    } else {
      queueMicrotask(() => setNewMessages(true));
    }
  }, [lastMessageId, messages.length]);
  async function older() {
    if (!messages.length) return;
    setLoadingOlder(true);
    if (history.current)
      preserve.current = { height: history.current.scrollHeight, top: history.current.scrollTop };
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
    try {
      pendingKey.current ??= chatMessageId();
      const form = new FormData();
      form.set('clientMessageId', pendingKey.current);
      form.set('body', body);
      files.forEach((file) => form.append('files', file));
      const r = await api<{ message: ChatMessage }>(root + '/messages' + q(), {
        method: 'POST',
        body: general ? { clientMessageId: pendingKey.current, body } : form,
        signal: AbortSignal.timeout(60000),
      });
      nearBottom.current = true;
      merge([r.message]);
      if (textarea.current) textarea.current.style.height = '40px';
      setBody('');
      setFiles([]);
      if (input.current) input.current.value = '';
      pendingKey.current = undefined;
      void sync();
    } catch (e) {
      setError(errorMessage(e) + ' Можно повторить отправку.');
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
  const size = (bytes: number) =>
    bytes < 1024
      ? `${bytes} Б`
      : bytes < 1024 * 1024
        ? `${(bytes / 1024).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} КБ`
        : `${(bytes / 1024 / 1024).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} МБ`;
  const date = (value: string) =>
    new Date(value).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  return (
    <section
      className="ticket-chat"
      aria-label={general ? 'Переписка с поддержкой' : 'Переписка тикета'}
    >
      <header className="chat-heading">
        <div>
          <h2>{general ? 'Техническая поддержка' : 'Переписка'}</h2>
          <p>
            {general
              ? suffix
                ? 'История обращений'
                : 'Сообщения текущего входа'
              : page?.support?.state === 'ACTIVE'
                ? 'Техническая поддержка участвует'
                : page?.support
                  ? 'Поддержка приглашена'
                  : 'Клиент и организация'}
          </p>
        </div>
        {page && (page.support?.canJoin || (page.canRequestSupport && !page.support)) && (
          <ActionMenu label="Действия с перепиской">
            {page.support?.canJoin ? (
              <button disabled={busy} onClick={() => void support(true)}>
                Присоединиться как поддержка
              </button>
            ) : (
              <button disabled={busy} onClick={() => void support(false)}>
                Пригласить техническую поддержку
              </button>
            )}
          </ActionMenu>
        )}
      </header>
      {!general && connection !== 'Обновления подключены' && (
        <div className="chat-connection" role="status">
          {connection}
        </div>
      )}
      {(error || syncError) && <p role="alert">{error || syncError}</p>}
      {!page && !error && !syncError && <p role="status">Загрузка переписки…</p>}
      {page && (
        <>
          <div
            className="chat-history"
            ref={history}
            role="log"
            aria-live="polite"
            onScroll={(e) => {
              const el = e.currentTarget;
              nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
              if (nearBottom.current) setNewMessages(false);
            }}
          >
            {page.hasMore && (
              <button className="chat-older" disabled={loadingOlder} onClick={() => void older()}>
                {loadingOlder ? 'Загрузка…' : 'Предыдущие сообщения'}
              </button>
            )}
            {!messages.length && (
              <p className="muted">
                {general ? 'Опишите, с чем нужна помощь.' : 'Начните переписку по тикету.'}
              </p>
            )}
            {messages.map((m, i) => {
              const previous = messages[i - 1],
                newDate = !previous || date(previous.createdAt) !== date(m.createdAt),
                grouped =
                  !newDate &&
                  previous?.author.id === m.author.id &&
                  m.type !== 'SYSTEM' &&
                  new Date(m.createdAt).getTime() - new Date(previous!.createdAt).getTime() <
                    5 * 60000;
              return (
                <div key={m.id}>
                  {newDate && <div className="chat-date">{date(m.createdAt)}</div>}
                  <article
                    className={`chat-message ${m.author.id === user?.id ? 'chat-own' : ''} ${m.type === 'SYSTEM' ? 'chat-system' : ''} ${grouped ? 'chat-grouped' : ''}`}
                  >
                    <header>
                      <strong>
                        {m.author.name}
                        {m.author.role === 'PLATFORM_SUPPORT' ? ' · Техническая поддержка' : ''}
                      </strong>
                      <time
                        dateTime={m.createdAt}
                        title={new Date(m.createdAt).toLocaleString('ru-RU')}
                      >
                        {new Date(m.createdAt).toLocaleTimeString('ru-RU', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </time>
                    </header>
                    {m.body && (
                      <p className="ticket-description">
                        <Text value={m.body} />
                      </p>
                    )}
                    {m.attachments.map((f) => (
                      <button
                        className="chat-file"
                        key={f.id}
                        onClick={() => void download(f)}
                        aria-label={'Скачать ' + f.filename}
                      >
                        <WorkspaceIcon name="paperclip" />
                        <span>
                          {f.filename}
                          <small>{size(f.size)}</small>
                        </span>
                        <WorkspaceIcon name="download" />
                      </button>
                    ))}
                  </article>
                </div>
              );
            })}
            <div ref={bottom} />
          </div>
          {newMessages && (
            <button
              className="chat-new"
              onClick={() => {
                nearBottom.current = true;
                history.current?.scrollTo({ top: history.current.scrollHeight });
                setNewMessages(false);
              }}
            >
              Новые сообщения ↓
            </button>
          )}
          {page.canWrite ? (
            <form className="chat-composer" onSubmit={(e) => void send(e)}>
              {!!files.length && (
                <div className="chat-selected">
                  {files.map((file, i) => (
                    <div className="chat-selected-file" key={i}>
                      <WorkspaceIcon name="paperclip" />
                      <span>
                        {file.name}
                        <small> · {size(file.size)}</small>
                      </span>
                      <button
                        type="button"
                        className="icon-button"
                        disabled={busy}
                        aria-label={'Убрать ' + file.name}
                        onClick={() => {
                          setFiles((old) => old.filter((_, index) => index !== i));
                          if (input.current) input.current.value = '';
                          pendingKey.current = undefined;
                        }}
                      >
                        <WorkspaceIcon name="close" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="chat-composer-row">
                {!general && (
                  <>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Прикрепить файлы"
                      title="PNG, JPEG, PDF, TXT · до 10 МБ на файл, 5 файлов"
                      disabled={busy}
                      onClick={() => input.current?.click()}
                    >
                      <WorkspaceIcon name="paperclip" />
                    </button>
                    <input
                      ref={input}
                      hidden
                      aria-label="Вложения"
                      type="file"
                      multiple
                      accept=".png,.jpg,.jpeg,.pdf,.txt"
                      disabled={busy}
                      onChange={(e) => select(e.target.files)}
                    />
                  </>
                )}
                <textarea
                  ref={textarea}
                  aria-label="Сообщение"
                  placeholder="Написать сообщение…"
                  value={body}
                  rows={1}
                  maxLength={16000}
                  disabled={busy}
                  onChange={(e) => {
                    setBody(e.target.value);
                    pendingKey.current = undefined;
                    e.target.style.height = '40px';
                    e.target.style.height = Math.min(e.target.scrollHeight, 160) + 'px';
                  }}
                  onKeyDown={(e) => {
                    if (
                      e.key === 'Enter' &&
                      !e.shiftKey &&
                      !e.nativeEvent.isComposing &&
                      window.matchMedia('(pointer:fine)').matches
                    ) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
                <button
                  className="icon-button send-button"
                  aria-label={busy ? 'Отправка…' : 'Отправить'}
                  disabled={busy || (!body.trim() && !files.length)}
                >
                  <WorkspaceIcon name="send" />
                </button>
              </div>
              {busy && <progress aria-label="Отправка сообщения" />}
            </form>
          ) : (
            <p className="chat-read-only">Переписка доступна только для чтения.</p>
          )}
        </>
      )}
    </section>
  );
}
