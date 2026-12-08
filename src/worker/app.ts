import { Hono } from 'hono';
import { z } from 'zod';
import type { AppBindings } from './env';
import { recordAudit } from './lib/audit';
import { randomToken, sha256Hex } from './lib/crypto';
import { clearSessionCookie, sessionCookieName } from './lib/session';
import { attachPrincipal, requireRole } from './middleware/auth';
import { requireSameOrigin } from './middleware/origin';
import { securityHeaders } from './middleware/security';
import { adminRoutes } from './routes/admin';
import { adminAnalyticsRoutes } from './routes/admin-analytics';
import { adminDeveloperRoutes } from './routes/admin-developer';
import { adminOverviewRoutes } from './routes/admin-overview';
import { adminPeopleRoutes } from './routes/admin-people';
import { authRoutes } from './routes/auth';
import { displayRoutes } from './routes/display';
import { publicApiRoutes } from './routes/public-api';
import { queueRoutes } from './routes/queue';
import { setupRoutes } from './routes/setup';
import { ticketRoutes } from './routes/ticket';

const inviteBody = z.object({
  role: z.enum(['manager', 'agent']),
  services: z.array(z.string()).max(20).default([]),
});

export function createApp() {
  const app = new Hono<AppBindings>();

  app.use('*', async (c, next) => {
    c.set('requestId', crypto.randomUUID());
    await next();
  });
  app.use('*', securityHeaders());
  // A server calls the versioned API, so it has no Origin to check; every other
  // route is a browser and is held to one.
  app.use('/api/*', async (c, next) => {
    if (c.req.path.startsWith('/api/v1')) return next();
    return requireSameOrigin()(c, next);
  });
  app.use('/api/*', attachPrincipal());

  app.route('/api/v1', publicApiRoutes);
  app.route('/api', adminAnalyticsRoutes);
  app.route('/api', adminOverviewRoutes);
  app.route('/api', adminDeveloperRoutes);
  app.route('/api', adminPeopleRoutes);
  app.route('/api', adminRoutes);
  app.route('/api', authRoutes);
  app.route('/api', displayRoutes);
  app.route('/api', queueRoutes);
  app.route('/api', ticketRoutes);
  app.route('/api', setupRoutes);

  app.get('/api/health', (c) => c.json({ ok: true }));

  app.get('/api/me', (c) => {
    const principal = c.get('principal');
    if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);
    return c.json({
      staffId: principal.staffId,
      businessId: principal.businessId,
      role: principal.role,
      restricted: principal.restricted,
    });
  });

  app.post('/api/auth/sign-out', async (c) => {
    const principal = c.get('principal');
    if (principal) {
      await c.env.DB.prepare('UPDATE session SET revoked_at = ? WHERE id = ?')
        .bind(Date.now(), principal.sessionId)
        .run();
      await recordAudit(c.env.DB, {
        businessId: principal.businessId,
        actorStaffId: principal.staffId,
        action: 'staff.signed_out',
        targetType: 'session',
        targetId: principal.sessionId,
      });
    }
    c.header('Set-Cookie', clearSessionCookie(c.env.APP_ORIGIN));
    return c.json({ ok: true });
  });

  app.get('/api/staff', requireRole('owner', 'manager'), async (c) => {
    const principal = c.get('principal');
    if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

    const { results } = await c.env.DB.prepare(
      `SELECT id, name, role, disabled_at, created_at
         FROM staff
        WHERE business_id = ?
        ORDER BY created_at`,
    )
      .bind(principal.businessId)
      .all<{
        id: string;
        name: string;
        role: string;
        disabled_at: number | null;
        created_at: number;
      }>();

    return c.json({
      staff: results.map((row) => ({
        id: row.id,
        name: row.name,
        role: row.role,
        disabled: row.disabled_at !== null,
      })),
    });
  });

  app.post('/api/staff/invite', requireRole('owner'), async (c) => {
    const principal = c.get('principal');
    if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

    const parsed = inviteBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'Choose a role of manager or agent.' }, 400);
    }

    const id = crypto.randomUUID();
    const token = randomToken(32);
    const hash = await sha256Hex(token);
    const exp = Date.now() + 7 * 86_400_000;

    await c.env.DB.prepare(
      `INSERT INTO invite (id, business_id, role, location_id, services, token_hash, expires_at, created_by)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        principal.businessId,
        parsed.data.role,
        JSON.stringify(parsed.data.services),
        hash,
        exp,
        principal.staffId,
      )
      .run();

    await recordAudit(c.env.DB, {
      businessId: principal.businessId,
      actorStaffId: principal.staffId,
      action: 'staff.invited',
      targetType: 'invite',
      targetId: id,
      metadata: { role: parsed.data.role },
    });

    return c.json({ token, link: `/invite/${token}`, expiresAt: exp }, 201);
  });

  app.get('/api/analytics/summary', requireRole('owner', 'manager'), async (c) => {
    const principal = c.get('principal');
    if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

    const row = await c.env.DB.prepare(
      `SELECT
         COUNT(*) AS finished,
         SUM(CASE WHEN state = 'served' THEN 1 ELSE 0 END) AS served,
         SUM(CASE WHEN state = 'no_show' THEN 1 ELSE 0 END) AS no_shows,
         SUM(CASE WHEN state = 'left' THEN 1 ELSE 0 END) AS leaves,
         SUM(CASE WHEN state = 'transferred' THEN 1 ELSE 0 END) AS transfers
       FROM ticket
       WHERE business_id = ?`,
    )
      .bind(principal.businessId)
      .first<{
        finished: number;
        served: number | null;
        no_shows: number | null;
        leaves: number | null;
        transfers: number | null;
      }>();

    return c.json({
      finished: row?.finished ?? 0,
      served: row?.served ?? 0,
      noShows: row?.no_shows ?? 0,
      leaves: row?.leaves ?? 0,
      transfers: row?.transfers ?? 0,
    });
  });

  app.notFound((c) => c.json({ error: 'No such route.' }, 404));
  app.onError((error, c) => {
    // The message can hold a person's text, so it never reaches the client.
    console.error('unhandled', c.get('requestId'), error instanceof Error ? error.name : 'unknown');
    return c.json({ error: 'Something went wrong on our side. Try again.' }, 500);
  });

  return app;
}

export { sessionCookieName };
