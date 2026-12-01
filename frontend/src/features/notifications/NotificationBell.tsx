import { Link } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { useNotifications } from './NotificationsProvider';
export function NotificationBell() {
  const { user } = useAuth(),
    { count } = useNotifications();
  if (!user || user.mustChangePassword) return null;
  return (
    <Link
      className="notification-bell"
      to="/notifications"
      aria-label={`Уведомления, непрочитанных: ${count ?? 'загрузка'}`}
    >
      <svg
        aria-hidden="true"
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      >
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />
      </svg>
      <span>Уведомления</span>
      <span className="notification-count">{count ?? '…'}</span>
    </Link>
  );
}
