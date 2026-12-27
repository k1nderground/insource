import { useEffect, useState } from 'react';
import { ApiError, api, errorMessage } from '../api/client';
import { WorkspaceIcon } from './Icons';
import './profile-avatar.css';

const eventName = 'insource:avatar-changed';
type Account = { id: string; firstName: string | null; lastName: string | null };

async function compress(file: File) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 12 * 1024 * 1024)
    throw new Error('Выберите JPG, PNG или WebP размером до 12 МБ.');
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('Не удалось открыть изображение.');
  });
  const canvas = document.createElement('canvas');
  try {
    const crop = Math.min(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    if (!ctx || !crop) throw new Error('Не удалось обработать изображение.');
    for (const size of [256, 192, 128]) {
      canvas.width = canvas.height = Math.min(size, crop);
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(
        bitmap,
        (bitmap.width - crop) / 2,
        (bitmap.height - crop) / 2,
        crop,
        crop,
        0,
        0,
        canvas.width,
        canvas.height,
      );
      for (const quality of [0.86, 0.72, 0.56]) {
        const url = canvas.toDataURL('image/jpeg', quality);
        const base64 = url.slice('data:image/jpeg;base64,'.length);
        if (url.startsWith('data:image/jpeg;base64,') && base64.length <= 81920) return base64;
      }
    }
    throw new Error('Не удалось уменьшить изображение до 60 КБ.');
  } finally {
    bitmap.close();
  }
}

function useAvatar(id: string) {
  const [avatar, setAvatar] = useState<{ id: string; base64: string | null } | null>(null);
  useEffect(() => {
    let controller: AbortController | undefined;
    function refresh() {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      void api<{ base64: string | null }>('/users/me/avatar', { signal: request.signal })
        .then(({ base64 }) => {
          if (!request.signal.aborted) setAvatar({ id, base64 });
        })
        .catch(() => {});
    }
    refresh();
    window.addEventListener(eventName, refresh);
    return () => {
      controller?.abort();
      window.removeEventListener(eventName, refresh);
    };
  }, [id]);
  return avatar?.id === id ? avatar.base64 : null;
}

function Portrait({
  user,
  compact,
  base64,
}: {
  user: Account;
  compact?: boolean;
  base64: string | null;
}) {
  const initials = [user.firstName, user.lastName]
    .filter(Boolean)
    .map((part) => part?.[0])
    .join('')
    .toLocaleUpperCase('ru-RU');
  return (
    <span
      className={
        compact ? 'insource-avatar-mini' : 'workspace-profile-avatar insource-avatar-large'
      }
      aria-hidden="true"
    >
      {base64 ? (
        <img src={'data:image/jpeg;base64,' + base64} alt="" />
      ) : (
        initials || <WorkspaceIcon name="person" />
      )}
    </span>
  );
}

export function ProfileAvatar({
  user,
  compact,
  editable,
}: {
  user: Account;
  compact?: boolean;
  editable?: boolean;
}) {
  const base64 = useAvatar(user.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function change(file?: File) {
    setBusy(true);
    setError('');
    try {
      if (file)
        await api('/users/me/avatar', { method: 'PUT', body: { base64: await compress(file) } });
      else await api('/users/me/avatar', { method: 'DELETE' });
      window.dispatchEvent(new Event(eventName));
    } catch (problem) {
      setError(
        problem instanceof Error && !(problem instanceof ApiError)
          ? problem.message
          : errorMessage(problem),
      );
    } finally {
      setBusy(false);
    }
  }
  if (!editable) return <Portrait user={user} compact={compact} base64={base64} />;
  return (
    <div className="insource-avatar-control">
      <Portrait user={user} base64={base64} />
      <div>
        <label className="insource-avatar-picker">
          Фото профиля
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            disabled={busy}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void change(file);
            }}
          />
        </label>
        {base64 && (
          <button
            className="text-button"
            type="button"
            disabled={busy}
            onClick={() => void change()}
          >
            Удалить фото
          </button>
        )}
        {busy && <p role="status">Обрабатываем изображение…</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </div>
  );
}
