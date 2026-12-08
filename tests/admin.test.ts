import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { weekdayOf } from '../src/core/hours';
import { dayKey } from '../src/core/queue';
import { migrate, ORIGIN, postJson, seedBusiness, wipe } from './helpers';
import { addService, type Fixture, join, seedLocation } from './queue/queue-fixture';

interface Summary {
  id: string;
  name: string;
  address: string | null;
  timeZone: string;
  joinCode: string;
  services: number;
  counters: number;
  openNow: boolean;
}

interface HoursBody {
  timeZone: string;
  days: { weekday: number; opensAt: number; closesAt: number }[];
  exceptions: {
    date: string;
    closed: boolean;
    opensAt: number | null;
    closesAt: number | null;
  }[];
  openNow: boolean;
  closedUntil: string | null;
}

interface Detail {
  location: { id: string; name: string; address: string | null; joinCode: string };
  services: {
    id: string;
    name: string;
    prefix: string;
    active: boolean;
    noShowSeconds: number;
    capacityPerDay: number | null;
    serviceSecondsOverride: number | null;
  }[];
  counters: { id: string; name: string; open: boolean; serviceIds: string[] }[];
}

function get(path: string, cookie?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (cookie) headers.Cookie = cookie;
  return SELF.fetch(`${ORIGIN}${path}`, { headers });
}

function admin(fixture: Fixture, path: string, body: unknown): Promise<Response> {
  return postJson(`/api/admin${path}`, body, fixture.cookie);
}

async function detail(fixture: Fixture, locationId = fixture.locationId): Promise<Detail> {
  const response = await get(`/api/admin/locations/${locationId}`, fixture.cookie);
  expect(response.status).toBe(200);
  return (await response.json()) as Detail;
}

beforeEach(async () => {
  await migrate();
  await wipe();
});

describe('the admin location list', () => {
  it('lists the business locations with what each one holds', async () => {
    const fixture = await seedLocation('manager');

    const response = await get('/api/admin/locations', fixture.cookie);
    expect(response.status).toBe(200);

    const body = (await response.json()) as { locations: Summary[] };
    expect(body.locations).toHaveLength(1);
    expect(body.locations[0]?.id).toBe(fixture.locationId);
    expect(body.locations[0]?.joinCode).toBe(fixture.joinCode);
    expect(body.locations[0]?.services).toBe(1);
    expect(body.locations[0]?.counters).toBe(1);

    const shown = await detail(fixture);
    expect(shown.services[0]?.prefix).toBe('A');
    expect(shown.counters[0]?.open).toBe(true);
    expect(shown.counters[0]?.serviceIds).toEqual([fixture.serviceId]);
  });

  it('refuses an agent and a reader without a session', async () => {
    const fixture = await seedLocation('agent');

    const refused = await get('/api/admin/locations', fixture.cookie);
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toBe('Your role cannot do that.');

    expect((await get('/api/admin/locations')).status).toBe(401);
  });

  it('never shows or edits another business location', async () => {
    const fixture = await seedLocation('manager');
    const stranger = await seedBusiness('Delta', 'owner');

    const list = (await (await get('/api/admin/locations', stranger.cookie)).json()) as {
      locations: Summary[];
    };
    expect(list.locations).toHaveLength(0);

    expect((await get(`/api/admin/locations/${fixture.locationId}`, stranger.cookie)).status).toBe(
      404,
    );

    const updated = await postJson(
      `/api/admin/locations/${fixture.locationId}`,
      { name: 'Taken', address: null, timeZone: 'UTC' },
      stranger.cookie,
    );
    expect(updated.status).toBe(404);

    const counter = await postJson(
      `/api/admin/counters/${fixture.counterId}`,
      { name: 'Taken', open: false, serviceIds: [fixture.serviceId] },
      stranger.cookie,
    );
    expect(counter.status).toBe(404);
  });
});

describe('locations', () => {
  it('creates a location with its own join code', async () => {
    const fixture = await seedLocation('manager');

    const first = await admin(fixture, '/locations', {
      name: 'Dock Road',
      address: '2 Dock Road',
      timeZone: 'Europe/London',
    });
    expect(first.status).toBe(201);

    const second = await admin(fixture, '/locations', {
      name: 'Dock Road',
      timeZone: 'UTC',
    });
    expect(second.status).toBe(201);

    const list = (await (await get('/api/admin/locations', fixture.cookie)).json()) as {
      locations: Summary[];
    };
    const codes = list.locations.map((row) => row.joinCode);
    expect(codes).toContain('dock-road');
    expect(codes).toContain('dock-road-2');

    const added = list.locations.find((row) => row.joinCode === 'dock-road');
    expect(added?.address).toBe('2 Dock Road');
    expect(added?.timeZone).toBe('Europe/London');
    expect(added?.services).toBe(0);
  });

  it('refuses a time zone the runtime does not know', async () => {
    const fixture = await seedLocation('manager');

    const response = await admin(fixture, '/locations', {
      name: 'Nowhere',
      timeZone: 'Mars/Olympus',
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe(
      'That time zone is not one we know.',
    );
  });

  it('updates a location and retires the old join code', async () => {
    const fixture = await seedLocation('manager');

    const saved = await admin(fixture, `/locations/${fixture.locationId}`, {
      name: 'Barrow Street Annexe',
      address: '9 Barrow Street',
      timeZone: 'Europe/London',
    });
    expect(saved.status).toBe(200);

    const moved = await detail(fixture);
    expect(moved.location.name).toBe('Barrow Street Annexe');
    expect(moved.location.address).toBe('9 Barrow Street');

    const rotated = await admin(fixture, `/locations/${fixture.locationId}/join-code`, {});
    expect(rotated.status).toBe(200);
    const { joinCode } = (await rotated.json()) as { joinCode: string };
    expect(joinCode).not.toBe(fixture.joinCode);

    const after = await detail(fixture);
    expect(after.location.joinCode).toBe(joinCode);

    // The old poster is a dead end the moment the code changes.
    expect((await get(`/api/join/${fixture.joinCode}`)).status).toBe(404);
    expect((await get(`/api/join/${joinCode}`)).status).toBe(200);
  });
});

describe('services', () => {
  it('creates a service with its prefix and settings', async () => {
    const fixture = await seedLocation('manager');

    const response = await postJson(
      `/api/admin/locations/${fixture.locationId}/services`,
      {
        name: 'Consultations',
        prefix: 'c',
        noShowSeconds: 90,
        capacityPerDay: 12,
        serviceSecondsOverride: null,
      },
      fixture.cookie,
    );
    expect(response.status).toBe(201);

    const shown = await detail(fixture);
    const added = shown.services.find((row) => row.name === 'Consultations');
    expect(added?.prefix).toBe('C');
    expect(added?.active).toBe(true);
    expect(added?.noShowSeconds).toBe(90);
    expect(added?.capacityPerDay).toBe(12);
  });

  it('updates a service and refuses values out of range', async () => {
    const fixture = await seedLocation('manager');

    const saved = await postJson(
      `/api/admin/services/${fixture.serviceId}`,
      {
        name: 'Haircut and beard',
        prefix: 'H',
        active: false,
        noShowSeconds: 240,
        capacityPerDay: null,
        serviceSecondsOverride: 900,
      },
      fixture.cookie,
    );
    expect(saved.status).toBe(200);

    const shown = await detail(fixture);
    const service = shown.services.find((row) => row.id === fixture.serviceId);
    expect(service?.name).toBe('Haircut and beard');
    expect(service?.prefix).toBe('H');
    expect(service?.active).toBe(false);
    expect(service?.noShowSeconds).toBe(240);
    expect(service?.capacityPerDay).toBeNull();
    expect(service?.serviceSecondsOverride).toBe(900);

    for (const bad of [
      { prefix: 'ABC', noShowSeconds: 120, capacityPerDay: null, serviceSecondsOverride: null },
      { prefix: 'A', noShowSeconds: 59, capacityPerDay: null, serviceSecondsOverride: null },
      { prefix: 'A', noShowSeconds: 120, capacityPerDay: 0, serviceSecondsOverride: null },
    ]) {
      const refused = await postJson(
        `/api/admin/services/${fixture.serviceId}`,
        { name: 'Haircut', active: true, ...bad },
        fixture.cookie,
      );
      expect(refused.status).toBe(400);
    }
  });
});

describe('counters', () => {
  it('creates a counter and changes what it serves', async () => {
    const fixture = await seedLocation('manager');
    const consult = await addService(fixture);

    const created = await postJson(
      `/api/admin/locations/${fixture.locationId}/counters`,
      { name: 'Chair 2', serviceIds: [fixture.serviceId, consult.serviceId] },
      fixture.cookie,
    );
    expect(created.status).toBe(201);

    const shown = await detail(fixture);
    // The fixture already has two counters: its own and the one addService makes.
    expect(shown.counters).toHaveLength(3);
    const added = shown.counters.find((row) => row.name === 'Chair 2');
    expect(added?.open).toBe(false);
    expect(added?.serviceIds.sort()).toEqual([fixture.serviceId, consult.serviceId].sort());

    const updated = await postJson(
      `/api/admin/counters/${added?.id}`,
      { name: 'Chair 2', open: true, serviceIds: [consult.serviceId] },
      fixture.cookie,
    );
    expect(updated.status).toBe(200);

    const after = await detail(fixture);
    const chair = after.counters.find((row) => row.id === added?.id);
    expect(chair?.open).toBe(true);
    expect(chair?.serviceIds).toEqual([consult.serviceId]);
  });

  it('refuses a line from another location', async () => {
    const fixture = await seedLocation('manager');

    const created = await admin(fixture, '/locations', { name: 'Dock Road', timeZone: 'UTC' });
    const { location } = (await created.json()) as { location: { id: string } };
    await postJson(
      `/api/admin/locations/${location.id}/services`,
      {
        name: 'Consultations',
        prefix: 'C',
        noShowSeconds: 120,
        capacityPerDay: null,
        serviceSecondsOverride: null,
      },
      fixture.cookie,
    );
    const foreign = (await detail(fixture, location.id)).services[0]?.id ?? '';

    const response = await postJson(
      `/api/admin/locations/${fixture.locationId}/counters`,
      { name: 'Chair 9', serviceIds: [fixture.serviceId, foreign] },
      fixture.cookie,
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toBe(
      'Pick lines from this location.',
    );
  });

  it('refuses to close a counter while someone is called there', async () => {
    const fixture = await seedLocation('manager');
    const joined = (await (await join(fixture)).json()) as { ticket: { id: string } };

    await postJson(
      `/api/q/${fixture.locationId}/call-next`,
      { counterId: fixture.counterId, serviceId: fixture.serviceId },
      fixture.cookie,
    );

    const busy = await postJson(
      `/api/admin/counters/${fixture.counterId}`,
      { name: 'Chair 1', open: false, serviceIds: [fixture.serviceId] },
      fixture.cookie,
    );
    expect(busy.status).toBe(409);
    expect(((await busy.json()) as { error: string }).error).toBe(
      'Finish or transfer A-001 first.',
    );

    await postJson(
      `/api/q/${fixture.locationId}/command`,
      { type: 'noShow', ticketId: joined.ticket.id },
      fixture.cookie,
    );

    const closed = await postJson(
      `/api/admin/counters/${fixture.counterId}`,
      { name: 'Chair 1', open: false, serviceIds: [fixture.serviceId] },
      fixture.cookie,
    );
    expect(closed.status).toBe(200);
    expect((await detail(fixture)).counters[0]?.open).toBe(false);
  });
});

describe('opening hours', () => {
  it('saves a week and an exception, and reads them back', async () => {
    const fixture = await seedLocation('manager');

    // A single day that is not today, so the test does not depend on the hour.
    const today = weekdayOf(dayKey(Date.now(), 'UTC'));
    const other = (today + 2) % 7;

    const saved = await admin(fixture, `/locations/${fixture.locationId}/hours`, {
      days: [
        { weekday: other, opensAt: 540, closesAt: 1_020 },
        { weekday: (other + 1) % 7, opensAt: 600, closesAt: 1_080 },
      ],
      exceptions: [{ date: '2026-12-25', closed: true, opensAt: null, closesAt: null }],
    });
    expect(saved.status).toBe(200);

    const shown = (await (
      await get(`/api/admin/locations/${fixture.locationId}/hours`, fixture.cookie)
    ).json()) as HoursBody;

    expect(shown.timeZone).toBe('UTC');
    expect(shown.days).toHaveLength(2);
    expect(shown.days).toEqual(
      expect.arrayContaining([
        { weekday: other, opensAt: 540, closesAt: 1_020 },
        { weekday: (other + 1) % 7, opensAt: 600, closesAt: 1_080 },
      ]),
    );
    expect(shown.exceptions).toEqual([
      { date: '2026-12-25', closed: true, opensAt: null, closesAt: null },
    ]);

    expect(shown.openNow).toBe(false);
    expect(shown.closedUntil).toMatch(/^\d{1,2}:\d{2} (on \w+|today)$/);
  });

  it('refuses a week where a day ends before it starts', async () => {
    const fixture = await seedLocation('manager');

    for (const days of [
      [{ weekday: 1, opensAt: 1_020, closesAt: 540 }],
      [
        { weekday: 1, opensAt: 540, closesAt: 1_020 },
        { weekday: 1, opensAt: 600, closesAt: 700 },
      ],
      [{ weekday: 9, opensAt: 540, closesAt: 1_020 }],
    ]) {
      const refused = await admin(fixture, `/locations/${fixture.locationId}/hours`, {
        days,
        exceptions: [],
      });
      expect(refused.status).toBe(400);
    }
  });

  it('closes the door for the day and refuses a join', async () => {
    const fixture = await seedLocation('manager');
    const today = dayKey(Date.now(), 'UTC');

    const saved = await admin(fixture, `/locations/${fixture.locationId}/hours`, {
      days: [],
      exceptions: [{ date: today, closed: true, opensAt: null, closesAt: null }],
    });
    expect(saved.status).toBe(200);

    const list = (await (await get('/api/admin/locations', fixture.cookie)).json()) as {
      locations: Summary[];
    };
    expect(list.locations[0]?.openNow).toBe(false);

    const info = (await (await get(`/api/join/${fixture.joinCode}`)).json()) as {
      locationOpen: boolean;
    };
    expect(info.locationOpen).toBe(false);

    const refused = await join(fixture);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe('This location is closed.');
  });

  it('refuses hours from an agent', async () => {
    const fixture = await seedLocation('agent');

    const response = await admin(fixture, `/locations/${fixture.locationId}/hours`, {
      days: [],
      exceptions: [],
    });
    expect(response.status).toBe(403);
  });
});

describe('the overview', () => {
  it('shows today at a location and what is still missing', async () => {
    const fixture = await seedLocation('manager');
    await join(fixture);

    const body = (await (await get('/api/admin/overview', fixture.cookie)).json()) as {
      locations: {
        id: string;
        waiting: number;
        servedToday: number;
        openCounters: number;
        setup: { service: boolean; counter: boolean; hours: boolean };
      }[];
    };

    expect(body.locations).toHaveLength(1);
    expect(body.locations[0]?.waiting).toBe(1);
    expect(body.locations[0]?.servedToday).toBe(0);
    expect(body.locations[0]?.openCounters).toBe(1);
    expect(body.locations[0]?.setup.service).toBe(true);
    expect(body.locations[0]?.setup.counter).toBe(true);
    // The fixture has no hours yet, so the checklist says so.
    expect(body.locations[0]?.setup.hours).toBe(false);
  });
});

describe('the audit log', () => {
  it('records every admin change against the person who made it', async () => {
    const fixture = await seedLocation('manager');

    await admin(fixture, '/locations', { name: 'Dock Road', timeZone: 'UTC' });
    await admin(fixture, `/locations/${fixture.locationId}/join-code`, {});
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

    const { results } = await env.DB.prepare(
      `SELECT action, actor_staff_id FROM audit_log
        WHERE business_id = ? ORDER BY created_at`,
    )
      .bind(fixture.businessId)
      .all<{ action: string; actor_staff_id: string }>();

    expect(results.map((row) => row.action)).toEqual([
      'location.created',
      'location.join_code_regenerated',
      'service.created',
    ]);
    expect(results.every((row) => row.actor_staff_id === fixture.staffId)).toBe(true);
  });
});
