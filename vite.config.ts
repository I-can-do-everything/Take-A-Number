import { fileURLToPath, URL } from 'node:url';
import { cloudflare } from '@cloudflare/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// End-to-end tests run against their own state directory, so a test run can
// start from an empty database without touching local development data.
const statePath = process.env.TAN_STATE_DIR;

export default defineConfig({
  plugins: [react(), cloudflare(statePath ? { persistState: { path: statePath } } : {})],
  resolve: {
    alias: {
      '~': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
