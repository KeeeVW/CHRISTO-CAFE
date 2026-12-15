import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const apiProxy = { '/api': 'http://127.0.0.1:3100' };

export default defineConfig({
  // No service worker: the app is always served by the CHRISTO CAFE server on this computer and
  // every sale is saved there directly. public/sw.js only removes the worker of older versions.
  plugins: [react()],
  resolve: {
    alias: {
      '@christo-cafe/contracts': fileURLToPath(new URL('../../packages/contracts/src/index.ts', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5800,
    strictPort: true,
    proxy: apiProxy,
  },
  preview: {
    host: '127.0.0.1',
    port: 5800,
    strictPort: true,
    proxy: apiProxy,
  },
});
