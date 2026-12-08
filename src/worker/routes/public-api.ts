import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import type { AppBindings } from '../env';
import { sha256Hex } from '../lib/crypto';
import { askObject } from '../queue/client';
import { loadLocationConfig } from '../queue/config';
import type { CommandReply, QueueSnapshot } from '../queue/protocol';
import { boardView } from '../queue/view';

/**
 * The versioned API is for one business's own systems, not for browsers. It is
 * the only part of `/api` that accepts a request without an Origin header,
 * because the caller is a server, and the only part that is not cookie based.
 */

const idSchema = z.string().min(1).max(64);

const ticketBody = z.object({
  serviceId: idSchema,
  firstName: z.string().trim().min(1).max(40).optional(),
});

const serviceBody = z.object({ serviceId: idSchema });

interface KeyRow {
  id: string;
  business_id: string;
  scope: 'read' | 'write';
}

function bearer(request: Request): string | null {
  const header = request.headers.get('Authorization') ?? '';
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length === 0 ? null : token;
}

function apiAuth(needs: 'read' | 'write'): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    const token = bearer(c.req.raw);
    if (!token) {
      return c.json({ error: 'Use an API key in the Authorization header.' }, 401);
    }

    const row = await c.env.DB.prepare(
      'SELECT id, business_id, scope FROM api_key WHERE key_hash = ? AND revoked_at IS NULL',
    )
      .bind(await sha256Hex(token))
      .first<KeyRow>();

    if (!row) return c.json({ error: 'That API key is not valid.' }, 401);
    if (needs === 'write' && row.scope !== 'write') {
      return c.json({ error: 'This key can read but not write.' }, 403);
    }

    const { success } = await c.env.WRITE_LIMIT.limit({ key: `api:${row.id}` });
    if (!success) return c.json({ error: 'That was a lot of requests. Wait a minute.' }, 429);

    await c.env.DB.prepare('UPDATE api_key SET last_used_at = ? WHERE id = ?')
      .bind(Date.now(), row.id)
      .run();

    c.set('api', { businessId: row.business_id, keyId: row.id, scope: row.scope });
    await next();
  };
}

/** The document a client reads before it writes its first line of code. */
export const openApiDocument = {
  openapi: '3.1.0',
  info: {
    title: 'Take a Number API',
    version: '1.0.0',
    description:
      'Read a location queue and add a walk-in. Authentication is a business API key in the Authorization header. Keys are made in the admin area and shown once.',
  },
  servers: [{ url: '/api/v1' }],
  security: [{ apiKey: [] }],
  paths: {
    '/locations': {
      get: {
        summary: 'List the locations of the business',
        responses: { '200': { description: 'The locations' } },
      },
    },
    '/locations/{locationId}/queue': {
      get: {
        summary: 'Read one location queue',
        parameters: [
          {
            name: 'locationId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        responses: {
          '200': { description: 'The live queue, without names' },
          '404': { description: 'No such location' },
        },
      },
    },
    '/locations/{locationId}/tickets': {
      post: {
        summary: 'Add a walk-in ticket',
        description: 'Needs a key with the write scope. The number is returned once.',
        parameters: [
          {
            name: 'locationId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['serviceId'],
                properties: {
                  serviceId: { type: 'string' },
                  firstName: { type: 'string', maxLength: 40 },
                },
              },
            },
          },
        },
        responses: {
          '201': { description: 'The new ticket number' },
          '409': { description: 'The line is paused, full or closed' },
        },
      },
    },
    '/locations/{locationId}/pause': {
      post: {
        summary: 'Pause one line',
        parameters: [
          {
            name: 'locationId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['serviceId'],
                properties: { serviceId: { type: 'string' } },
              },
            },
          },
        },
        responses: { '200': { description: 'Paused' } },
      },
    },
    '/locations/{locationId}/resume': {
      post: {
        summary: 'Resume one line',
        parameters: [
          {
            name: 'locationId',
            in: 'path',
            required: true,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['serviceId'],
                properties: { serviceId: { type: 'string' } },
              },
            },
          },
        },
        responses: { '200': { description: 'Resumed' } },
      },
    },
  },
  components: {
    securitySchemes: {
      apiKey: { type: 'http', scheme: 'bearer', description: 'A key from the admin area.' },
    },
  },
} as const;

export const publicApiRoutes = new Hono<AppBindings>();

/** The document is public: a schema is not a secret, and a client needs it first. */
publicApiRoutes.get('/openapi.json', (c) => {
  c.header('Cache-Control', 'public, max-age=300');
  return c.json(openApiDocument);
});

publicApiRoutes.get('/locations', apiAuth('read'), async (c) => {
  const api = c.get('api');
  if (!api) return c.json({ error: 'Use an API key in the Authorization header.' }, 401);

  const { results } = await c.env.DB.prepare(
    `SELECT id, name, time_zone, join_code
       FROM location
      WHERE business_id = ? AND archived_at IS NULL
      ORDER BY created_at`,
  )
    .bind(api.businessId)
    .all<{ id: string; name: string; time_zone: string; join_code: string }>();

  return c.json({
    locations: results.map((row) => ({
      id: row.id,
      name: row.name,
      timeZone: row.time_zone,
      joinCode: row.join_code,
    })),
  });
});

publicApiRoutes.get('/locations/:locationId/queue', apiAuth('read'), async (c) => {
  const api = c.get('api');
  if (!api) return c.json({ error: 'Use an API key in the Authorization header.' }, 401);

  const location = await loadLocationConfig(c.env.DB, c.req.param('locationId'));
  if (!location || location.businessId !== api.businessId) {
    return c.json({ error: 'No such location.' }, 404);
  }

  const snapshot = await askObject<QueueSnapshot>(c.env, location.config.locationId, {
    type: 'snapshot',
    config: location.config,
  });

  c.header('Cache-Control', 'no-store');
  return c.json({
    location: {
      id: location.config.locationId,
      name: location.name,
      timeZone: location.config.timeZone,
    },
    ...boardView(snapshot),
    // No first names, ever: an API key is not a person at the desk.
    services: location.config.services.map((service) => {
      const live = snapshot.services.find((row) => row.id === service.id);
      return {
        id: service.id,
        name: service.name,
        active: service.active,
        paused: live?.paused ?? false,
        waiting: snapshot.tickets.filter(
          (ticket) => ticket.serviceId === service.id && ticket.state === 'waiting',
        ).length,
      };
    }),
  });
});

publicApiRoutes.post('/locations/:locationId/tickets', apiAuth('write'), async (c) => {
  const api = c.get('api');
  if (!api) return c.json({ error: 'Use an API key in the Authorization header.' }, 401);

  const parsed = ticketBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'A serviceId is required.' }, 400);

  const location = await loadLocationConfig(c.env.DB, c.req.param('locationId'));
  if (!location || location.businessId !== api.businessId) {
    return c.json({ error: 'No such location.' }, 404);
  }

  const reply = await askObject<CommandReply>(c.env, location.config.locationId, {
    type: 'join',
    config: location.config,
    serviceId: parsed.data.serviceId,
    deviceId: null,
    firstName: parsed.data.firstName ?? null,
    source: 'walkin',
  });

  if (!reply.ok) return c.json({ error: reply.reason }, 409);

  const ticket = reply.view.tickets.find((row) => row.id === reply.ticketId);
  if (!ticket) return c.json({ error: 'Something went wrong on our side. Try again.' }, 500);

  return c.json({ ticket: { id: ticket.id, number: ticket.number, state: ticket.state } }, 201);
});

function pauseRoute(type: 'pause' | 'resume') {
  return async (c: Context<AppBindings>) => {
    const api = c.get('api');
    if (!api) return c.json({ error: 'Use an API key in the Authorization header.' }, 401);

    const parsed = serviceBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'A serviceId is required.' }, 400);

    const location = await loadLocationConfig(c.env.DB, c.req.param('locationId') ?? '');
    if (!location || location.businessId !== api.businessId) {
      return c.json({ error: 'No such location.' }, 404);
    }

    const reply = await askObject<CommandReply>(c.env, location.config.locationId, {
      type: 'command',
      config: location.config,
      actor: 'manager',
      scope: null,
      command: { type, serviceId: parsed.data.serviceId },
    });

    if (!reply.ok) return c.json({ error: reply.reason }, 409);
    return c.json({ ok: true });
  };
}

publicApiRoutes.post('/locations/:locationId/pause', apiAuth('write'), pauseRoute('pause'));
publicApiRoutes.post('/locations/:locationId/resume', apiAuth('write'), pauseRoute('resume'));
