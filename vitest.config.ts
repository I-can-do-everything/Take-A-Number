import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        // The pool bundles its own workerd, which lags the deployed runtime, so
        // the test runtime date is pinned to the newest it supports rather than
        // lowering the date in wrangler.jsonc.
        compatibilityDate: '2026-08-22',
        bindings: {
          APP_ORIGIN: 'https://take-a-number.test',
          TICKET_KEY: 'test-ticket-key-not-a-real-secret',
          SESSION_PEPPER: 'test-session-pepper-not-a-real-secret',
          TURNSTILE_SITE_KEY: '1x00000000000000000000AA',
          TURNSTILE_SECRET: '1x00000000000000000000AA',
          // Test values only: the delivery checks build their own real pair.
          VAPID_PUBLIC_KEY: 'test-vapid-public-key',
          VAPID_PRIVATE_KEY: '',
          VAPID_SUBJECT: 'mailto:test@example.com',
        },
        d1Databases: ['DB'],
      },
    }),
  ],
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
