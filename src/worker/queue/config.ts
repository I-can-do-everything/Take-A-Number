import type { CounterState } from '../../core/queue';
import type { LocationConfig } from './protocol';

export interface LoadedLocation {
  businessId: string;
  name: string;
  joinCode: string;
  config: LocationConfig;
}

/**
 * The object never reads D1. The Worker sends the configuration with every
 * command, so a paused service or a renamed counter is never a stale cache, and
 * tenancy is checked once, where the session already is.
 */
export async function loadLocationConfig(
  db: D1Database,
  locationId: string,
): Promise<LoadedLocation | null> {
  const location = await db
    .prepare(
      `SELECT id, business_id, name, time_zone, join_code
         FROM location
        WHERE id = ? AND archived_at IS NULL`,
    )
    .bind(locationId)
    .first<{
      id: string;
      business_id: string;
      name: string;
      time_zone: string;
      join_code: string;
    }>();

  if (!location) return null;

  const { results: services } = await db
    .prepare(
      `SELECT id, name, prefix, active, no_show_seconds, capacity_per_day
         FROM service
        WHERE location_id = ?
        ORDER BY name`,
    )
    .bind(locationId)
    .all<{
      id: string;
      name: string;
      prefix: string;
      active: number;
      no_show_seconds: number;
      capacity_per_day: number | null;
    }>();

  const { results: rows } = await db
    .prepare(
      `SELECT c.id, c.name, c.open, cs.service_id
         FROM counter c
         LEFT JOIN counter_service cs ON cs.counter_id = c.id
        WHERE c.location_id = ?
        ORDER BY c.position, c.name`,
    )
    .bind(locationId)
    .all<{ id: string; name: string; open: number; service_id: string | null }>();

  const counters = new Map<string, CounterState>();
  for (const row of rows) {
    const counter = counters.get(row.id) ?? {
      id: row.id,
      name: row.name,
      open: row.open === 1,
      serviceIds: [],
    };
    if (row.service_id !== null) counter.serviceIds.push(row.service_id);
    counters.set(row.id, counter);
  }

  return {
    businessId: location.business_id,
    name: location.name,
    joinCode: location.join_code,
    config: {
      locationId: location.id,
      timeZone: location.time_zone,
      // Opening hours are a later phase, so a location is open until they exist.
      locationOpen: true,
      services: services.map((row) => ({
        id: row.id,
        name: row.name,
        prefix: row.prefix,
        active: row.active === 1,
        noShowSeconds: row.no_show_seconds,
        capacityPerDay: row.capacity_per_day,
      })),
      counters: [...counters.values()],
    },
  };
}

export async function locationByJoinCode(db: D1Database, joinCode: string): Promise<string | null> {
  const row = await db
    .prepare('SELECT id FROM location WHERE join_code = ? AND archived_at IS NULL')
    .bind(joinCode)
    .first<{ id: string }>();
  return row?.id ?? null;
}

/** The services an agent is allowed to work, which is never all of them by default. */
export async function assignedServices(db: D1Database, staffId: string): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT service_id FROM staff_service WHERE staff_id = ?')
    .bind(staffId)
    .all<{ service_id: string }>();
  return results.map((row) => row.service_id);
}
