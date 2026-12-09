import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { registerSW } from 'virtual:pwa-register';
import { AuthProvider } from './auth/auth-context';
import { App } from './app';
import { initializeReceiptPrintMode } from './lib/receipt-print-mode';
import './styles.css';

const printMode = initializeReceiptPrintMode(window.location.search, window.localStorage);
if (printMode.cleanedSearch !== window.location.search) {
  window.history.replaceState(
    window.history.state,
    '',
    `${window.location.pathname}${printMode.cleanedSearch}${window.location.hash}`,
  );
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 15_000, retry: 1, refetchOnWindowFocus: true },
  },
});

onlineManager.setEventListener((setOnline) => {
  const update = () => setOnline(navigator.onLine);
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  return () => {
    window.removeEventListener('online', update);
    window.removeEventListener('offline', update);
  };
});

if ('storage' in navigator && 'persist' in navigator.storage) {
  void navigator.storage.persist();
}

registerSW({ immediate: true });

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <App />
      </AuthProvider>
    </QueryClientProvider>
  </React.StrictMode>,
);
