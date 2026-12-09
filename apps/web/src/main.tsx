import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { registerSW } from 'virtual:pwa-register';
import { AuthProvider } from './auth/auth-context';
import { App } from './app';
import { initializeReceiptPrintMode } from './lib/receipt-print-mode';
import {
  isServerReachable,
  startConnectivityMonitor,
  subscribeServerReachable,
} from './lib/connectivity';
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
    // Queries and mutations always run: the server is on this computer, and query
    // functions fall back to locally saved data when it cannot be reached.
    // The default 'online' mode would pause them whenever the internet is off.
    queries: { staleTime: 15_000, retry: 1, refetchOnWindowFocus: true, networkMode: 'always' },
    mutations: { networkMode: 'always' },
  },
});

// "Online" means the local CHRISTO CAFE server answers, not internet access.
// Reconnecting to it refetches data that was loaded from the offline cache.
onlineManager.setEventListener((setOnline) => {
  setOnline(isServerReachable());
  return subscribeServerReachable(setOnline);
});
startConnectivityMonitor();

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
