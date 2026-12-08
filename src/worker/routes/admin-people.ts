import { Hono } from 'hono';
import { z } from 'zod';
import type { AppBindings, Role } from '../env';
import { recordAudit } from '../lib/audit';
import { requireRole } from '../middleware/auth';
import { locationInBusiness, serviceIdsInBusiness } from './admin-support';

const idSchema = z.string().min(1).max(64);
const roleSchema = z.enum(['owner', 'manager', 'agent']);

const roleBody = z.object({ role: roleSchema });
const servicesBody = z.object({ serviceIds: z.array(idSchema).max(50) });

const auditQuery = z.object({
  actor: idSchema.optional(),
  action: z.string().trim().max(60).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

interface StaffRow {
  id: string;
  name: string;
  role: Role;
  disabled_at: number | null;
  services: string | null;
}

async function staffInBusiness(
  db: D1Database,
  businessId: string,
  staffId: string,
): Promise<StaffRow | null> {
  return db
    .prepare(
      `SELECT st.id, st.name, st.role, st.disabled_at,
              (SELECT GROUP_CONCAT(ss.service_id) FROM staff_service ss WHERE ss.staff_id = st.id) AS services
         FROM staff st
        WHERE st.id = ? AND st.business_id = ?`,
    )
    .bind(staffId, businessId)
    .first<StaffRow>();
}

/** Owners who could still sign in. Removing the last one leaves nobody in charge. */
async function liveOwners(db: D1Database, businessId: string): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS owners FROM staff
        WHERE business_id = ? AND role = 'owner' AND disabled_at IS NULL`,
    )
    .bind(businessId)
    .first<{ owners: number }>();
  return row?.owners ?? 0;
}

function mapStaff(row: StaffRow) {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    disabled: row.disabled_at !== null,
    serviceIds: row.services === null || row.services === '' ? [] : row.services.split(','),
  };
}

/** One CSV field, quoted when it holds a comma, a quote or a line break. */
export function csvField(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export const adminPeopleRoutes = new Hono<AppBindings>();

/** The people in this business, what each may do, and the lines they work. */
adminPeopleRoutes.get('/admin/staff', requireRole('owner', 'manager'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const { results } = await c.env.DB.prepare(
    `SELECT st.id, st.name, st.role, st.disabled_at,
            (SELECT GROUP_CONCAT(ss.service_id) FROM staff_service ss WHERE ss.staff_id = st.id) AS services
       FROM staff st
      WHERE st.business_id = ?
      ORDER BY st.created_at`,
  )
    .bind(principal.businessId)
    .all<StaffRow>();

  const { results: services } = await c.env.DB.prepare(
    `SELECT s.id, s.name, l.name AS location_name
       FROM service s
       JOIN location l ON l.id = s.location_id
      WHERE s.business_id = ? AND l.archived_at IS NULL
      ORDER BY l.name, s.name`,
  )
    .bind(principal.businessId)
    .all<{ id: string; name: string; location_name: string }>();

  return c.json({
    staff: results.map(mapStaff),
    liveOwners: await liveOwners(c.env.DB, principal.businessId),
    services: services.map((row) => ({
      id: row.id,
      name: row.name,
      locationName: row.location_name,
    })),
  });
});

adminPeopleRoutes.post('/admin/staff/:staffId/role', requireRole('owner'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const parsed = roleBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Choose a role.' }, 400);

  const target = await staffInBusiness(c.env.DB, principal.businessId, c.req.param('staffId'));
  if (!target) return c.json({ error: 'No such person.' }, 404);

  if (
    target.role === 'owner' &&
    parsed.data.role !== 'owner' &&
    (await liveOwners(c.env.DB, principal.businessId)) <= 1
  ) {
    return c.json({ error: 'A business needs an owner. Make someone else an owner first.' }, 409);
  }

  await c.env.DB.prepare('UPDATE staff SET role = ? WHERE id = ? AND business_id = ?')
    .bind(parsed.data.role, target.id, principal.businessId)
    .run();

  await recordAudit(c.env.DB, {
    businessId: principal.businessId,
    actorStaffId: principal.staffId,
    action: 'staff.role_changed',
    targetType: 'staff',
    targetId: target.id,
    metadata: { from: target.role, to: parsed.data.role },
  });

  return c.json({ ok: true });
});

/** An agent works only the lines named here; a manager is never scoped this way. */
adminPeopleRoutes.post(
  '/admin/staff/:staffId/services',
  requireRole('owner', 'manager'),
  async (c) => {
    const principal = c.get('principal');
    if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

    const parsed = servicesBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Pick the lines this person works.' }, 400);

    const target = await staffInBusiness(c.env.DB, principal.businessId, c.req.param('staffId'));
    if (!target) return c.json({ error: 'No such person.' }, 404);

    const chosen = await serviceIdsInBusiness(
      c.env.DB,
      principal.businessId,
      parsed.data.serviceIds,
    );
    if (!chosen) return c.json({ error: 'Pick lines from this business.' }, 400);

    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM staff_service WHERE staff_id = ?').bind(target.id),
      ...chosen.map((serviceId) =>
        c.env.DB.prepare('INSERT INTO staff_service (staff_id, service_id) VALUES (?, ?)').bind(
          target.id,
          serviceId,
        ),
      ),
    ]);

    await recordAudit(c.env.DB, {
      businessId: principal.businessId,
      actorStaffId: principal.staffId,
      action: 'staff.services_updated',
      targetType: 'staff',
      targetId: target.id,
      metadata: { services: chosen.length },
    });

    return c.json({ ok: true });
  },
);

/**
 * Removing someone disables them rather than deleting the row, so the audit log
 * keeps naming a person, and every session they hold stops resolving at once.
 */
adminPeopleRoutes.post('/admin/staff/:staffId/remove', requireRole('owner'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const target = await staffInBusiness(c.env.DB, principal.businessId, c.req.param('staffId'));
  if (!target) return c.json({ error: 'No such person.' }, 404);

  if (
    target.role === 'owner' &&
    target.disabled_at === null &&
    (await liveOwners(c.env.DB, principal.businessId)) <= 1
  ) {
    return c.json({ error: 'A business needs an owner. Make someone else an owner first.' }, 409);
  }

  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare(
      'UPDATE staff SET disabled_at = ? WHERE id = ? AND business_id = ? AND disabled_at IS NULL',
    ).bind(now, target.id, principal.businessId),
    c.env.DB.prepare(
      'UPDATE session SET revoked_at = ? WHERE staff_id = ? AND revoked_at IS NULL',
    ).bind(now, target.id),
  ]);

  await recordAudit(c.env.DB, {
    businessId: principal.businessId,
    actorStaffId: principal.staffId,
    action: 'staff.removed',
    targetType: 'staff',
    targetId: target.id,
  });

  return c.json({ ok: true });
});

interface DisplayRow {
  id: string;
  name: string;
  created_at: number;
  last_seen_at: number | null;
}

/** The screens paired to one location, and when each was last heard from. */
adminPeopleRoutes.get(
  '/admin/locations/:locationId/displays',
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

    const { results } = await c.env.DB.prepare(
      `SELECT id, name, created_at, last_seen_at
         FROM display
        WHERE location_id = ? AND business_id = ? AND revoked_at IS NULL
        ORDER BY created_at`,
    )
      .bind(location.id, principal.businessId)
      .all<DisplayRow>();

    return c.json({
      displays: results.map((row) => ({
        id: row.id,
        name: row.name,
        pairedAt: row.created_at,
        lastSeenAt: row.last_seen_at,
      })),
    });
  },
);

/** An unpaired screen loses its board on its next poll, wherever it is. */
adminPeopleRoutes.post(
  '/admin/displays/:displayId/unpair',
  requireRole('owner', 'manager'),
  async (c) => {
    const principal = c.get('principal');
    if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

    const found = await c.env.DB.prepare(
      'SELECT id, location_id FROM display WHERE id = ? AND business_id = ? AND revoked_at IS NULL',
    )
      .bind(c.req.param('displayId'), principal.businessId)
      .first<{ id: string; location_id: string }>();
    if (!found) return c.json({ error: 'No such display.' }, 404);

    await c.env.DB.prepare('UPDATE display SET revoked_at = ? WHERE id = ? AND business_id = ?')
      .bind(Date.now(), found.id, principal.businessId)
      .run();

    await recordAudit(c.env.DB, {
      businessId: principal.businessId,
      actorStaffId: principal.staffId,
      action: 'display.unpaired',
      targetType: 'display',
      targetId: found.id,
      metadata: { locationId: found.location_id },
    });

    return c.json({ ok: true });
  },
);

interface AuditRow {
  id: string;
  actor_staff_id: string | null;
  actor_name: string | null;
  action: string;
  target_type: string;
  target_id: string;
  metadata: string;
  created_at: number;
}

/**
 * The log is append-only, so the only thing this can do is read it, newest
 * first, with the person's name rather than an id nobody can recognise.
 */
async function readAudit(
  db: D1Database,
  businessId: string,
  query: z.infer<typeof auditQuery>,
): Promise<AuditRow[]> {
  const clauses = ['a.business_id = ?'];
  const values: (string | number)[] = [businessId];

  if (query.actor !== undefined) {
    clauses.push('a.actor_staff_id = ?');
    values.push(query.actor);
  }
  if (query.action !== undefined && query.action !== '') {
    clauses.push("a.action LIKE '%' || ? || '%'");
    values.push(query.action);
  }

  const { results } = await db
    .prepare(
      `SELECT a.id, a.actor_staff_id, s.name AS actor_name, a.action,
              a.target_type, a.target_id, a.metadata, a.created_at
         FROM audit_log a
         LEFT JOIN staff s ON s.id = a.actor_staff_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY a.created_at DESC
        LIMIT ?`,
    )
    .bind(...values, query.limit)
    .all<AuditRow>();

  return results;
}

function auditQueryOf(c: {
  req: { query: (name: string) => string | undefined };
}): z.infer<typeof auditQuery> {
  const parsed = auditQuery.safeParse({
    actor: c.req.query('actor') || undefined,
    action: c.req.query('action') || undefined,
    limit: c.req.query('limit') ?? undefined,
  });
  return parsed.success ? parsed.data : { limit: 100 };
}

adminPeopleRoutes.get('/admin/audit', requireRole('owner', 'manager'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const rows = await readAudit(c.env.DB, principal.businessId, auditQueryOf(c));

  return c.json({
    entries: rows.map((row) => ({
      id: row.id,
      actorId: row.actor_staff_id,
      actorName: row.actor_name ?? 'Deleted person',
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      metadata: row.metadata,
      createdAt: row.created_at,
    })),
  });
});

/** The same rows as a file, because a log nobody can hand to an accountant is a souvenir. */
adminPeopleRoutes.get('/admin/audit.csv', requireRole('owner', 'manager'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const rows = await readAudit(c.env.DB, principal.businessId, auditQueryOf(c));
  const lines = [
    'created_at,actor,action,target_type,target_id,metadata',
    ...rows.map((row) =>
      [
        new Date(row.created_at).toISOString(),
        row.actor_name ?? '',
        row.action,
        row.target_type,
        row.target_id,
        row.metadata,
      ]
        .map((value) => csvField(value))
        .join(','),
    ),
  ];

  c.header('Content-Type', 'text/csv; charset=utf-8');
  c.header('Content-Disposition', 'attachment; filename="audit-log.csv"');
  c.header('Cache-Control', 'no-store');
  return c.body(`${lines.join('\n')}\n`);
});
