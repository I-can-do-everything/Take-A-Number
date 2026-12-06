import { defineConfig } from '@playwright/test';

const PORT = 5174;
// WebAuthn refuses an IP address as a relying party, so the tests use localhost.
const BASE = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './tests/e2e',
  // One worker, one file: the journey creates the only business this database
  // will ever have, so the steps share a database and run in order.
  workers: 1,
  fullyParallel: false,
  forbidOnly: true,
  reporter: [['list']],
  use: {
    baseURL: BASE,
    trace: 'off',
    video: 'off',
  },
  webServer: {
    // A development server may already be running for this project, and Vite
    // refuses a second one on the same project by default.
    command: `node scripts/e2e-reset.mjs && npx vite --host localhost --port ${PORT} --strictPort --bypass-lock`,
    url: BASE,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { TAN_STATE_DIR: '.wrangler/e2e' },
  },
});
