import { useEffect, useState } from 'react';
import type { ClientRating as Rating, TicketRating } from '@insource/shared';
import { api, errorMessage } from '../api/client';

export function ClientRating({ ticketId, suffix = '' }: { ticketId?: string; suffix?: string }) {
  const [data, setData] = useState<TicketRating>();
  const [mine, setMine] = useState<Rating>();
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const path = ticketId ? '/ratings/tickets/' + ticketId + suffix : '/ratings/me';
  useEffect(() => {
    const controller = new AbortController();
    void api<TicketRating | Rating>(path, { signal: controller.signal })
      .then((result) => {
        if ('rating' in result) setData(result);
        else setMine(result);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorMessage(e));
      });
    return () => controller.abort();
  }, [path, revision]);
  const rating = data?.rating ?? mine;
  return (
    <section aria-label="Рейтинг клиента">
      <h2>Рейтинг клиента</h2>
      {!rating && !error && <p role="status">Загружаем рейтинг…</p>}
      {rating && (
        <p>{rating.average === null ? 'Нет оценок' : rating.average.toFixed(2) + ' из 5'}</p>
      )}
      {rating?.count !== undefined && <p>Оценённых закрытых тикетов: {rating.count}</p>}
      {!!rating?.distribution?.length && (
        <details>
          <summary>Распределение оценок</summary>
          <ul>
            {rating.distribution.map((row) => (
              <li key={row.stars}>
                {row.stars} ★ — {row.count}
              </li>
            ))}
          </ul>
        </details>
      )}
      {data?.ownScore !== null && data?.ownScore !== undefined && (
        <p>Ваша оценка: {data.ownScore} из 5</p>
      )}
      {data?.canRate && (
        <form
          key={String(data.ownScore)}
          onSubmit={async (event) => {
            event.preventDefault();
            const score = Number(new FormData(event.currentTarget).get('score'));
            setBusy(true);
            setError('');
            setMessage('');
            try {
              await api(path, { method: 'PUT', body: { score } });
              setMessage('Оценка сохранена');
              refresh((x) => x + 1);
            } catch (e) {
              setError(errorMessage(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            Оценка клиента
            <select name="score" defaultValue={data.ownScore ?? ''} required disabled={busy}>
              <option value="" disabled>
                Выберите оценку
              </option>
              {[1, 2, 3, 4, 5].map((score) => (
                <option key={score} value={score}>
                  {score} ★
                </option>
              ))}
            </select>
          </label>
          <button disabled={busy}>Сохранить оценку</button>
        </form>
      )}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
