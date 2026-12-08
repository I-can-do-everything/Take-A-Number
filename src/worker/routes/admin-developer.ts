import { Hono } from 'hono';
import { z } from 'zod';
import type { AppBindings } from '../env';
import { recordAudit } from '../lib/audit';
import { randomToken, sha256Hex } from '../lib/crypto';
import { requireRole } from '../middleware/auth';
import { queueTestDelivery, WEBHOOK_EVENTS } from '../webhooks/deliver';

const nameSchema = z.string().trim().min(1).max(80);

const keyBody = z.object({
  name: nameSchema,
  scope: z.enum(['read', 'write']),
});

const webhookBody = z.object({
  url: z
    .string()
    .trim()
    .max(500)
    .refine((value) => /^https?:\/\/\S+$/.test(value) && URL.canParse(value), {
      message: 'A webhook needs an http or https address.',
    }),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length),
});

interface KeyRow {
  id: string;
  name: string;
  prefix: string;
  scope: 'read' | 'write';
  created_at: number;
  last_used_at: number | null;
}

interface EndpointRow {
  id: string;
  url: string;
  events: string;
  active: number;
  failures: number;
  created_at: number;
}

interface DeliveryRow {
  id: string;
  event: string;
  status: string;
  response_status: number | null;
  attempt: number;
  created_at: number;
}

export const adminDeveloperRoutes = new Hono<AppBindings>();

/** A key is shown once, at the moment it is made, and only its hash is kept. */
adminDeveloperRoutes.get('/admin/api-keys', requireRole('owner'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const { results } = await c.env.DB.prepare(
    `SELECT id, name, prefix, scope, created_at, last_used_at
       FROM api_key
      WHERE business_id = ? AND revoked_at IS NULL
      ORDER BY created_at DESC`,
  )
    .bind(principal.businessId)
    .all<KeyRow>();

  return c.json({
    keys: results.map((row) => ({
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      scope: row.scope,
      createdAt: row.created_at,
      lastUsedAt: row.last_used_at,
    })),
  });
});

adminDeveloperRoutes.post('/admin/api-keys', requireRole('owner'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const parsed = keyBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Give the key a name and a scope.' }, 400);

  const secret = randomToken(32);
  const prefix = randomToken(6).replace(/[-_]/g, '').slice(0, 8);
  const key = `tan_${prefix}_${secret}`;
  const id = crypto.randomUUID();

  await c.env.DB.prepare(
    `INSERT INTO api_key (id, business_id, name, prefix, key_hash, scope, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      principal.businessId,
      parsed.data.name,
      prefix,
      await sha256Hex(key),
      parsed.data.scope,
      Date.now(),
    )
    .run();

  await recordAudit(c.env.DB, {
    businessId: principal.businessId,
    actorStaffId: principal.staffId,
    action: 'api_key.created',
    targetType: 'api_key',
    targetId: id,
    metadata: { scope: parsed.data.scope },
  });

  return c.json({ key, apiKey: { id, name: parsed.data.name, scope: parsed.data.scope } }, 201);
});

adminDeveloperRoutes.post('/admin/api-keys/:keyId/revoke', requireRole('owner'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const found = await c.env.DB.prepare(
    'SELECT id FROM api_key WHERE id = ? AND business_id = ? AND revoked_at IS NULL',
  )
    .bind(c.req.param('keyId'), principal.businessId)
    .first<{ id: string }>();
  if (!found) return c.json({ error: 'No such key.' }, 404);

  await c.env.DB.prepare('UPDATE api_key SET revoked_at = ? WHERE id = ? AND business_id = ?')
    .bind(Date.now(), found.id, principal.businessId)
    .run();

  await recordAudit(c.env.DB, {
    businessId: principal.businessId,
    actorStaffId: principal.staffId,
    action: 'api_key.revoked',
    targetType: 'api_key',
    targetId: found.id,
  });

  return c.json({ ok: true });
});

/** Endpoints and their last few attempts, so a silent integration is visible. */
adminDeveloperRoutes.get('/admin/webhooks', requireRole('owner'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const { results: endpoints } = await c.env.DB.prepare(
    `SELECT id, url, events, active, failures, created_at
       FROM webhook_endpoint
      WHERE business_id = ?
      ORDER BY created_at DESC`,
  )
    .bind(principal.businessId)
    .all<EndpointRow>();

  const { results: deliveries } = await c.env.DB.prepare(
    `SELECT d.id, d.endpoint_id, d.event, d.status, d.response_status, d.attempt, d.created_at
       FROM webhook_delivery d
       JOIN webhook_endpoint e ON e.id = d.endpoint_id
      WHERE e.business_id = ?
      ORDER BY d.created_at DESC
      LIMIT 60`,
  )
    .bind(principal.businessId)
    .all<DeliveryRow & { endpoint_id: string }>();

  return c.json({
    events: WEBHOOK_EVENTS,
    endpoints: endpoints.map((row) => {
      let events: string[] = [];
      try {
        const parsed: unknown = JSON.parse(row.events);
        if (Array.isArray(parsed)) {
          events = parsed.filter((event): event is string => typeof event === 'string');
        }
      } catch {
        events = [];
      }

      return {
        id: row.id,
        url: row.url,
        events,
        active: row.active === 1,
        failures: row.failures,
        createdAt: row.created_at,
        deliveries: deliveries
          .filter((delivery) => delivery.endpoint_id === row.id)
          .slice(0, 10)
          .map((delivery) => ({
            id: delivery.id,
            event: delivery.event,
            status: delivery.status,
            responseStatus: delivery.response_status,
            attempt: delivery.attempt,
            createdAt: delivery.created_at,
          })),
      };
    }),
  });
});

adminDeveloperRoutes.post('/admin/webhooks', requireRole('owner'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const parsed = webhookBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'A webhook needs an http address and at least one event.' }, 400);
  }

  const secret = randomToken(32);
  const id = crypto.randomUUID();

  await c.env.DB.prepare(
    `INSERT INTO webhook_endpoint (id, business_id, url, secret, events, active, failures, created_at)
     VALUES (?, ?, ?, ?, ?, 1, 0, ?)`,
  )
    .bind(
      id,
      principal.businessId,
      parsed.data.url,
      secret,
      JSON.stringify(parsed.data.events),
      Date.now(),
    )
    .run();

  await recordAudit(c.env.DB, {
    businessId: principal.businessId,
    actorStaffId: principal.staffId,
    action: 'webhook.created',
    targetType: 'webhook',
    targetId: id,
  });

  return c.json({ secret, webhook: { id } }, 201);
});

adminDeveloperRoutes.post('/admin/webhooks/:webhookId/revoke', requireRole('owner'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const found = await c.env.DB.prepare(
    'SELECT id FROM webhook_endpoint WHERE id = ? AND business_id = ? AND active = 1',
  )
    .bind(c.req.param('webhookId'), principal.businessId)
    .first<{ id: string }>();
  if (!found) return c.json({ error: 'No such webhook.' }, 404);

  await c.env.DB.prepare('UPDATE webhook_endpoint SET active = 0 WHERE id = ? AND business_id = ?')
    .bind(found.id, principal.businessId)
    .run();

  await recordAudit(c.env.DB, {
    businessId: principal.businessId,
    actorStaffId: principal.staffId,
    action: 'webhook.revoked',
    targetType: 'webhook',
    targetId: found.id,
  });

  return c.json({ ok: true });
});

adminDeveloperRoutes.post('/admin/webhooks/:webhookId/test', requireRole('owner'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const found = await c.env.DB.prepare(
    'SELECT id FROM webhook_endpoint WHERE id = ? AND business_id = ? AND active = 1',
  )
    .bind(c.req.param('webhookId'), principal.businessId)
    .first<{ id: string }>();
  if (!found) return c.json({ error: 'No such webhook.' }, 404);

  await queueTestDelivery(c.env, principal.businessId, found.id);
  return c.json({ ok: true });
});
