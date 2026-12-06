import type { MiddlewareHandler } from 'hono';
import type { AppBindings, Role } from '../env';
import { readCookie, resolveSession, sessionCookieName } from '../lib/session';

/** Attaches the principal when a valid session cookie is present. */
export function attachPrincipal(): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    const token = readCookie(c.req.raw, sessionCookieName(c.env.APP_ORIGIN));
    if (token) {
      const session = await resolveSession(c.env.DB, c.env.SESSION_PEPPER, token);
      if (session) {
        c.set('principal', {
          staffId: session.staff_id,
          businessId: session.business_id,
          role: session.role,
          sessionId: session.id,
          restricted: session.restricted === 1,
        });
      }
    }
    await next();
  };
}

/**
 * Every route declares the role it needs. Nothing reads a business id from the
 * request: it comes from the session, which is the only way tenancy can hold.
 */
export function requireRole(...roles: Role[]): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    const principal = c.get('principal');
    if (!principal) {
      return c.json({ error: 'Sign in to continue.' }, 401);
    }
    if (principal.restricted) {
      return c.json(
        { error: 'Add a new passkey before doing anything else.', code: 'restricted' },
        403,
      );
    }
    if (!roles.includes(principal.role)) {
      return c.json({ error: 'Your role cannot do that.' }, 403);
    }
    await next();
  };
}
