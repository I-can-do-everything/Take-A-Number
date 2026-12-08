import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/worker/lib/crypto';
import { migrate, ORIGIN, pepper, postJson, seedBusiness, wipe } from './helpers';
import { addService, type Fixture, seedLocation } from './queue/queue-fixture';

function get(path: string, cookie?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (cookie) headers.Cookie = cookie;
  return SELF.fetch(`${ORIGIN}${path}`, { headers });
}

interface Staff {
  id: string;
  name: string;
  role: string;
  disabled: boolean;
  serviceIds: string[];
}

async function staffList(fixture: Fixture): Promise<{ staff: Staff[]; liveOwners: number }> {
  const response = await get('/api/admin/staff', fixture.cookie);
  expect(response.status).toBe(200);
  return (await response.json()) as { staff: Staff[]; liveOwners: number };
}

/** The second person seedBusiness creates, who is always an agent. */
async function otherStaff(fixture: Fixture): Promise<string> {
  const row = await env.DB.prepare(
    `SELECT id FROM staff WHERE business_id = ? AND id != ? ORDER BY created_at LIMIT 1`,
  )
    .bind(fixture.businessId, fixture.staffId)
    .first<{ id: string }>();
  expect(row).not.toBeNull();
  return row?.id ?? '';
}

/** A live session for a staff member, as the sign-in route would have made it. */
async function sessionFor(fixture: Fixture, staffId: string): Promise<string> {
  const token = `token-${crypto.randomUUID()}`;
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO session (id, business_id, staff_id, token_hash, credential_version, created_at, expires_at, last_seen_at, restricted)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, 0)`,
  )
    .bind(
      crypto.randomUUID(),
      fixture.businessId,
      staffId,
      await sha256Hex(`${pepper()}:${token}`),
      now,
      now + 3_600_000,
      now,
    )
    .run();

  return `__Host-tan_session=${token}`;
}

beforeEach(async () => {
  await migrate();
  await wipe();
});

describe('the staff list', () => {
  it('shows each person with their role and lines', async () => {
    const fixture = await seedLocation('owner');

    const body = await staffList(fixture);
    expect(body.staff).toHaveLength(2);
    expect(body.staff[0]?.id).toBe(fixture.staffId);
    expect(body.staff[0]?.role).toBe('owner');
    expect(body.staff[0]?.serviceIds).toEqual([fixture.serviceId]);
    expect(body.liveOwners).toBe(1);
  });

  it('refuses an agent', async () => {
    const fixture = await seedLocation('agent');
    expect((await get('/api/admin/staff', fixture.cookie)).status).toBe(403);
  });
});

describe('changing a role', () => {
  it('promotes an agent to manager', async () => {
    const fixture = await seedLocation('owner');
    const target = await otherStaff(fixture);

    const saved = await postJson(
      `/api/admin/staff/${target}/role`,
      { role: 'manager' },
      fixture.cookie,
    );
    expect(saved.status).toBe(200);

    const body = await staffList(fixture);
    expect(body.staff.find((row) => row.id === target)?.role).toBe('manager');
  });

  it('refuses to leave the business with no owner', async () => {
    const fixture = await seedLocation('owner');

    const refused = await postJson(
      `/api/admin/staff/${fixture.staffId}/role`,
      { role: 'manager' },
      fixture.cookie,
    );
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe(
      'A business needs an owner. Make someone else an owner first.',
    );

    const removed = await postJson(
      `/api/admin/staff/${fixture.staffId}/remove`,
      {},
      fixture.cookie,
    );
    expect(removed.status).toBe(409);
  });

  it('lets an owner step down once someone else owns the business', async () => {
    const fixture = await seedLocation('owner');
    const target = await otherStaff(fixture);

    await postJson(`/api/admin/staff/${target}/role`, { role: 'owner' }, fixture.cookie);

    const saved = await postJson(
      `/api/admin/staff/${fixture.staffId}/role`,
      { role: 'manager' },
      fixture.cookie,
    );
    expect(saved.status).toBe(200);
  });

  it('refuses a manager and a stranger', async () => {
    const fixture = await seedLocation('owner');
    const manager = await seedBusiness('Maple Street', 'manager');
    const target = await otherStaff(fixture);

    const refused = await postJson(
      `/api/admin/staff/${target}/role`,
      { role: 'manager' },
      manager.cookie,
    );
    expect(refused.status).toBe(403);

    const stranger = await postJson(
      `/api/admin/staff/${target}/role`,
      { role: 'manager' },
      fixture.cookie.replace(/__Host-tan_session=.*/, `__Host-tan_session=nothing`),
    );
    expect(stranger.status).toBe(401);
  });
});

describe('assigning lines', () => {
  it('saves the lines an agent works and refuses a line from elsewhere', async () => {
    const fixture = await seedLocation('owner');
    const target = await otherStaff(fixture);
    const extra = await addService(fixture);
    const other = crypto.randomUUID();

    const saved = await postJson(
      `/api/admin/staff/${target}/services`,
      { serviceIds: [extra.serviceId] },
      fixture.cookie,
    );
    expect(saved.status).toBe(200);

    const body = await staffList(fixture);
    expect(body.staff.find((row) => row.id === target)?.serviceIds).toEqual([extra.serviceId]);

    const refused = await postJson(
      `/api/admin/staff/${target}/services`,
      { serviceIds: [other] },
      fixture.cookie,
    );
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toBe(
      'Pick lines from this business.',
    );
  });
});

describe('removing someone', () => {
  it('ends their session at once and keeps them in the list as removed', async () => {
    const fixture = await seedLocation('owner');
    const target = await otherStaff(fixture);
    const cookie = await sessionFor(fixture, target);

    expect((await get('/api/me', cookie)).status).toBe(200);

    const removed = await postJson(`/api/admin/staff/${target}/remove`, {}, fixture.cookie);
    expect(removed.status).toBe(200);

    expect((await get('/api/me', cookie)).status).toBe(401);

    const body = await staffList(fixture);
    const row = body.staff.find((person) => person.id === target);
    expect(row?.disabled).toBe(true);
    expect(body.liveOwners).toBe(1);
  });
});

interface Display {
  id: string;
  name: string;
  pairedAt: number;
  lastSeenAt: number | null;
}

describe('displays', () => {
  it('pairs a screen, lists it, and unpairs it', async () => {
    const fixture = await seedLocation('owner');

    const created = await postJson(
      '/api/displays',
      { locationId: fixture.locationId },
      fixture.cookie,
    );
    expect(created.status).toBe(201);
    const { code } = (await created.json()) as { code: string };

    const paired = await postJson('/api/display/pair', { code });
    expect(paired.status).toBe(201);

    const cookie = (paired.headers.get('Set-Cookie') ?? '').split(';')[0] ?? '';
    expect(cookie).not.toBe('');

    const board = await get('/api/display', cookie);
    expect(board.status).toBe(200);

    const listed = await get(`/api/admin/locations/${fixture.locationId}/displays`, fixture.cookie);
    expect(listed.status).toBe(200);
    const { displays } = (await listed.json()) as { displays: Display[] };
    expect(displays).toHaveLength(1);
    expect(displays[0]?.name).toBe('Wall display');

    const unpair = await postJson(
      `/api/admin/displays/${displays[0]?.id ?? ''}/unpair`,
      {},
      fixture.cookie,
    );
    expect(unpair.status).toBe(200);

    expect((await get('/api/display', cookie)).status).toBe(401);

    const after = (await (
      await get(`/api/admin/locations/${fixture.locationId}/displays`, fixture.cookie)
    ).json()) as { displays: Display[] };
    expect(after.displays).toHaveLength(0);
  });

  it('never shows a display from another business', async () => {
    const fixture = await seedLocation('owner');
    const stranger = await seedBusiness('Delta Road', 'owner');

    const listed = await get(
      `/api/admin/locations/${fixture.locationId}/displays`,
      stranger.cookie,
    );
    expect(listed.status).toBe(404);
  });
});

describe('the audit log', () => {
  it('names the person who made a change and filters by action', async () => {
    const fixture = await seedLocation('owner');

    await postJson(
      `/api/admin/locations/${fixture.locationId}/services`,
      {
        name: 'Consultations',
        prefix: 'C',
        noShowSeconds: 120,
        capacityPerDay: null,
        serviceSecondsOverride: null,
      },
      fixture.cookie,
    );

    const all = (await (await get('/api/admin/audit', fixture.cookie)).json()) as {
      entries: { action: string; actorName: string }[];
    };
    expect(all.entries).toHaveLength(1);
    expect(all.entries[0]?.action).toBe('service.created');
    expect(all.entries[0]?.actorName).toContain('owner');

    const filtered = (await (
      await get('/api/admin/audit?action=location', fixture.cookie)
    ).json()) as { entries: unknown[] };
    expect(filtered.entries).toHaveLength(0);

    const csv = await get('/api/admin/audit.csv', fixture.cookie);
    expect(csv.status).toBe(200);
    expect(csv.headers.get('Content-Type')).toContain('text/csv');
    const text = await csv.text();
    expect(text.split('\n')[0]).toBe('created_at,actor,action,target_type,target_id,metadata');
    expect(text).toContain('service.created');
  });
});
