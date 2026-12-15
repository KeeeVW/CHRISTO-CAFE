import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/auth-context';
import { LoginPage } from './auth/login-page';
import { AppShell } from './components/app-shell';
import { DashboardPage } from './pages/dashboard-page';
import { AdminOverviewPage } from './pages/overview-page';
import { PosPage } from './pages/pos-page';
import { SalesPage, ShiftsPage } from './pages/records-pages';
import { ReportsPage } from './pages/reports-page';
import { ExpensesPage } from './pages/expenses-page';
import { ProductsPage, UsersPage } from './pages/admin-pages';
import { SettingsPage } from './pages/settings-page';
import { InventoryPage } from './pages/inventory-page';
import { SuppliersPage } from './pages/suppliers-page';
import { Badge } from './components/ui';
import { applyLocale, getLocale, localeForRole, t } from './lib/i18n';

function GuardedRoutes() {
  const { user, loading } = useAuth();
  // Administrators: English. Morning/Night shift (cashier) accounts: Arabic, right-to-left.
  // Applied before rendering so every component below formats in the right language.
  // The sign-in page is shared by everyone, so it is bilingual on an English layout.
  const locale = loading ? getLocale() : localeForRole(user?.role);
  if (!loading) applyLocale(locale);
  if (loading) {
    return <div className="grid min-h-screen place-items-center text-sm text-cafe-muted">{t('Loading CHRISTO CAFE…')}</div>;
  }
  const admin = user?.role === 'ADMIN';
  return (
    <Routes key={locale}>
      <Route path="/login" element={user ? <Navigate to="/" replace /> : <LoginPage />} />
      <Route element={user ? <AppShell /> : <Navigate to="/login" replace />}>
        <Route index element={admin ? <AdminOverviewPage /> : <DashboardPage />} />
        <Route path="pos" element={<PosPage />} />
        <Route path="sales" element={<SalesPage />} />
        <Route path="shifts" element={<ShiftsPage />} />
        <Route path="expenses" element={admin ? <ExpensesPage /> : <RestrictedPage />} />
        <Route path="reports" element={admin ? <ReportsPage /> : <RestrictedPage />} />
        <Route path="products" element={admin ? <ProductsPage /> : <RestrictedPage />} />
        <Route path="inventory" element={admin ? <InventoryPage /> : <RestrictedPage />} />
        <Route path="suppliers" element={admin ? <SuppliersPage /> : <RestrictedPage />} />
        <Route path="users" element={admin ? <UsersPage /> : <RestrictedPage />} />
        <Route path="settings" element={admin ? <SettingsPage /> : <RestrictedPage />} />
        {/* The Returns page was removed in V2; old bookmarks land on the overview. */}
        <Route path="returns" element={<Navigate to="/" replace />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function RestrictedPage() {
  return (
    <div className="mx-auto mt-20 max-w-md rounded-2xl border border-cafe-sand bg-white p-8 text-center">
      <Badge tone="warning">{t('Administrator access')}</Badge>
      <h1 className="mt-4 font-display text-2xl font-semibold">{t('This area is restricted')}</h1>
      <p className="mt-2 text-sm text-cafe-muted">{t('Your cashier account does not have permission to view this page.')}</p>
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <GuardedRoutes />
    </BrowserRouter>
  );
}
