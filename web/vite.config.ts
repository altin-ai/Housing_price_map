import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Relative base: the site is served from https://<user>.github.io/<repo>/ (and works from any sub-path).
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 1500 },
  server: { port: 5173, host: true },
  test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
});
