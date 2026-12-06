import type { MiddlewareHandler } from 'hono';
import type { AppBindings } from '../env';

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * SameSite=Lax already blocks most cross-site posts, but not every browser and
 * not a WebSocket upgrade, so the Origin is checked explicitly. A missing
 * Origin is refused rather than allowed: every browser sends one on a
 * cross-origin request, and curl is not a client this product serves.
 */
export function requireSameOrigin(): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    if (STATE_CHANGING.has(c.req.method)) {
      const origin = c.req.header('Origin');
      const allowed = c.env.APP_ORIGIN;
      const sameAsSelf = origin === new URL(c.req.url).origin;

      if (!origin || (origin !== allowed && !sameAsSelf)) {
        return c.json({ error: 'Request refused: wrong origin.' }, 403);
      }
    }
    await next();
  };
}
