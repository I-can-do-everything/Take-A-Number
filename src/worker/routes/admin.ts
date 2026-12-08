import { Hono } from 'hono';
import { z } from 'zod';
import {
  type DayException,
  type DayHours,
  type HoursPattern,
  isOpenAt,
  nextOpeningCopy,
} from '../../core/hours';
import { dayKey } from '../../core/queue';
import { isTimeZone, slugify, uniqueSlug } from '../../core/setup';
import type { AppBindings } from '../env';
import { recordAudit } from '../lib/audit';
import { requireRole } from '../middleware/auth';
import { askObject } from '../queue/client';
import { loadHoursPattern, loadLocationConfig } from '../queue/config';
import type { CommandReply } from '../queue/protocol';

/**
 * Configuration is read from D1 by every queue request, so a change here takes
 * effect on the next action without telling the object. Tenancy comes from the
 * session: no route accepts a business id, and every query is filtered by it.
 */

const idSchema = z.string().min(1).max(64);
const nameSchema = z.string().trim().min(1).max(80);
const timeZoneSchema = z.string().trim().min(1).max(60);

const locationCreateBody = z.object({
  name: nameSchema,
  address: z.string().trim().max(200).optional(),
  timeZone: timeZoneSchema,
});

const locationUpdateBody = z.object({
  name: nameSchema,
  address: z.string().trim().max(200).nullable(),
  timeZone: timeZoneSchema,
});

const serviceBody = z.object({
  name: nameSchema,
  // A prefix is read from across a room, so it is one or two letters.
  prefix: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{1,2}$/)
    .transform((value) => value.toUpperCase()),
  noShowSeconds: z.number().int().min(60).max(600),
  capacityPerDay: z.number().int().min(1).max(100_000).nullable(),
  serviceSecondsOverride: z.number().int().min(30).max(36_000).nullable(),
});

const serviceUpdateBody = serviceBody.extend({ active: z.boolean() });

const counterBody = z.object({
  name: nameSchema,
  serviceIds: z.array(idSchema).min(1).max(20),
});

const counterUpdateBody = counterBody.extend({ open: z.boolean() });

const minuteSchema = z.number().int().min(0).max(1_440);

const hoursBody = z.object({
  days: z
    .array(
      z
        .object({
          weekday: z.number().int().min(0).max(6),
          opensAt: minuteSchema.max(1_439),
          closesAt: minuteSchema.min(1),
        })
        .refine((day) => day.closesAt > day.opensAt, {
          message: 'A day must end after it starts.',
        }),
    )
    .max(7)
    .refine((days) => new Set(days.map((day) => day.weekday)).size === days.length, {
      message: 'A weekday can only appear once.',
    }),
  exceptions: z
    .array(
      z
        .object({
          date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
          closed: z.boolean(),
          opensAt: minuteSchema.nullable(),
          closesAt: minuteSchema.nullable(),
        })
        .refine(
          (row) =>
            row.closed ||
            (row.opensAt !== null && row.closesAt !== null && row.closesAt > row.opensAt),
          { message: 'An open exception needs a start and a later end.' },
        ),
    )
    .max(120)
    .refine((rows) => new Set(rows.map((row) => row.date)).size === rows.length, {
      message: 'A date can only appear once.',
    }),
});

interface LocationRow {
  id: string;
  name: string;
  address: string | null;
  time_zone: string;
  join_code: string;
}

interface ServiceRow {
  id: string;
  name: string;
  slug: string;
  prefix: string;
  active: number;
  no_show_seconds: number;
  capacity_per_day: number | null;
  service_seconds_override: number | null;
}

interface CounterRow {
  id: string;
  name: string;
  open: number;
  position: number;
}

/** Every location's hours in two reads, so the list is not a query per row. */
async function hoursByLocation(
  db: D1Database,
  businessId: string,
): Promise<Map<string, HoursPattern>> {
  const { results: days } = await db
    .prepare(
      `SELECT h.location_id, h.weekday, h.opens_at, h.closes_at
         FROM opening_hours h
         JOIN location l ON l.id = h.location_id
        WHERE h.business_id = ? AND l.archived_at IS NULL`,
    )
    .bind(businessId)
    .all<{
      location_id: string;
      weekday: number;
      opens_at: number;
      closes_at: number;
    }>();

  const from = dayKey(Date.now() - 2 * 86_400_000, 'UTC');
  const { results: exceptions } = await db
    .prepare(
      `SELECT e.location_id, e.date, e.closed, e.opens_at, e.closes_at
         FROM hours_exception e
         JOIN location l ON l.id = e.location_id
        WHERE e.business_id = ? AND l.archived_at IS NULL AND e.date >= ?`,
    )
    .bind(businessId, from)
    .all<{
      location_id: string;
      date: string;
      closed: number;
      opens_at: number | null;
      closes_at: number | null;
    }>();

  const map = new Map<string, { days: DayHours[]; exceptions: DayException[] }>();
  const patternOf = (locationId: string): { days: DayHours[]; exceptions: DayException[] } => {
    const held = map.get(locationId) ?? { days: [], exceptions: [] };
    map.set(locationId, held);
    return held;
  };

  for (const row of days) {
    patternOf(row.location_id).days.push({
      weekday: row.weekday,
      opensAt: row.opens_at,
      closesAt: row.closes_at,
    });
  }
  for (const row of exceptions) {
    patternOf(row.location_id).exceptions.push({
      date: row.date,
      closed: row.closed === 1,
      opensAt: row.opens_at,
      closesAt: row.closes_at,
    });
  }

  return map;
}

function mapLocation(row: LocationRow) {
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    timeZone: row.time_zone,
    joinCode: row.join_code,
  };
}

function mapService(row: ServiceRow) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    prefix: row.prefix,
    active: row.active === 1,
    noShowSeconds: row.no_show_seconds,
    capacityPerDay: row.capacity_per_day,
    serviceSecondsOverride: row.service_seconds_override,
  };
}

async function locationInBusiness(
  db: D1Database,
  businessId: string,
  locationId: string,
): Promise<LocationRow | null> {
  return db
    .prepare(
      `SELECT id, name, address, time_zone, join_code
         FROM location
        WHERE id = ? AND business_id = ? AND archived_at IS NULL`,
    )
    .bind(locationId, businessId)
    .first<LocationRow>();
}

async function serviceInBusiness(
  db: D1Database,
  businessId: string,
  serviceId: string,
): Promise<{ id: string; location_id: string } | null> {
  return db
    .prepare(
      `SELECT s.id, s.location_id
         FROM service s
         JOIN location l ON l.id = s.location_id
        WHERE s.id = ? AND s.business_id = ? AND l.archived_at IS NULL`,
    )
    .bind(serviceId, businessId)
    .first<{ id: string; location_id: string }>();
}

async function counterInBusiness(
  db: D1Database,
  businessId: string,
  counterId: string,
): Promise<{ id: string; location_id: string } | null> {
  return db
    .prepare(
      `SELECT c.id, c.location_id
         FROM counter c
         JOIN location l ON l.id = c.location_id
        WHERE c.id = ? AND c.business_id = ? AND l.archived_at IS NULL`,
    )
    .bind(counterId, businessId)
    .first<{ id: string; location_id: string }>();
}

/** A counter may only serve lines at its own location. */
async function serviceIdsAt(
  db: D1Database,
  locationId: string,
  requested: string[],
): Promise<string[] | null> {
  const { results } = await db
    .prepare('SELECT id FROM service WHERE location_id = ?')
    .bind(locationId)
    .all<{ id: string }>();
  const known = new Set(results.map((row) => row.id));
  return requested.every((id) => known.has(id)) ? requested : null;
}

export const adminRoutes = new Hono<AppBindings>();

/** The locations this session may configure, with what each one holds. */
adminRoutes.get('/admin/locations', requireRole('owner', 'manager'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const { results } = await c.env.DB.prepare(
    `SELECT l.id, l.name, l.address, l.time_zone, l.join_code,
            (SELECT COUNT(*) FROM service s WHERE s.location_id = l.id) AS services,
            (SELECT COUNT(*) FROM counter c WHERE c.location_id = l.id) AS counters
       FROM location l
      WHERE l.business_id = ? AND l.archived_at IS NULL
      ORDER BY l.created_at`,
  )
    .bind(principal.businessId)
    .all<LocationRow & { services: number; counters: number }>();

  const hours = await hoursByLocation(c.env.DB, principal.businessId);
  const now = Date.now();

  return c.json({
    locations: results.map((row) => ({
      ...mapLocation(row),
      services: row.services,
      counters: row.counters,
      // Hours change nothing until a pattern exists, so this is honest either way.
      openNow: isOpenAt(now, row.time_zone, hours.get(row.id) ?? { days: [], exceptions: [] }),
    })),
  });
});

adminRoutes.post('/admin/locations', requireRole('owner', 'manager'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const { success } = await c.env.WRITE_LIMIT.limit({ key: principal.staffId });
  if (!success) return c.json({ error: 'That was a lot of actions. Wait a minute.' }, 429);

  const parsed = locationCreateBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Check the fields and try again.' }, 400);

  const body = parsed.data;
  if (!isTimeZone(body.timeZone)) {
    return c.json({ error: 'That time zone is not one we know.' }, 400);
  }

  const { results: codes } = await c.env.DB.prepare('SELECT join_code FROM location').all<{
    join_code: string;
  }>();

  const now = Date.now();
  const id = crypto.randomUUID();
  const joinCode = uniqueSlug(
    slugify(body.name),
    codes.map((row) => row.join_code),
  );

  await c.env.DB.prepare(
    `INSERT INTO location (id, business_id, name, address, time_zone, join_code, public_board, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
  )
    .bind(
      id,
      principal.businessId,
      body.name,
      body.address && body.address.length > 0 ? body.address : null,
      body.timeZone,
      joinCode,
      now,
    )
    .run();

  await recordAudit(c.env.DB, {
    businessId: principal.businessId,
    actorStaffId: principal.staffId,
    action: 'location.created',
    targetType: 'location',
    targetId: id,
    metadata: { joinCode },
  });

  return c.json({ location: { id, name: body.name, joinCode } }, 201);
});

adminRoutes.get('/admin/locations/:locationId', requireRole('owner', 'manager'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const location = await locationInBusiness(
    c.env.DB,
    principal.businessId,
    c.req.param('locationId'),
  );
  if (!location) return c.json({ error: 'No such location.' }, 404);

  const { results: services } = await c.env.DB.prepare(
    `SELECT id, name, slug, prefix, active, no_show_seconds, capacity_per_day,
            service_seconds_override
       FROM service
      WHERE location_id = ?
      ORDER BY name`,
  )
    .bind(location.id)
    .all<ServiceRow>();

  const { results: counterRows } = await c.env.DB.prepare(
    `SELECT id, name, open, position FROM counter WHERE location_id = ? ORDER BY position, name`,
  )
    .bind(location.id)
    .all<CounterRow>();

  const { results: links } = await c.env.DB.prepare(
    `SELECT cs.counter_id, cs.service_id
       FROM counter_service cs
       JOIN counter c ON c.id = cs.counter_id
      WHERE c.location_id = ?`,
  )
    .bind(location.id)
    .all<{ counter_id: string; service_id: string }>();

  const byCounter = new Map<string, string[]>();
  for (const link of links) {
    const held = byCounter.get(link.counter_id) ?? [];
    held.push(link.service_id);
    byCounter.set(link.counter_id, held);
  }

  return c.json({
    location: mapLocation(location),
    services: services.map(mapService),
    counters: counterRows.map((row) => ({
      id: row.id,
      name: row.name,
      open: row.open === 1,
      serviceIds: byCounter.get(row.id) ?? [],
    })),
  });
});

adminRoutes.post('/admin/locations/:locationId', requireRole('owner', 'manager'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const { success } = await c.env.WRITE_LIMIT.limit({ key: principal.staffId });
  if (!success) return c.json({ error: 'That was a lot of actions. Wait a minute.' }, 429);

  const parsed = locationUpdateBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Check the fields and try again.' }, 400);

  const location = await locationInBusiness(
    c.env.DB,
    principal.businessId,
    c.req.param('locationId'),
  );
  if (!location) return c.json({ error: 'No such location.' }, 404);

  const body = parsed.data;
  if (!isTimeZone(body.timeZone)) {
    return c.json({ error: 'That time zone is not one we know.' }, 400);
  }

  await c.env.DB.prepare(
    'UPDATE location SET name = ?, address = ?, time_zone = ? WHERE id = ? AND business_id = ?',
  )
    .bind(
      body.name,
      body.address && body.address.length > 0 ? body.address : null,
      body.timeZone,
      location.id,
      principal.businessId,
    )
    .run();

  await recordAudit(c.env.DB, {
    businessId: principal.businessId,
    actorStaffId: principal.staffId,
    action: 'location.updated',
    targetType: 'location',
    targetId: location.id,
  });

  return c.json({ ok: true });
});

/**
 * A new code is a new door: the old poster points at nothing, which is the
 * point of regenerating it.
 */
adminRoutes.post(
  '/admin/locations/:locationId/join-code',
  requireRole('owner', 'manager'),
  async (c) => {
    const principal = c.get('principal');
    if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

    const { success } = await c.env.WRITE_LIMIT.limit({ key: principal.staffId });
    if (!success) return c.json({ error: 'That was a lot of actions. Wait a minute.' }, 429);

    const location = await locationInBusiness(
      c.env.DB,
      principal.businessId,
      c.req.param('locationId'),
    );
    if (!location) return c.json({ error: 'No such location.' }, 404);

    const { results: codes } = await c.env.DB.prepare('SELECT join_code FROM location').all<{
      join_code: string;
    }>();

    const joinCode = uniqueSlug(
      slugify(location.name),
      codes.map((row) => row.join_code),
    );

    await c.env.DB.prepare('UPDATE location SET join_code = ? WHERE id = ? AND business_id = ?')
      .bind(joinCode, location.id, principal.businessId)
      .run();

    await recordAudit(c.env.DB, {
      businessId: principal.businessId,
      actorStaffId: principal.staffId,
      action: 'location.join_code_regenerated',
      targetType: 'location',
      targetId: location.id,
      metadata: { joinCode },
    });

    return c.json({ joinCode });
  },
);

adminRoutes.post(
  '/admin/locations/:locationId/services',
  requireRole('owner', 'manager'),
  async (c) => {
    const principal = c.get('principal');
    if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

    const { success } = await c.env.WRITE_LIMIT.limit({ key: principal.staffId });
    if (!success) return c.json({ error: 'That was a lot of actions. Wait a minute.' }, 429);

    const parsed = serviceBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: 'Check the name, the prefix and the number ranges, then try again.' },
        400,
      );
    }

    const location = await locationInBusiness(
      c.env.DB,
      principal.businessId,
      c.req.param('locationId'),
    );
    if (!location) return c.json({ error: 'No such location.' }, 404);

    const body = parsed.data;
    const { results: taken } = await c.env.DB.prepare(
      'SELECT slug FROM service WHERE location_id = ?',
    )
      .bind(location.id)
      .all<{ slug: string }>();

    const id = crypto.randomUUID();
    const slug = uniqueSlug(
      slugify(body.name),
      taken.map((row) => row.slug),
    );

    await c.env.DB.prepare(
      `INSERT INTO service (id, business_id, location_id, name, slug, prefix, active,
                            no_show_seconds, capacity_per_day, service_seconds_override, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        principal.businessId,
        location.id,
        body.name,
        slug,
        body.prefix,
        body.noShowSeconds,
        body.capacityPerDay,
        body.serviceSecondsOverride,
        Date.now(),
      )
      .run();

    await recordAudit(c.env.DB, {
      businessId: principal.businessId,
      actorStaffId: principal.staffId,
      action: 'service.created',
      targetType: 'service',
      targetId: id,
      metadata: { locationId: location.id, prefix: body.prefix },
    });

    return c.json({ service: { id, slug } }, 201);
  },
);

adminRoutes.post('/admin/services/:serviceId', requireRole('owner', 'manager'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const { success } = await c.env.WRITE_LIMIT.limit({ key: principal.staffId });
  if (!success) return c.json({ error: 'That was a lot of actions. Wait a minute.' }, 429);

  const parsed = serviceUpdateBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: 'Check the name, the prefix and the number ranges, then try again.' },
      400,
    );
  }

  const found = await serviceInBusiness(c.env.DB, principal.businessId, c.req.param('serviceId'));
  if (!found) return c.json({ error: 'No such service.' }, 404);

  const body = parsed.data;
  await c.env.DB.prepare(
    `UPDATE service
        SET name = ?, prefix = ?, active = ?, no_show_seconds = ?,
            capacity_per_day = ?, service_seconds_override = ?
      WHERE id = ? AND business_id = ?`,
  )
    .bind(
      body.name,
      body.prefix,
      body.active ? 1 : 0,
      body.noShowSeconds,
      body.capacityPerDay,
      body.serviceSecondsOverride,
      found.id,
      principal.businessId,
    )
    .run();

  await recordAudit(c.env.DB, {
    businessId: principal.businessId,
    actorStaffId: principal.staffId,
    action: 'service.updated',
    targetType: 'service',
    targetId: found.id,
    metadata: { active: body.active },
  });

  return c.json({ ok: true });
});

adminRoutes.post(
  '/admin/locations/:locationId/counters',
  requireRole('owner', 'manager'),
  async (c) => {
    const principal = c.get('principal');
    if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

    const { success } = await c.env.WRITE_LIMIT.limit({ key: principal.staffId });
    if (!success) return c.json({ error: 'That was a lot of actions. Wait a minute.' }, 429);

    const parsed = counterBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'Give the counter a name and pick at least one line.' }, 400);
    }

    const location = await locationInBusiness(
      c.env.DB,
      principal.businessId,
      c.req.param('locationId'),
    );
    if (!location) return c.json({ error: 'No such location.' }, 404);

    const serviceIds = await serviceIdsAt(c.env.DB, location.id, parsed.data.serviceIds);
    if (!serviceIds) return c.json({ error: 'Pick lines from this location.' }, 400);

    const row = await c.env.DB.prepare(
      'SELECT COALESCE(MAX(position), 0) + 1 AS next FROM counter WHERE location_id = ?',
    )
      .bind(location.id)
      .first<{ next: number }>();

    const id = crypto.randomUUID();
    const now = Date.now();

    const statements = [
      c.env.DB.prepare(
        `INSERT INTO counter (id, business_id, location_id, name, open, position, created_at)
         VALUES (?, ?, ?, ?, 0, ?, ?)`,
      ).bind(id, principal.businessId, location.id, parsed.data.name, row?.next ?? 1, now),
      ...serviceIds.map((serviceId) =>
        c.env.DB.prepare('INSERT INTO counter_service (counter_id, service_id) VALUES (?, ?)').bind(
          id,
          serviceId,
        ),
      ),
    ];
    await c.env.DB.batch(statements);

    await recordAudit(c.env.DB, {
      businessId: principal.businessId,
      actorStaffId: principal.staffId,
      action: 'counter.created',
      targetType: 'counter',
      targetId: id,
      metadata: { locationId: location.id },
    });

    return c.json({ counter: { id } }, 201);
  },
);

adminRoutes.post('/admin/counters/:counterId', requireRole('owner', 'manager'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const { success } = await c.env.WRITE_LIMIT.limit({ key: principal.staffId });
  if (!success) return c.json({ error: 'That was a lot of actions. Wait a minute.' }, 429);

  const parsed = counterUpdateBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'Give the counter a name and pick at least one line.' }, 400);
  }

  const found = await counterInBusiness(c.env.DB, principal.businessId, c.req.param('counterId'));
  if (!found) return c.json({ error: 'No such counter.' }, 404);

  const serviceIds = await serviceIdsAt(c.env.DB, found.location_id, parsed.data.serviceIds);
  if (!serviceIds) return c.json({ error: 'Pick lines from this location.' }, 400);

  // Closing is the one change the live queue has an opinion about, so the object
  // is asked first and D1 is only written once it agrees.
  if (!parsed.data.open) {
    const location = await loadLocationConfig(c.env.DB, found.location_id);
    if (!location) return c.json({ error: 'No such counter.' }, 404);

    const reply = await askObject<CommandReply>(c.env, found.location_id, {
      type: 'command',
      config: location.config,
      actor: principal.role,
      scope: null,
      command: { type: 'closeCounter', counterId: found.id },
    });

    if (!('view' in reply)) {
      return c.json({ error: 'Something went wrong on our side. Try again.' }, 500);
    }
    if (!reply.ok) return c.json({ error: reply.reason }, 409);
  }

  const statements = [
    c.env.DB.prepare('UPDATE counter SET name = ?, open = ? WHERE id = ? AND business_id = ?').bind(
      parsed.data.name,
      parsed.data.open ? 1 : 0,
      found.id,
      principal.businessId,
    ),
    c.env.DB.prepare('DELETE FROM counter_service WHERE counter_id = ?').bind(found.id),
    ...serviceIds.map((serviceId) =>
      c.env.DB.prepare('INSERT INTO counter_service (counter_id, service_id) VALUES (?, ?)').bind(
        found.id,
        serviceId,
      ),
    ),
  ];
  await c.env.DB.batch(statements);

  await recordAudit(c.env.DB, {
    businessId: principal.businessId,
    actorStaffId: principal.staffId,
    action: 'counter.updated',
    targetType: 'counter',
    targetId: found.id,
    metadata: { open: parsed.data.open },
  });

  return c.json({ ok: true });
});

/** The weekly pattern, the exceptions around today, and whether the door is open. */
adminRoutes.get(
  '/admin/locations/:locationId/hours',
  requireRole('owner', 'manager'),
  async (c) => {
    const principal = c.get('principal');
    if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

    const location = await locationInBusiness(
      c.env.DB,
      principal.businessId,
      c.req.param('locationId'),
    );
    if (!location) return c.json({ error: 'No such location.' }, 404);

    const pattern = await loadHoursPattern(c.env.DB, location.id, location.time_zone, '0000-01-01');
    const now = Date.now();
    const openNow = isOpenAt(now, location.time_zone, pattern);

    return c.json({
      timeZone: location.time_zone,
      days: pattern.days,
      exceptions: pattern.exceptions,
      openNow,
      closedUntil: openNow ? null : nextOpeningCopy(now, location.time_zone, pattern),
    });
  },
);

/**
 * The pattern is saved whole rather than a day at a time: a week with a hole in
 * it is a closed day, and a half-saved week would close the door by accident.
 */
adminRoutes.post(
  '/admin/locations/:locationId/hours',
  requireRole('owner', 'manager'),
  async (c) => {
    const principal = c.get('principal');
    if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

    const { success } = await c.env.WRITE_LIMIT.limit({ key: principal.staffId });
    if (!success) return c.json({ error: 'That was a lot of actions. Wait a minute.' }, 429);

    const parsed = hoursBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'Check the opening and closing times, then try again.' }, 400);
    }

    const location = await locationInBusiness(
      c.env.DB,
      principal.businessId,
      c.req.param('locationId'),
    );
    if (!location) return c.json({ error: 'No such location.' }, 404);

    const statements = [
      c.env.DB.prepare('DELETE FROM opening_hours WHERE location_id = ?').bind(location.id),
      c.env.DB.prepare('DELETE FROM hours_exception WHERE location_id = ?').bind(location.id),
      ...parsed.data.days.map((day) =>
        c.env.DB.prepare(
          `INSERT INTO opening_hours (id, business_id, location_id, weekday, opens_at, closes_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).bind(
          crypto.randomUUID(),
          principal.businessId,
          location.id,
          day.weekday,
          day.opensAt,
          day.closesAt,
        ),
      ),
      ...parsed.data.exceptions.map((row) =>
        c.env.DB.prepare(
          `INSERT INTO hours_exception (id, business_id, location_id, date, closed, opens_at, closes_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          crypto.randomUUID(),
          principal.businessId,
          location.id,
          row.date,
          row.closed ? 1 : 0,
          row.opensAt,
          row.closesAt,
        ),
      ),
    ];
    await c.env.DB.batch(statements);

    await recordAudit(c.env.DB, {
      businessId: principal.businessId,
      actorStaffId: principal.staffId,
      action: 'location.hours_updated',
      targetType: 'location',
      targetId: location.id,
      metadata: { days: parsed.data.days.length, exceptions: parsed.data.exceptions.length },
    });

    return c.json({ ok: true });
  },
);
