import { type Context, Hono } from 'hono';
import { z } from 'zod';
import type { Ticket } from '../../core/queue';
import type { AppBindings, Env } from '../env';
import { ticketCookie } from '../lib/ticket-cookie';
import { signToken } from '../lib/tokens';
import { requireRole } from '../middleware/auth';
import { isSameOrigin } from '../middleware/origin';
import { archiveFinished } from '../queue/archive';
import { askObject, encodeJson } from '../queue/client';
import {
  assignedServices,
  type LoadedLocation,
  loadLocationConfig,
  locationByJoinCode,
} from '../queue/config';
import type { CommandReply, LocationConfig, QueueRequest, QueueSnapshot } from '../queue/protocol';
import { type QueueView, scopeSet, staffView } from '../queue/view';

const idSchema = z.string().min(1).max(64);

const callNextBody = z.object({ counterId: idSchema, serviceId: idSchema });

const commandBody = z.discriminatedUnion('type', [
  z.object({ type: z.literal('serve'), ticketId: idSchema, counterId: idSchema }),
  z.object({ type: z.literal('recall'), ticketId: idSchema, counterId: idSchema }),
  z.object({ type: z.literal('noShow'), ticketId: idSchema }),
  z.object({ type: z.literal('finish'), ticketId: idSchema }),
  z.object({ type: z.literal('remove'), ticketId: idSchema }),
  z.object({ type: z.literal('transfer'), ticketId: idSchema, targetServiceId: idSchema }),
  z.object({ type: z.literal('pause'), serviceId: idSchema }),
  z.object({ type: z.literal('resume'), serviceId: idSchema }),
  z.object({ type: z.literal('openCounter'), counterId: idSchema }),
  z.object({ type: z.literal('closeCounter'), counterId: idSchema }),
  z.object({
    type: z.literal('walkIn'),
    serviceId: idSchema,
    firstName: z.string().trim().min(1).max(40),
  }),
]);

const joinBody = z.object({
  serviceId: idSchema.optional(),
  firstName: z.string().trim().min(1).max(40).optional(),
  deviceId: z.string().min(16).max(64),
  source: z.enum(['qr', 'link', 'kiosk', 'walkin']).default('qr'),
});

/**
 * The object is reached only through this Worker. The URL is a placeholder the
 * object never reads: the body is the whole request.
 */
function ask(
  env: Env,
  locationId: string,
  payload: QueueRequest,
): Promise<QueueSnapshot | CommandReply> {
  return askObject<QueueSnapshot | CommandReply>(env, locationId, payload);
}

/** A snapshot carries the live list; a command reply says whether it happened. */
function isSnapshot(reply: QueueSnapshot | CommandReply): reply is QueueSnapshot {
  return 'tickets' in reply;
}

function refusalStatus(code: string): 403 | 404 | 409 {
  if (code === 'not_found') return 404;
  if (code === 'not_allowed') return 403;
  return 409;
}

function refusal(reply: CommandReply, view?: QueueView) {
  if (reply.ok) return null;

  const body: { error: string; queue?: QueueView } = { error: reply.reason };
  if (view) body.queue = view;
  return { status: refusalStatus(reply.code), body };
}

/**
 * The archive is best effort at the moment it happens: the ticket stays in the
 * object until the row is written, and the next action or the nightly sweep
 * tries again.
 */
async function archive(env: Env, config: LocationConfig): Promise<void> {
  try {
    await archiveFinished(env, config);
  } catch (error) {
    console.error('archive', config.locationId, error instanceof Error ? error.name : 'unknown');
  }
}

async function withinWriteLimit(limiter: RateLimit, key: string): Promise<boolean> {
  const { success } = await limiter.limit({ key });
  return success;
}

function ticketReply(ticket: Ticket, alreadyInLine: boolean) {
  return {
    ticket: {
      id: ticket.id,
      number: ticket.number,
      serviceId: ticket.serviceId,
      state: ticket.state,
    },
    alreadyInLine,
  };
}

/**
 * The token is the only thing that proves this device holds this ticket, so it
 * is set here and never returned in the body where a script could read it. A
 * kiosk is shared, so it gets no token at all.
 */
async function setTicketCookie(
  c: Context<AppBindings>,
  location: LoadedLocation,
  ticket: Ticket,
  kiosk: boolean,
): Promise<void> {
  if (kiosk) return;

  const now = Date.now();
  const token = await signToken(c.env.TICKET_KEY, {
    t: ticket.id,
    l: location.config.locationId,
    s: ticket.serviceId,
    n: ticket.number,
    iat: now,
    exp: now + 12 * 3_600_000,
  });

  c.header('Set-Cookie', ticketCookie(c.env.APP_ORIGIN, token), { append: true });
}

async function staffScope(
  db: D1Database,
  role: 'owner' | 'manager' | 'agent',
  staffId: string,
): Promise<string[] | null> {
  return role === 'agent' ? assignedServices(db, staffId) : null;
}

export const queueRoutes = new Hono<AppBindings>();

/** The locations this session may work, so the console knows where to point. */
queueRoutes.get('/locations', requireRole('owner', 'manager', 'agent'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const { results } = await c.env.DB.prepare(
    `SELECT id, name, join_code
       FROM location
      WHERE business_id = ? AND archived_at IS NULL
      ORDER BY created_at`,
  )
    .bind(principal.businessId)
    .all<{ id: string; name: string; join_code: string }>();

  return c.json({
    locations: results.map((row) => ({ id: row.id, name: row.name, joinCode: row.join_code })),
  });
});

/**
 * The console's read. An agent sees only the lines they are assigned to; a
 * manager or owner sees the location. Tenancy is checked against the session,
 * never against a location id in the request.
 */
queueRoutes.get('/q/:locationId', requireRole('owner', 'manager', 'agent'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const locationId = c.req.param('locationId');
  const location = await loadLocationConfig(c.env.DB, locationId);
  if (!location || location.businessId !== principal.businessId) {
    return c.json({ error: 'No such location.' }, 404);
  }

  const scope = await staffScope(c.env.DB, principal.role, principal.staffId);
  const reply = await ask(c.env, locationId, { type: 'snapshot', config: location.config });
  if (!isSnapshot(reply)) {
    return c.json({ error: 'Something went wrong on our side. Try again.' }, 500);
  }

  return c.json({
    location: {
      id: location.config.locationId,
      name: location.name,
      timeZone: location.config.timeZone,
    },
    ...staffView(reply, scopeSet(scope)),
  });
});

/** Calling the next person. Everything the engine refuses comes back as a reason. */
queueRoutes.post(
  '/q/:locationId/call-next',
  requireRole('owner', 'manager', 'agent'),
  async (c) => {
    const principal = c.get('principal');
    if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

    if (!(await withinWriteLimit(c.env.WRITE_LIMIT, principal.staffId))) {
      return c.json({ error: 'That was a lot of actions. Wait a minute.' }, 429);
    }

    const parsed = callNextBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Pick a counter and a line.' }, 400);

    const locationId = c.req.param('locationId');
    const location = await loadLocationConfig(c.env.DB, locationId);
    if (!location || location.businessId !== principal.businessId) {
      return c.json({ error: 'No such location.' }, 404);
    }

    const scope = await staffScope(c.env.DB, principal.role, principal.staffId);
    if (scope !== null && !scope.includes(parsed.data.serviceId)) {
      return c.json({ error: 'Your role cannot work this line.' }, 403);
    }

    const reply = await ask(c.env, locationId, {
      type: 'callNext',
      config: location.config,
      actor: principal.role,
      counterId: parsed.data.counterId,
      serviceId: parsed.data.serviceId,
    });

    if (isSnapshot(reply)) {
      return c.json({ error: 'Something went wrong on our side. Try again.' }, 500);
    }

    const view = staffView(reply.view, scopeSet(scope));
    const rejected = refusal(reply, view);
    if (rejected) return c.json(rejected.body, rejected.status);

    const called = reply.view.tickets.find((ticket) => ticket.id === reply.ticketId) ?? null;

    // Calling next can finish the ticket that was being served, so the archive
    // is written before the answer goes back rather than on a later request.
    await archive(c.env, location.config);

    return c.json({
      ok: true,
      called: called ? { id: called.id, number: called.number, serviceId: called.serviceId } : null,
      seq: reply.seq,
      queue: view,
    });
  },
);

/** Every other desk action, one body per command, all guarded by the engine. */
queueRoutes.post('/q/:locationId/command', requireRole('owner', 'manager', 'agent'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  if (!(await withinWriteLimit(c.env.WRITE_LIMIT, principal.staffId))) {
    return c.json({ error: 'That was a lot of actions. Wait a minute.' }, 429);
  }

  const parsed = commandBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'That action could not be read.' }, 400);

  const locationId = c.req.param('locationId');
  const location = await loadLocationConfig(c.env.DB, locationId);
  if (!location || location.businessId !== principal.businessId) {
    return c.json({ error: 'No such location.' }, 404);
  }

  const scope = await staffScope(c.env.DB, principal.role, principal.staffId);
  const reply = await ask(c.env, locationId, {
    type: 'command',
    config: location.config,
    actor: principal.role,
    scope,
    command: parsed.data,
  });

  if (isSnapshot(reply)) {
    return c.json({ error: 'Something went wrong on our side. Try again.' }, 500);
  }

  const view = staffView(reply.view, scopeSet(scope));
  const rejected = refusal(reply, view);
  if (rejected) return c.json(rejected.body, rejected.status);

  // Whether a counter is open is configuration, not live queue state: D1 is
  // where it lives, and the object is told after it has accepted the change so
  // a refused close leaves nothing behind.
  if (parsed.data.type === 'openCounter' || parsed.data.type === 'closeCounter') {
    await c.env.DB.prepare('UPDATE counter SET open = ? WHERE id = ? AND location_id = ?')
      .bind(parsed.data.type === 'openCounter' ? 1 : 0, parsed.data.counterId, locationId)
      .run();
  }

  await archive(c.env, location.config);

  // A walk-in has no phone, so the number has to come back to the desk, the
  // only place that can hand it over.
  const added =
    parsed.data.type === 'walkIn' && reply.ticketId
      ? (reply.view.tickets.find((ticket) => ticket.id === reply.ticketId) ?? null)
      : null;

  return c.json({
    ok: true,
    seq: reply.seq,
    queue: view,
    added: added ? { id: added.id, number: added.number } : null,
  });
});

/**
 * The staff socket. The upgrade is checked for its origin as well as its
 * session, because a WebSocket request carries cookies but is not covered by
 * SameSite the way a form post is.
 */
queueRoutes.get('/q/:locationId/socket', requireRole('owner', 'manager', 'agent'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
    return c.json({ error: 'This route needs a websocket.' }, 426);
  }

  if (!isSameOrigin(c.req.raw, c.env.APP_ORIGIN)) {
    return c.json({ error: 'Request refused: wrong origin.' }, 403);
  }

  const locationId = c.req.param('locationId');
  const location = await loadLocationConfig(c.env.DB, locationId);
  if (!location || location.businessId !== principal.businessId) {
    return c.json({ error: 'No such location.' }, 404);
  }

  const scope = await staffScope(c.env.DB, principal.role, principal.staffId);
  const stub = c.env.LOCATION.get(c.env.LOCATION.idFromName(locationId));

  return stub.fetch('https://queue.internal/socket', {
    headers: {
      Upgrade: 'websocket',
      'X-Queue-Config': encodeJson(location.config),
      'X-Queue-Scope': encodeJson({ services: scope }),
    },
  });
});

/**
 * The customer path. No session, so it is rate limited by address and by device,
 * and it can only reach a location through its public join code.
 */
queueRoutes.post('/join/:joinCode', async (c) => {
  const joinCode = c.req.param('joinCode').trim().toLowerCase();
  if (joinCode.length === 0 || joinCode.length > 60) {
    return c.json({ error: 'No such line.' }, 404);
  }

  const parsed = joinBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Check the details and try again.' }, 400);

  const address = c.req.header('CF-Connecting-IP') ?? 'local';
  const [byAddress, byDevice] = await Promise.all([
    c.env.JOIN_LIMIT.limit({ key: `ip:${address}` }),
    c.env.JOIN_LIMIT.limit({ key: `device:${parsed.data.deviceId}` }),
  ]);
  if (!byAddress.success || !byDevice.success) {
    return c.json({ error: 'You have joined this line recently. Try again in a minute.' }, 429);
  }

  const locationId = await locationByJoinCode(c.env.DB, joinCode);
  if (!locationId) return c.json({ error: 'No such line.' }, 404);

  const location = await loadLocationConfig(c.env.DB, locationId);
  if (!location) return c.json({ error: 'No such line.' }, 404);

  const requested = parsed.data.serviceId
    ? location.config.services.find((service) => service.id === parsed.data.serviceId)
    : undefined;
  if (parsed.data.serviceId && !requested) {
    return c.json({ error: 'No such service.' }, 404);
  }

  const open = location.config.services.filter((service) => service.active);

  if (requested && !requested.active) {
    return c.json({ error: 'This line is not taking numbers.' }, 409);
  }
  if (!requested) {
    if (open.length === 0) return c.json({ error: 'This line is not taking numbers.' }, 409);
    if (open.length > 1) return c.json({ error: 'Choose a service.' }, 400);
  }

  const chosen = requested ?? open[0];
  if (!chosen) return c.json({ error: 'This line is not taking numbers.' }, 409);

  // A kiosk is a tablet in a doorway, so it never records a name.
  const firstName = parsed.data.source === 'kiosk' ? null : (parsed.data.firstName ?? null);

  const reply = await ask(c.env, locationId, {
    type: 'join',
    config: location.config,
    serviceId: chosen.id,
    deviceId: parsed.data.deviceId,
    firstName,
    source: parsed.data.source,
  });

  if (isSnapshot(reply)) {
    return c.json({ error: 'Something went wrong on our side. Try again.' }, 500);
  }

  if (!reply.ok) {
    if (reply.code === 'already_in_line' && reply.ticketId) {
      const existing = reply.view.tickets.find((ticket) => ticket.id === reply.ticketId);
      if (existing) {
        await setTicketCookie(c, location, existing, parsed.data.source === 'kiosk');
        return c.json(ticketReply(existing, true));
      }
    }
    return c.json({ error: reply.reason }, refusalStatus(reply.code));
  }

  const ticket = reply.view.tickets.find((row) => row.id === reply.ticketId);
  if (!ticket) return c.json({ error: 'Something went wrong on our side. Try again.' }, 500);

  await setTicketCookie(c, location, ticket, parsed.data.source === 'kiosk');
  return c.json(ticketReply(ticket, false), 201);
});
