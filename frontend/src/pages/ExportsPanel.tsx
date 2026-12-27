import { ActionForm } from '../components/Ui';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, errorMessage } from '../api/client';

interface ExportJob {
  formats: string[];
  id: string;
  organization: string;
  administrator: string;
  status: string;
  progress: number;
  createdAt: string;
  expiresAt: string | null;
  error: string | null;
  files: { id: string; name: string }[];
}
const status: Record<string, string> = {
  QUEUED: 'В очереди',
  RUNNING: 'Выполняется',
  COMPLETED: 'Завершён',
  ERROR: 'Ошибка',
  CANCELLED: 'Отменён',
};
export function ExportsPanel() {
  const [params] = useSearchParams();
  const [items, setItems] = useState<ExportJob[]>([]);
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const load = () =>
      void api<{ items: ExportJob[] }>('/exports/?page=' + page, { signal: controller.signal })
        .then((r) => setItems(r.items))
        .catch((e) => {
          if (!controller.signal.aborted) setError(errorMessage(e));
        });
    load();
    const timer = setInterval(load, 3000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [page, revision]);
  async function action(run: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await run();
      refresh((x) => x + 1);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <ActionForm
        title="Создать экспорт"
        onSubmit={(event) => {
          event.preventDefault();
          const f = new FormData(event.currentTarget);
          void action(() =>
            api('/exports/', {
              method: 'POST',
              body: {
                organizationId: f.get('organizationId'),
                formats: f.getAll('format'),
                reason: f.get('reason'),
              },
            }),
          );
        }}
      >
        <fieldset disabled={busy}>
          <label>
            Организация (UUID)
            <input
              name="organizationId"
              required
              defaultValue={params.get('organizationId') || ''}
            />
          </label>
          <label>
            <input name="format" type="checkbox" value="CSV" defaultChecked /> CSV
          </label>
          <label>
            <input name="format" type="checkbox" value="XLSX" defaultChecked /> XLSX
          </label>
          <p>ZIP с вложениями включён. Готовые файлы доступны 24 часа.</p>
          <label>
            Основание
            <input name="reason" minLength={10} maxLength={1000} required />
          </label>
          <button>Создать экспорт</button>
        </fieldset>
      </ActionForm>
      {error && <p role="alert">{error}</p>}
      {!items.length && <p>Заданий на этой странице нет.</p>}
      {items.map((job) => (
        <article key={job.id} aria-label={job.organization}>
          <h2>{job.organization}</h2>
          <p>Форматы: {job.formats.join(', ')} и ZIP. Полные данные организации.</p>
          <p>
            {job.administrator} · {new Date(job.createdAt).toLocaleString('ru-RU')}
          </p>
          <p>
            {status[job.status]} · {job.progress}%
          </p>
          {job.status === 'RUNNING' && <progress value={job.progress} max={100} />}
          {job.expiresAt && new Date(job.expiresAt) <= new Date() && (
            <p>Срок хранения файлов истёк.</p>
          )}
          {job.error && <p role="alert">{job.error}</p>}
          {['QUEUED', 'RUNNING'].includes(job.status) && (
            <button
              disabled={busy}
              onClick={() =>
                void action(() =>
                  api('/exports/' + job.id + '/cancel', { method: 'POST', body: {} }),
                )
              }
            >
              Отменить экспорт
            </button>
          )}
          {job.status === 'COMPLETED' && job.expiresAt && new Date(job.expiresAt) > new Date() && (
            <>
              <p>Доступен до {new Date(job.expiresAt).toLocaleString('ru-RU')}</p>
              {job.files.map((file) => (
                <button
                  key={file.id}
                  disabled={busy}
                  onClick={() =>
                    void action(async () => {
                      const blob = await api<Blob>('/exports/' + job.id + '/files/' + file.id, {
                        responseType: 'blob',
                      });
                      const href = URL.createObjectURL(blob);
                      const link = document.createElement('a');
                      link.href = href;
                      link.download = file.name;
                      link.click();
                      setTimeout(() => URL.revokeObjectURL(href), 1000);
                    })
                  }
                >
                  Скачать {file.name}
                </button>
              ))}
            </>
          )}
        </article>
      ))}
      <nav aria-label="Страницы экспортов">
        <button disabled={page === 1} onClick={() => setPage((x) => x - 1)}>
          Назад
        </button>
        <span>Страница {page}</span>
        <button disabled={items.length < 20} onClick={() => setPage((x) => x + 1)}>
          Далее
        </button>
      </nav>
    </>
  );
}
