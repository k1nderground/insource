export function StatusBadge({ ok }: { ok: boolean }) {
  return <span className={ok ? 'status ok' : 'status'}>{ok ? 'Доступен' : 'Недоступен'}</span>;
}
