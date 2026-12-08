import { Hono } from 'hono';
import { dayKey } from '../../core/queue';
import { startOfLocalDay } from '../analytics/report';
import type { AppBindings } from '../env';
import { requireRole } from '../middleware/auth';
import { askObject } from '../queue/client';
import { loadHoursPattern, loadLocationConfig } from '../queue/config';
import type { QueueSnapshot } from '../queue/protocol';

interface LocationRow {
  id: string;
  name: string;
  time_zone: string;
  join_code: string;
}

/**
 * The first screen of the admin area: what each location is doing today, and
 * what is still missing before it can take a number. The live counts come from
 * the object, because a waiting list is not something D1 knows.
 */
export const adminOverviewRoutes = new Hono<AppBindings>();

adminOverviewRoutes.get('/admin/overview', requireRole('owner', 'manager'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const { results: locations } = await c.env.DB.prepare(
    `SELECT id, name, time_zone, join_code
       FROM location
      WHERE business_id = ? AND archived_at IS NULL
      ORDER BY created_at
      LIMIT 20`,
  )
    .bind(principal.businessId)
    .all<LocationRow>();

  const { results: counts } = await c.env.DB.prepare(
    `SELECT location_id,
            COUNT(*) AS counters,
            SUM(CASE WHEN open = 1 THEN 1 ELSE 0 END) AS open_counters
       FROM counter
      WHERE business_id = ?
      GROUP BY location_id`,
  )
    .bind(principal.businessId)
    .all<{ location_id: string; counters: number; open_counters: number | null }>();

  const { results: services } = await c.env.DB.prepare(
    `SELECT location_id, COUNT(*) AS services
       FROM service
      WHERE business_id = ?
      GROUP BY location_id`,
  )
    .bind(principal.businessId)
    .all<{ location_id: string; services: number }>();

  const now = Date.now();
  const rows = [];

  for (const location of locations) {
    const loaded = await loadLocationConfig(c.env.DB, location.id);
    const hours = await loadHoursPattern(c.env.DB, location.id, location.time_zone);
    const snapshot = loaded
      ? await askObject<QueueSnapshot>(c.env, location.id, {
          type: 'snapshot',
          config: loaded.config,
        })
      : null;

    const today = startOfLocalDay(dayKey(now, location.time_zone), location.time_zone);
    const served = await c.env.DB.prepare(
      `SELECT COUNT(*) AS served FROM ticket
        WHERE location_id = ? AND state = 'served' AND finished_at >= ?`,
    )
      .bind(location.id, today)
      .first<{ served: number }>();

    const counter = counts.find((row) => row.location_id === location.id);
    const service = services.find((row) => row.location_id === location.id);
    const openCounters = counter?.open_counters ?? 0;

    rows.push({
      id: location.id,
      name: location.name,
      joinCode: location.join_code,
      openNow: loaded?.config.locationOpen ?? true,
      waiting: snapshot?.tickets.filter((ticket) => ticket.state === 'waiting').length ?? 0,
      called: snapshot?.tickets.filter((ticket) => ticket.state === 'called').length ?? 0,
      servedToday: served?.served ?? 0,
      services: service?.services ?? 0,
      counters: counter?.counters ?? 0,
      openCounters,
      setup: {
        location: true,
        service: (service?.services ?? 0) > 0,
        counter: (counter?.counters ?? 0) > 0,
        openCounter: openCounters > 0,
        hours: hours.days.length > 0,
      },
    });
  }

  return c.json({ locations: rows });
});
