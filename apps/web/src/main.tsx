import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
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
    // Queries and mutations always run: the server is on this computer, so internet access
    // does not matter. The default 'online' mode would pause them whenever the internet is off.
    queries: { staleTime: 15_000, retry: 1, refetchOnWindowFocus: true, networkMode: 'always' },
    mutations: { networkMode: 'always' },
  },
});

// "Online" means the local CHRISTO CAFE server answers, not internet access.
// Reconnecting to it refetches the screens that could not load.
onlineManager.setEventListener((setOnline) => {
  setOnline(isServerReachable());
  return subscribeServerReachable(setOnline);
});
startConnectivityMonitor();


// Earlier versions installed a service worker that kept the app and unsent sales in the browser.
// Everything is now saved directly on the server, so any old worker and its caches are removed.
if ('serviceWorker' in navigator) {
  void navigator.serviceWorker.getRegistrations()
    .then((registrations) => Promise.all(registrations.map((registration) => registration.unregister())))
    .catch(() => undefined);
}
if ('caches' in window) {
  void caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key)))).catch(() => undefined);
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <App />
      </AuthProvider>
    </QueryClientProvider>
  </React.StrictMode>,
);
