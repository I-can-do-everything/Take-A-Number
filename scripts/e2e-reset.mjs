import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';

// The end-to-end run uses its own state directory (TAN_STATE_DIR), so this
// never touches the database local development uses.
const dir = process.env.TAN_STATE_DIR ?? '.wrangler/e2e';

if (existsSync(dir)) {
  await rm(dir, { recursive: true, force: true });
  console.log(`Removed ${dir}`);
}

execFileSync(
  'npx',
  ['wrangler', 'd1', 'migrations', 'apply', 'DB', '--local', '--persist-to', dir],
  {
    stdio: 'inherit',
  },
);
