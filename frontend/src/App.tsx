import { UiProvider } from './components/Ui';
import { BrandingProvider } from './features/BrandingProvider';
import { WorkspaceLayout } from './components/WorkspaceLayout';
import { NotificationsProvider } from './features/notifications/NotificationsProvider';
import { lazy, Suspense } from 'react';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './features/auth/AuthProvider';
import { ProtectedRoute } from './features/auth/ProtectedRoute';
const SimulatedPaymentPage = lazy(() =>
  import('./pages/SimulatedPaymentPage').then((m) => ({ default: m.SimulatedPaymentPage })),
);
const TermsPage = lazy(() => import('./pages/PrivacyPage').then((m) => ({ default: m.TermsPage })));
const PersonalDataConsentPage = lazy(() =>
  import('./pages/PrivacyPage').then((m) => ({ default: m.PersonalDataConsentPage })),
);
const PrivacyPage = lazy(() =>
  import('./pages/PrivacyPage').then((m) => ({ default: m.PrivacyPage })),
);
const HomePage = lazy(() =>
  import('./pages/HomePage').then((module) => ({ default: module.HomePage })),
);
const LoginPage = lazy(() =>
  import('./pages/LoginPage').then((module) => ({ default: module.LoginPage })),
);
const MailRequestPage = lazy(() =>
  import('./pages/MailRequestPage').then((module) => ({ default: module.MailRequestPage })),
);
const TokenPage = lazy(() =>
  import('./pages/TokenPage').then((module) => ({ default: module.TokenPage })),
);
const ProfilePage = lazy(() =>
  import('./pages/ProfilePage').then((module) => ({ default: module.ProfilePage })),
);
const ChangePasswordPage = lazy(() =>
  import('./pages/ChangePasswordPage').then((module) => ({ default: module.ChangePasswordPage })),
);
const OrganizationsPage = lazy(() =>
  import('./pages/OrganizationsPage').then((m) => ({ default: m.OrganizationsPage })),
);
const OrganizationPage = lazy(() =>
  import('./pages/OrganizationPage').then((m) => ({ default: m.OrganizationPage })),
);
const ClientRegistrationPage = lazy(() =>
  import('./pages/ClientRegistrationPage').then((m) => ({ default: m.ClientRegistrationPage })),
);
const TicketsPage = lazy(() =>
  import('./pages/TicketsPage').then((m) => ({ default: m.TicketsPage })),
);
const TicketPage = lazy(() =>
  import('./pages/TicketPage').then((m) => ({ default: m.TicketPage })),
);
const TicketCreatePage = lazy(() =>
  import('./pages/TicketCreatePage').then((m) => ({ default: m.TicketCreatePage })),
);
const NotificationsPage = lazy(() =>
  import('./pages/NotificationsPage').then((m) => ({ default: m.NotificationsPage })),
);
const CheckoutPage = lazy(() =>
  import('./pages/CheckoutPage').then((m) => ({ default: m.CheckoutPage })),
);
const TariffsPage = lazy(() =>
  import('./pages/TariffsPage').then((m) => ({ default: m.TariffsPage })),
);
const SubscriptionPage = lazy(() =>
  import('./pages/SubscriptionPage').then((m) => ({ default: m.SubscriptionPage })),
);
const BillingAdminPage = lazy(() =>
  import('./pages/BillingAdminPage').then((m) => ({ default: m.BillingAdminPage })),
);
const SupportPage = lazy(() =>
  import('./pages/SupportPage').then((m) => ({ default: m.SupportPage })),
);
const AdminPage = lazy(() => import('./pages/AdminPage').then((m) => ({ default: m.AdminPage })));
export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <NotificationsProvider>
          <BrandingProvider>
            <UiProvider>
              <Suspense
                fallback={
                  <WorkspaceLayout title="Загрузка">
                    <p role="status">Загрузка…</p>
                  </WorkspaceLayout>
                }
              >
                <Routes>
                  <Route path="/" element={<HomePage />} />
                  <Route path="/privacy" element={<PrivacyPage />} />
                  <Route path="/terms" element={<TermsPage />} />
                  <Route path="/personal-data-consent" element={<PersonalDataConsentPage />} />
                  <Route path="/simulation/pay/:id" element={<SimulatedPaymentPage />} />
                  <Route path="/checkout" element={<CheckoutPage />} />
                  <Route path="/tariffs" element={<TariffsPage />} />
                  <Route path="/login" element={<LoginPage />} />
                  <Route path="/forgot-password" element={<MailRequestPage />} />
                  <Route path="/resend-verification" element={<MailRequestPage verification />} />
                  <Route path="/reset-password" element={<TokenPage key="reset" mode="reset" />} />
                  <Route path="/verify-email" element={<TokenPage key="verify" mode="verify" />} />
                  <Route path="/activate" element={<TokenPage key="activate" mode="activate" />} />
                  <Route path="/register-client" element={<ClientRegistrationPage />} />
                  <Route
                    path="/join-employee"
                    element={<ClientRegistrationPage key="employee" employee />}
                  />
                  <Route element={<ProtectedRoute />}>
                    <Route path="/admin/:section?/:id?" element={<AdminPage />} />
                    <Route path="/billing/admin" element={<BillingAdminPage />} />
                    <Route path="/billing/admin/edit/:editorId" element={<BillingAdminPage />} />
                    <Route path="/billing/admin/:id" element={<SubscriptionPage platform />} />
                    <Route path="/organizations/:id/subscription" element={<SubscriptionPage />} />
                    <Route path="/support" element={<SupportPage />} />
                    <Route path="/notifications" element={<NotificationsPage />} />
                    <Route path="/tickets" element={<TicketsPage />} />
                    <Route path="/tickets/new" element={<TicketCreatePage />} />
                    <Route path="/tickets/:id" element={<TicketPage />} />
                    <Route path="/tickets/:id/edit/:editorId" element={<TicketPage />} />
                    <Route
                      path="/organizations/:organizationId/tickets"
                      element={<TicketsPage />}
                    />
                    <Route path="/organizations" element={<OrganizationsPage />} />
                    <Route path="/organizations/:id" element={<OrganizationPage />} />
                    <Route
                      path="/organizations/:id/edit/:editorId"
                      element={<OrganizationPage />}
                    />
                    <Route path="/profile" element={<ProfilePage key="view" />} />
                    <Route path="/profile/edit" element={<ProfilePage key="edit" edit />} />
                    <Route path="/change-password" element={<ChangePasswordPage />} />
                  </Route>
                  <Route
                    path="*"
                    element={
                      <WorkspaceLayout title="Страница не найдена">
                        <Link to="/">На главную</Link>
                      </WorkspaceLayout>
                    }
                  />
                </Routes>
              </Suspense>
            </UiProvider>
          </BrandingProvider>
        </NotificationsProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
