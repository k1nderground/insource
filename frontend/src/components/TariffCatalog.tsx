import { TariffAction } from './TariffAction';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { TariffView } from '@insource/shared';
import { api, errorMessage } from '../api/client';
import { useAuth } from '../features/auth/AuthProvider';
import { TariffCard } from '../pages/TariffsPage';
export function TariffCatalog() {
  const { user } = useAuth(),
    track = useRef<HTMLUListElement>(null);
  const [rows, setRows] = useState<TariffView[]>([]),
    [page, setPage] = useState(1),
    [more, setMore] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [edges, setEdges] = useState({ left: false, right: false });
  const measure = () => {
    const el = track.current;
    if (el)
      setEdges({
        left: el.scrollLeft > 2,
        right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2,
      });
  };
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        // Refresh the loaded range as a whole: publication/removal can shift page boundaries.
        const pages = await Promise.all(
          Array.from({ length: page }, (_, i) =>
            api<{ tariffs: TariffView[] }>('/tariffs/?page=' + (i + 1), {
              signal: controller.signal,
            }),
          ),
        );
        if (controller.signal.aborted) return;
        setRows([...new Map(pages.flatMap((p) => p.tariffs).map((t) => [t.id, t])).values()]);
        setMore(pages.at(-1)?.tariffs.length === 20);
        setError('');
      } catch (e) {
        if (!controller.signal.aborted) setError(errorMessage(e));
      } finally {
        pending = false;
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [page]);
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    queueMicrotask(measure);
    return () => observer.disconnect();
  }, [rows.length]);
  function slide(direction: number) {
    const el = track.current;
    if (!el) return;
    if (direction > 0 && !edges.right && more && !loading) {
      setLoading(true);
      setPage((p) => p + 1);
      return;
    }
    const first = el.firstElementChild as HTMLElement | null;
    el.scrollBy({
      left: direction * ((first?.getBoundingClientRect().width || el.clientWidth) + 24),
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
  }
  return (
    <section className="public-plans" aria-label="Тарифы">
      <div className="public-section-heading">
        <div>
          <h2>Тарифы</h2>
          <p className="muted">Выберите условия для вашей организации.</p>
        </div>
        {user?.role === 'PLATFORM_ADMIN' && <Link to="/billing/admin">Управление тарифами</Link>}
      </div>
      {error && <p role="alert">{error}</p>}
      {loading && !rows.length && <p role="status">Загрузка тарифов…</p>}
      {!loading && !error && !rows.length && (
        <p className="catalog-empty">Тарифы пока не опубликованы.</p>
      )}
      {!!rows.length && (
        <div className="tariff-carousel">
          <button
            className="carousel-arrow"
            aria-label="Предыдущие тарифы"
            disabled={!edges.left}
            onClick={() => slide(-1)}
          >
            ‹
          </button>
          <ul ref={track} className="tariff-track" onScroll={measure}>
            {rows.map((t) => (
              <li key={t.id}>
                <TariffCard tariff={t} />
                <TariffAction tariff={t} />
              </li>
            ))}
          </ul>
          <button
            className="carousel-arrow"
            aria-label="Следующие тарифы"
            disabled={(!edges.right && !more) || loading}
            onClick={() => slide(1)}
          >
            ›
          </button>
        </div>
      )}
    </section>
  );
}
