import { createApp } from './app';
import type { Env } from './env';
import { runFrequent, runNightly } from './jobs/schedule';

export { LocationQueue } from './queue/location';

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

  /**
   * Two triggers share this handler: the nightly roll-up, and the five-minute
   * sweep that archives a ticket the alarm or a customer ended.
   */
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    if (event.cron === NIGHTLY) {
      ctx.waitUntil(runNightly(env));
      return;
    }
    ctx.waitUntil(runFrequent(env));
  },
} satisfies ExportedHandler<Env>;

const NIGHTLY = '0 3 * * *';
