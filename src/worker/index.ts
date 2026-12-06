import { createApp } from './app';

export { LocationQueue } from './queue/location';

import type { Env } from './env';

const app = createApp();

const REQUIRED: (keyof Env)[] = ['APP_ORIGIN', 'TICKET_KEY', 'SESSION_PEPPER'];

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    for (const name of REQUIRED) {
      if (typeof env[name] !== 'string' || env[name] === '') {
        // Without this the first request that touches crypto fails with a
        // DataError and no hint that a secret is simply missing.
        throw new Error(`${name} is not set. Copy .env.example to .env and fill it in.`);
      }
    }
    return app.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
