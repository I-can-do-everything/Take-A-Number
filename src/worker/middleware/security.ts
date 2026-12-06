import type { MiddlewareHandler } from 'hono';
import type { AppBindings } from '../env';

/**
 * Vite injects styles as <style> tags during development, which a style-src of
 * 'self' would block. The production build emits one stylesheet, so the
 * exception is limited to a localhost origin and never reaches a deployment.
 */
function contentSecurityPolicy(appOrigin: string): string {
  const isLocal =
    appOrigin.startsWith('http://localhost') || appOrigin.startsWith('http://127.0.0.1');
  const styleSrc = isLocal ? "'self' 'unsafe-inline'" : "'self'";
  const connectSrc = isLocal ? "'self' ws://localhost:* http://localhost:*" : "'self'";

  return [
    "default-src 'self'",
    "script-src 'self'",
    `style-src ${styleSrc}`,
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${connectSrc}`,
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "object-src 'none'",
  ].join('; ');
}

export function securityHeaders(): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    await next();

    // A 101 carries immutable headers: the socket upgrade owns the response and
    // adding a policy to it would throw away the connection.
    if (c.res.status === 101) return;

    const headers = c.res.headers;
    const origin = c.env.APP_ORIGIN;

    headers.set('Content-Security-Policy', contentSecurityPolicy(origin));
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    headers.set(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    );
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');

    // HSTS only means something over TLS, and local development does not have it.
    if (origin.startsWith('https://')) {
      headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    // Anything derived from a session must never sit in a shared cache.
    if (c.req.path.startsWith('/api/')) {
      headers.set('Cache-Control', 'no-store');
    }
  };
}
