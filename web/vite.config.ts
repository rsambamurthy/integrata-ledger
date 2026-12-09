import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// The server (port 4100) serves the built screens; in development Vite proxies the API and the hand-over to it.
export default defineConfig({
  plugins: [react()],
  server: { port: 5175, proxy: { '/api': 'http://localhost:4100', '/handover': 'http://localhost:4100' } },
  test: { include: ['src/**/*.test.ts'] },
});
