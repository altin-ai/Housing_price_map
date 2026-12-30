import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { siteUrl } from './site.config.ts';

/** Fills in the public address, and the tag that proves to Google Search Console who owns the site. */
const searchTags = {
  name: 'search-tags',
  transformIndexHtml(html: string) {
    const token = process.env.GOOGLE_SITE_VERIFICATION?.trim();
    return {
      html: html.replaceAll('%SITE_URL%', siteUrl()),
      tags: token
        ? [{ tag: 'meta', attrs: { name: 'google-site-verification', content: token }, injectTo: 'head' as const }]
        : [],
    };
  },
};

// Relative base: the site is served from https://<user>.github.io/<repo>/ (and works from any sub-path).
export default defineConfig({
  base: './',
  plugins: [react(), searchTags],
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 1500 },
  server: { port: 5173, host: true },
  test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
});
