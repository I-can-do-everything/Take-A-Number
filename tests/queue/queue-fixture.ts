import { env, SELF } from 'cloudflare:test';
import { ORIGIN, postJson, type Seeded, seedBusiness } from '../helpers';

export interface Fixture extends Seeded {
  locationId: string;
  serviceId: string;
  counterId: string;
  joinCode: string;
}

export interface ExtraService {
  serviceId: string;
  counterId: string;
}

export function registry(): DurableObjectNamespace {
  return (env as unknown as { LOCATION: DurableObjectNamespace }).LOCATION;
}

async function insertService(
  businessId: string,
  locationId: string,
  options: {
    name: string;
    prefix: string;
    slug: string;
    active: boolean;
    capacity?: number | null;
    counterName: string;
    open: boolean;
    position: number;
  },
): Promise<ExtraService> {
  const serviceId = crypto.randomUUID();
  const counterId = crypto.randomUUID();
  const now = Date.now();

  await env.DB.prepare(
    `INSERT INTO service (id, business_id, location_id, name, slug, prefix, active, capacity_per_day, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      serviceId,
      businessId,
      locationId,
      options.name,
      options.slug,
      options.prefix,
      options.active ? 1 : 0,
      options.capacity ?? null,
      now,
    )
    .run();

  await env.DB.prepare(
    `INSERT INTO counter (id, business_id, location_id, name, open, position, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      counterId,
      businessId,
      locationId,
      options.counterName,
      options.open ? 1 : 0,
      options.position,
      now,
    )
    .run();

  await env.DB.prepare('INSERT INTO counter_service (counter_id, service_id) VALUES (?, ?)')
    .bind(counterId, serviceId)
    .run();

  return { serviceId, counterId };
}

export async function seedLocation(
  role: 'owner' | 'manager' | 'agent' = 'agent',
  options: { open?: boolean; active?: boolean; capacity?: number | null; assign?: boolean } = {},
): Promise<Fixture> {
  const seeded = await seedBusiness('Barrow Street', role);
  const locationId = crypto.randomUUID();
  const joinCode = `barrow-${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();

  await env.DB.prepare(
    `INSERT INTO location (id, business_id, name, time_zone, join_code, public_board, created_at)
     VALUES (?, ?, 'Barrow Street', 'UTC', ?, 0, ?)`,
  )
    .bind(locationId, seeded.businessId, joinCode, now)
    .run();

  const { serviceId, counterId } = await insertService(seeded.businessId, locationId, {
    name: 'Haircut',
    prefix: 'A',
    slug: 'haircut',
    active: options.active !== false,
    capacity: options.capacity ?? null,
    counterName: 'Chair 1',
    open: options.open !== false,
    position: 1,
  });

  if (options.assign !== false) {
    await env.DB.prepare('INSERT INTO staff_service (staff_id, service_id) VALUES (?, ?)')
      .bind(seeded.staffId, serviceId)
      .run();
  }

  return { ...seeded, locationId, serviceId, counterId, joinCode };
}

/** A second line at the same location, with a counter of its own. */
export async function addService(
  fixture: Fixture,
  prefix = 'C',
  name = 'Consultations',
): Promise<ExtraService> {
  return insertService(fixture.businessId, fixture.locationId, {
    name,
    prefix,
    slug: `${prefix.toLowerCase()}-${crypto.randomUUID().slice(0, 6)}`,
    active: true,
    counterName: `Chair ${prefix}`,
    open: true,
    position: 2,
  });
}

export function join(fixture: Fixture, extra: Record<string, unknown> = {}): Promise<Response> {
  return postJson(`/api/join/${fixture.joinCode}`, {
    deviceId: `device-${crypto.randomUUID()}`,
    ...extra,
  });
}

export function consoleView(fixture: Fixture, cookie = fixture.cookie): Promise<Response> {
  return SELF.fetch(`${ORIGIN}/api/q/${fixture.locationId}`, { headers: { Cookie: cookie } });
}

export function callNext(
  fixture: Fixture,
  options: { counterId?: string; serviceId?: string; cookie?: string } = {},
): Promise<Response> {
  return postJson(
    `/api/q/${fixture.locationId}/call-next`,
    {
      counterId: options.counterId ?? fixture.counterId,
      serviceId: options.serviceId ?? fixture.serviceId,
    },
    options.cookie ?? fixture.cookie,
  );
}

export function command(
  fixture: Fixture,
  body: Record<string, unknown>,
  cookie = fixture.cookie,
): Promise<Response> {
  return postJson(`/api/q/${fixture.locationId}/command`, body, cookie);
}
