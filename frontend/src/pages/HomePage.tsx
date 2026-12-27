import { lazy } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { WorkspaceLayout } from '../components/WorkspaceLayout';
import { TariffCatalog } from '../components/TariffCatalog';
import { useAuth } from '../features/auth/AuthProvider';
import { studyContact } from './legalDocuments';
const DashboardPage = lazy(() =>
  import('./DashboardPage').then((m) => ({ default: m.DashboardPage })),
);
const AdminPage = lazy(() => import('./AdminPage').then((m) => ({ default: m.AdminPage })));
export function HomePage() {
  const { user, loading } = useAuth();
  if (loading)
    return (
      <WorkspaceLayout title="Главная">
        <p role="status">Проверяем сессию…</p>
      </WorkspaceLayout>
    );
  if (user?.mustChangePassword) return <Navigate replace to="/change-password" />;
  if (user)
    return ['PLATFORM_ADMIN', 'PLATFORM_SUPPORT'].includes(user.role) ? (
      <AdminPage />
    ) : (
      <DashboardPage user={user} />
    );
  return (
    <WorkspaceLayout
      title="Поддержка вашей организации"
      sidebar={false}
      variant="wide"
      footer={
        <footer className="workspace-contact public-footer" role="contentinfo">
          <small>© InSource 2026</small>
          <div className="public-footer-links">
            <a href={`mailto:${studyContact.email}`}>{studyContact.email}</a>
            <nav aria-label="Документы InSource">
              <Link to="/privacy">Политика конфиденциальности</Link>
              <Link to="/terms">Пользовательское соглашение</Link>
              <Link to="/personal-data-consent">Согласие на обработку персональных данных</Link>
            </nav>
          </div>
        </footer>
      }
    >
      <p className="public-intro">Обращения, переписка и работа команды — в InSource.</p>
      <TariffCatalog />
      <section className="public-about" aria-labelledby="about-title">
        <h2 id="about-title">О нас</h2>
        <p>
          InSource — платформа для взаимодействия клиентов и обслуживающих организаций. Клиенты
          создают обращения и общаются с исполнителями, сотрудники ведут работу по тикетам, а
          директор управляет командой и контролирует результат. История переписки и файлы остаются в
          одном месте.
        </p>
      </section>
    </WorkspaceLayout>
  );
}
