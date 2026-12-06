import type { MiddlewareHandler } from 'hono';
import type { AppBindings } from '../env';

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * One rule for every request that carries a cookie, including a socket
 * upgrade, which the method check alone would never see.
 */
export function isSameOrigin(request: Request, appOrigin: string): boolean {
  const origin = request.headers.get('Origin');
  const sameAsSelf = origin === new URL(request.url).origin;
  return origin !== null && (origin === appOrigin || sameAsSelf);
}

/**
 * SameSite=Lax already blocks most cross-site posts, but not every browser and
 * not a WebSocket upgrade, so the Origin is checked explicitly. A missing
 * Origin is refused rather than allowed: every browser sends one on a
 * cross-origin request, and curl is not a client this product serves.
 */
export function requireSameOrigin(): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    if (STATE_CHANGING.has(c.req.method) && !isSameOrigin(c.req.raw, c.env.APP_ORIGIN)) {
      return c.json({ error: 'Request refused: wrong origin.' }, 403);
    }
    await next();
  };
}
