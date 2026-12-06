import { Hono } from 'hono';
import { z } from 'zod';
import { estimateCopy, type Ticket, waitEstimate } from '../../core/queue';
import type { AppBindings, Env } from '../env';
import { signToken } from '../lib/tokens';
import { requireRole } from '../middleware/auth';
import {
  assignedServices,
  type LoadedLocation,
  loadLocationConfig,
  locationByJoinCode,
} from '../queue/config';
import type { CommandReply, QueueRequest, QueueSnapshot } from '../queue/protocol';

const idSchema = z.string().min(1).max(64);

const callNextBody = z.object({ counterId: idSchema, serviceId: idSchema });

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
async function ask(
  env: Env,
  locationId: string,
  payload: QueueRequest,
): Promise<QueueSnapshot | CommandReply> {
  const stub = env.LOCATION.get(env.LOCATION.idFromName(locationId));
  const response = await stub.fetch('https://queue.internal/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!response.ok) throw new Error(`queue object answered ${response.status}`);
  return (await response.json()) as QueueSnapshot | CommandReply;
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

function estimateFor(snapshot: QueueSnapshot, serviceId: string, waitingBefore: number) {
  const openCounters = snapshot.counters.filter(
    (counter) => counter.open && counter.serviceIds.includes(serviceId),
  ).length;

  return waitEstimate({ durations: snapshot.durations, waitingBefore, openCounters });
}

function peopleAhead(
  snapshot: QueueSnapshot,
  ticket: { serviceId: string; issuedAt: number; numberInt: number },
): number {
  return snapshot.tickets.filter(
    (other) =>
      other.serviceId === ticket.serviceId &&
      other.state === 'waiting' &&
      (other.issuedAt < ticket.issuedAt ||
        (other.issuedAt === ticket.issuedAt && other.numberInt < ticket.numberInt)),
  ).length;
}

async function ticketPayload(
  env: Env,
  location: LoadedLocation,
  snapshot: QueueSnapshot,
  ticket: Ticket,
  alreadyInLine: boolean,
) {
  const ahead = peopleAhead(snapshot, ticket);
  const estimate = estimateFor(snapshot, ticket.serviceId, ahead);
  const now = Date.now();

  const token = await signToken(env.TICKET_KEY, {
    t: ticket.id,
    l: location.config.locationId,
    s: ticket.serviceId,
    n: ticket.number,
    iat: now,
    exp: now + 12 * 3_600_000,
  });

  return {
    ticket: {
      id: ticket.id,
      number: ticket.number,
      serviceId: ticket.serviceId,
      state: ticket.state,
      firstName: ticket.firstName,
    },
    position: ahead + 1,
    estimate,
    waitCopy: estimateCopy(estimate),
    seq: snapshot.seq,
    token,
    alreadyInLine,
  };
}

/** What a staff screen sees: names only where a person at the desk needs them. */
function staffView(snapshot: QueueSnapshot, inScope: Set<string> | null) {
  const visible = (serviceId: string) => inScope === null || inScope.has(serviceId);
  const tickets = snapshot.tickets.filter((ticket) => visible(ticket.serviceId));

  const services = snapshot.services
    .filter((service) => visible(service.id))
    .map((service) => {
      const waiting = tickets.filter(
        (ticket) => ticket.serviceId === service.id && ticket.state === 'waiting',
      ).length;
      const openCounters = snapshot.counters.filter(
        (counter) => counter.open && counter.serviceIds.includes(service.id),
      ).length;

      return {
        id: service.id,
        name: service.name,
        prefix: service.prefix,
        active: service.active,
        paused: service.paused,
        issuedToday: service.issuedToday,
        waiting,
        openCounters,
        wait: estimateFor(snapshot, service.id, waiting),
      };
    });

  const waiting = tickets
    .filter((ticket) => ticket.state === 'waiting')
    .sort((a, b) => a.issuedAt - b.issuedAt || a.numberInt - b.numberInt)
    .map((ticket) => ({
      id: ticket.id,
      number: ticket.number,
      serviceId: ticket.serviceId,
      firstName: ticket.firstName,
      issuedAt: ticket.issuedAt,
      late: ticket.late,
      position: peopleAhead(snapshot, ticket) + 1,
    }));

  const counters = snapshot.counters.map((counter) => {
    const held =
      tickets.find(
        (ticket) =>
          ticket.counterId === counter.id &&
          (ticket.state === 'called' || ticket.state === 'serving'),
      ) ?? null;

    return {
      id: counter.id,
      name: counter.name,
      open: counter.open,
      serviceIds: counter.serviceIds.filter((id) => visible(id)),
      ticket: held
        ? {
            id: held.id,
            number: held.number,
            serviceId: held.serviceId,
            state: held.state,
            firstName: held.firstName,
            calledAt: held.calledAt,
            servedAt: held.servedAt,
            recalls: held.recalls,
          }
        : null,
    };
  });

  return {
    seq: snapshot.seq,
    now: snapshot.now,
    day: snapshot.day,
    locationOpen: snapshot.locationOpen,
    services,
    counters,
    waiting,
  };
}

export const queueRoutes = new Hono<AppBindings>();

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

  let inScope: Set<string> | null = null;
  if (principal.role === 'agent') {
    inScope = new Set(await assignedServices(c.env.DB, principal.staffId));
  }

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
    ...staffView(reply, inScope),
  });
});

/** Calling the next person. Everything the engine refuses comes back as a reason. */
queueRoutes.post(
  '/q/:locationId/call-next',
  requireRole('owner', 'manager', 'agent'),
  async (c) => {
    const principal = c.get('principal');
    if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

    const parsed = callNextBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Pick a counter and a line.' }, 400);

    const locationId = c.req.param('locationId');
    const location = await loadLocationConfig(c.env.DB, locationId);
    if (!location || location.businessId !== principal.businessId) {
      return c.json({ error: 'No such location.' }, 404);
    }

    if (principal.role === 'agent') {
      const assigned = await assignedServices(c.env.DB, principal.staffId);
      if (!assigned.includes(parsed.data.serviceId)) {
        return c.json({ error: 'Your role cannot work this line.' }, 403);
      }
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
    if (!reply.ok) return c.json({ error: reply.reason }, refusalStatus(reply.code));

    const inScope =
      principal.role === 'agent'
        ? new Set(await assignedServices(c.env.DB, principal.staffId))
        : null;
    const called = reply.view.tickets.find((ticket) => ticket.id === reply.ticketId) ?? null;
    const held = called ? { number: called.number, serviceId: called.serviceId } : null;

    return c.json({
      ok: true,
      called: held,
      seq: reply.seq,
      queue: staffView(reply.view, inScope),
    });
  },
);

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
        return c.json(await ticketPayload(c.env, location, reply.view, existing, true));
      }
    }
    return c.json({ error: reply.reason }, refusalStatus(reply.code));
  }

  const ticket = reply.view.tickets.find((row) => row.id === reply.ticketId);
  if (!ticket) return c.json({ error: 'Something went wrong on our side. Try again.' }, 500);

  return c.json(await ticketPayload(c.env, location, reply.view, ticket, false), 201);
});
