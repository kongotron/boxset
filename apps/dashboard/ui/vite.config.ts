import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// `npm run dev` proxies /api to a locally running dashboard server.
// `VITE_MOCK=1 npm run dev` (or `npm run dev:mock`) serves canned data from src/mocks instead.
export default defineConfig({
  base: '/',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    proxy: process.env.VITE_MOCK ? undefined : { '/api': 'http://localhost:8484' },
  },
});
