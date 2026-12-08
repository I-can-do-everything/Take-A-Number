import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { nextOpeningCopy } from '../../core/hours';
import { estimateCopy, waitEstimate } from '../../core/queue';
import type { AppBindings, Env } from '../env';
import { readTicketToken } from '../lib/ticket-cookie';
import { ticketTokenSchema, verifyToken } from '../lib/tokens';
import { isSameOrigin } from '../middleware/origin';
import { archiveFinished } from '../queue/archive';
import { askObject, encodeJson } from '../queue/client';
import { loadHoursPattern, loadLocationConfig, locationByJoinCode } from '../queue/config';
import type { QueueSnapshot, TicketReply } from '../queue/protocol';

interface Owner {
  ticketId: string;
  locationId: string;
}

/**
 * The token is checked before anything else looks at it, and it names both the
 * ticket and the location, so no id from the request can point the call at
 * someone else's ticket.
 */
async function ownerOf(env: Env, request: Request): Promise<Owner | null> {
  const token = readTicketToken(request);
  if (!token) return null;

  const payload = await verifyToken(env.TICKET_KEY, token, ticketTokenSchema);
  if (!payload || payload.exp < Date.now()) return null;

  return { ticketId: payload.t, locationId: payload.l };
}

/** A push endpoint is a URL the server will call, so it is held to https. */
const pushBody = z.object({
  endpoint: z
    .string()
    .max(500)
    .refine((value) => value.startsWith('https://'), 'An https endpoint is needed.'),
  keys: z.object({
    p256dh: z.string().min(20).max(200),
    auth: z.string().min(8).max(100),
  }),
});

export const ticketRoutes = new Hono<AppBindings>();

/**
 * What the join page needs, and nothing more: names, service ids, how many are
 * waiting in each line and an honest wait range. This is public by design and
 * carries no ticket, no staff name and no history.
 */
ticketRoutes.get('/join/:joinCode', async (c) => {
  const joinCode = c.req.param('joinCode').trim().toLowerCase();
  if (joinCode.length === 0 || joinCode.length > 60) {
    return c.json({ error: 'No such line.' }, 404);
  }

  const locationId = await locationByJoinCode(c.env.DB, joinCode);
  const location = locationId ? await loadLocationConfig(c.env.DB, locationId) : null;
  if (!location || !locationId) return c.json({ error: 'No such line.' }, 404);

  const snapshot = await askObject<QueueSnapshot>(c.env, locationId, {
    type: 'snapshot',
    config: location.config,
  });

  const { results: slugs } = await c.env.DB.prepare(
    'SELECT id, slug FROM service WHERE location_id = ?',
  )
    .bind(locationId)
    .all<{ id: string; slug: string }>();

  const services = location.config.services
    .filter((service) => service.active)
    .map((service) => {
      const waiting = snapshot.tickets.filter(
        (ticket) => ticket.serviceId === service.id && ticket.state === 'waiting',
      ).length;
      const openCounters = snapshot.counters.filter(
        (counter) => counter.open && counter.serviceIds.includes(service.id),
      ).length;
      const estimate = waitEstimate({
        durations: snapshot.durations,
        waitingBefore: waiting,
        openCounters,
      });
      // Pausing is live state, so it comes from the object, not the configuration.
      const live = snapshot.services.find((row) => row.id === service.id);

      return {
        id: service.id,
        name: service.name,
        slug: slugs.find((row) => row.id === service.id)?.slug ?? service.id,
        paused: live?.paused ?? false,
        waiting,
        waitCopy: estimateCopy(estimate),
      };
    });

  // A closed door is only useful with the hour it opens, so the copy says when.
  const closedUntil = snapshot.locationOpen
    ? null
    : nextOpeningCopy(
        Date.now(),
        location.config.timeZone,
        await loadHoursPattern(c.env.DB, locationId, location.config.timeZone),
      );

  return c.json({
    location: { name: location.name, joinCode: location.joinCode },
    locationOpen: snapshot.locationOpen,
    closedUntil,
    services,
  });
});

/** The whole ticket, for the screen that shows it. */
ticketRoutes.get('/ticket', async (c) => {
  const who = await ownerOf(c.env, c.req.raw);
  if (!who) return c.json({ error: 'Join a line first.' }, 401);

  const location = await loadLocationConfig(c.env.DB, who.locationId);
  if (!location) return c.json({ error: 'That ticket has ended.' }, 410);

  const reply = await askObject<TicketReply>(c.env, who.locationId, {
    type: 'ticket',
    config: location.config,
    ticketId: who.ticketId,
  });

  if (!reply.view) return c.json({ error: 'That ticket has ended.' }, 410);

  return c.json({
    view: reply.view,
    location: { name: location.name, joinCode: location.joinCode },
  });
});

/** The two things a customer may say, plus the way out. */
async function change(c: Context<AppBindings>, type: 'markLate' | 'undoLate' | 'leave') {
  const who = await ownerOf(c.env, c.req.raw);
  if (!who) return c.json({ error: 'Join a line first.' }, 401);

  const location = await loadLocationConfig(c.env.DB, who.locationId);
  if (!location) return c.json({ error: 'That ticket has ended.' }, 410);

  const reply = await askObject<TicketReply>(c.env, who.locationId, {
    type: 'customerCommand',
    config: location.config,
    ticketId: who.ticketId,
    command: { type },
  });

  if (!reply.ok) {
    return c.json({ error: reply.reason ?? 'That did not work. Try again.' }, 409);
  }

  // Leaving ends a ticket, so the archive is written before the answer.
  if (type === 'leave') {
    await archiveFinished(c.env, location.config).catch(() => undefined);
  }

  return c.json({ view: reply.view });
}

ticketRoutes.post('/ticket/late', (c) => change(c, 'markLate'));
ticketRoutes.post('/ticket/undo-late', (c) => change(c, 'undoLate'));
ticketRoutes.post('/ticket/leave', (c) => change(c, 'leave'));

/** The key a browser needs before it can subscribe. It is public by definition. */
ticketRoutes.get('/ticket/push', (c) => c.json({ key: c.env.VAPID_PUBLIC_KEY }));

/**
 * A subscription is stored against the ticket the cookie names, so a phone can
 * only arrange notifications for its own place in line.
 */
ticketRoutes.post('/ticket/push', async (c) => {
  const who = await ownerOf(c.env, c.req.raw);
  if (!who) return c.json({ error: 'Join a line first.' }, 401);

  const parsed = pushBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'That phone could not be read.' }, 400);

  const { success } = await c.env.JOIN_LIMIT.limit({ key: `push:${who.ticketId}` });
  if (!success) return c.json({ error: 'That was a lot of requests. Wait a minute.' }, 429);

  await c.env.DB.prepare(
    `INSERT INTO push_subscription (id, ticket_id, location_id, endpoint, p256dh, auth, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       ticket_id = excluded.ticket_id,
       location_id = excluded.location_id,
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       near_sent_at = NULL,
       called_sent_at = NULL,
       failed_at = NULL`,
  )
    .bind(
      crypto.randomUUID(),
      who.ticketId,
      who.locationId,
      parsed.data.endpoint,
      parsed.data.keys.p256dh,
      parsed.data.keys.auth,
      Date.now(),
    )
    .run();

  return c.json({ ok: true }, 201);
});

/**
 * The customer socket. Like the staff one it checks the origin as well as the
 * token, and the object sends this socket its own ticket and never the line.
 */
ticketRoutes.get('/ticket/socket', async (c) => {
  const who = await ownerOf(c.env, c.req.raw);
  if (!who) return c.json({ error: 'Join a line first.' }, 401);

  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
    return c.json({ error: 'This route needs a websocket.' }, 426);
  }

  if (!isSameOrigin(c.req.raw, c.env.APP_ORIGIN)) {
    return c.json({ error: 'Request refused: wrong origin.' }, 403);
  }

  const location = await loadLocationConfig(c.env.DB, who.locationId);
  if (!location) return c.json({ error: 'That ticket has ended.' }, 410);

  const stub = c.env.LOCATION.get(c.env.LOCATION.idFromName(who.locationId));

  return stub.fetch('https://queue.internal/socket', {
    headers: {
      Upgrade: 'websocket',
      'X-Queue-Config': encodeJson(location.config),
      'X-Queue-Scope': encodeJson({ services: null, ticket: who.ticketId }),
    },
  });
});
