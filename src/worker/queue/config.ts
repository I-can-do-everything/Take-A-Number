import { type DayException, type DayHours, type HoursPattern, isOpenAt } from '../../core/hours';
import type { CounterState } from '../../core/queue';
import { dayKey } from '../../core/queue';
import type { LocationConfig } from './protocol';

export interface LoadedLocation {
  businessId: string;
  name: string;
  joinCode: string;
  /** Whether anyone may open the board at `/{joinCode}/board`. */
  publicBoard: boolean;
  config: LocationConfig;
}

/**
 * The weekly pattern and the exceptions around today. An exception from last
 * year can never matter again, so the read is bounded by the local day.
 */
export async function loadHoursPattern(
  db: D1Database,
  locationId: string,
  timeZone: string,
  from = dayKey(Date.now() - 86_400_000, timeZone),
): Promise<HoursPattern> {
  const { results: days } = await db
    .prepare(
      'SELECT weekday, opens_at, closes_at FROM opening_hours WHERE location_id = ? ORDER BY weekday',
    )
    .bind(locationId)
    .all<{ weekday: number; opens_at: number; closes_at: number }>();

  const { results: exceptions } = await db
    .prepare(
      `SELECT date, closed, opens_at, closes_at
         FROM hours_exception
        WHERE location_id = ? AND date >= ?
        ORDER BY date`,
    )
    .bind(locationId, from)
    .all<{ date: string; closed: number; opens_at: number | null; closes_at: number | null }>();

  return {
    days: days.map(
      (row): DayHours => ({ weekday: row.weekday, opensAt: row.opens_at, closesAt: row.closes_at }),
    ),
    exceptions: exceptions.map(
      (row): DayException => ({
        date: row.date,
        closed: row.closed === 1,
        opensAt: row.opens_at,
        closesAt: row.closes_at,
      }),
    ),
  };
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
      `SELECT id, business_id, name, time_zone, join_code, public_board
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
      public_board: number;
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

  const hours = await loadHoursPattern(db, location.id, location.time_zone);

  return {
    businessId: location.business_id,
    name: location.name,
    joinCode: location.join_code,
    publicBoard: location.public_board === 1,
    config: {
      locationId: location.id,
      timeZone: location.time_zone,
      // Opening hours decide this, and a location that has not set any is open.
      locationOpen: isOpenAt(Date.now(), location.time_zone, hours),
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
