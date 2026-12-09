import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { SyncProvider } from './sync/sync-context';
import { useAuth } from './auth/auth-context';
import { LoginPage } from './auth/login-page';
import { AppShell } from './components/app-shell';
import { DashboardPage } from './pages/dashboard-page';
import { PosPage } from './pages/pos-page';
import { SalesPage, ReturnsPage, ShiftsPage } from './pages/records-pages';
import { ReportsPage } from './pages/reports-page';
import { InventoryPage, ProductsPage, SuppliersPage, UsersPage } from './pages/admin-pages';
import { Badge } from './components/ui';

function GuardedRoutes() {
  const { user, loading } = useAuth();
  if (loading) {
    return <div className="grid min-h-screen place-items-center text-sm text-cafe-muted">Loading CHRISTO CAFE…</div>;
  }
  return (
    <Routes>
      <Route path="/login" element={user ? <Navigate to="/" replace /> : <LoginPage />} />
      <Route element={user ? <AppShell /> : <Navigate to="/login" replace />}>
        <Route index element={<DashboardPage />} />
        <Route path="pos" element={<PosPage />} />
        <Route path="sales" element={<SalesPage />} />
        <Route path="returns" element={<ReturnsPage />} />
        <Route path="shifts" element={<ShiftsPage />} />
        <Route path="reports" element={user?.role === 'ADMIN' ? <ReportsPage /> : <RestrictedPage />} />
        <Route path="products" element={user?.role === 'ADMIN' ? <ProductsPage /> : <RestrictedPage />} />
        <Route path="inventory" element={user?.role === 'ADMIN' ? <InventoryPage /> : <RestrictedPage />} />
        <Route path="suppliers" element={user?.role === 'ADMIN' ? <SuppliersPage /> : <RestrictedPage />} />
        <Route path="users" element={user?.role === 'ADMIN' ? <UsersPage /> : <RestrictedPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function RestrictedPage() {
  return (
    <div className="mx-auto mt-20 max-w-md rounded-2xl border border-cafe-sand bg-white p-8 text-center">
      <Badge tone="warning">Administrator access</Badge>
      <h1 className="mt-4 font-display text-2xl font-semibold">This area is restricted</h1>
      <p className="mt-2 text-sm text-cafe-muted">Your cashier account does not have permission to view this page.</p>
    </div>
  );
}

export function App() {
  return (
    <SyncProvider>
      <BrowserRouter>
        <GuardedRoutes />
      </BrowserRouter>
    </SyncProvider>
  );
}
