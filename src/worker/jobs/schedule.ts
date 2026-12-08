import { dayKey, quantile, zoneOffsetMs } from '../../core/queue';
import { startOfLocalDay } from '../analytics/report';
import type { Env } from '../env';
import { archiveFinished } from '../queue/archive';
import { loadLocationConfig } from '../queue/config';
import { deliverWebhooks } from '../webhooks/deliver';

/**
 * A finished ticket is archived from the request that finished it. The alarm
 * can also finish one (a no-show deadline) and a customer can leave without a
 * staff action, so a short sweep closes those gaps.
 */
export async function runFrequent(env: Env): Promise<void> {
  const { results } = await env.DB.prepare(
    'SELECT id FROM location WHERE archived_at IS NULL LIMIT 50',
  ).all<{ id: string }>();

  for (const row of results) {
    const location = await loadLocationConfig(env.DB, row.id);
    if (!location) continue;
    try {
      await archiveFinished(env, location.config);
    } catch (error) {
      console.error('archive', row.id, error instanceof Error ? error.name : 'unknown');
    }
  }

  try {
    await deliverWebhooks(env);
  } catch (error) {
    console.error('webhooks', error instanceof Error ? error.name : 'unknown');
  }
}

interface DayRow {
  service_id: string;
  state: 'served' | 'no_show' | 'left' | 'transferred';
  served_at: number | null;
  wait_seconds: number | null;
  service_seconds: number | null;
}

/**
 * The night's work: yesterday becomes one row per service, so the numbers
 * survive the two-year ticket retention, and the tables that keep every row
 * forever are trimmed to the retention the spec states.
 */
export async function runNightly(env: Env, now = Date.now()): Promise<void> {
  const { results: locations } = await env.DB.prepare(
    `SELECT id, business_id, time_zone FROM location WHERE archived_at IS NULL`,
  ).all<{ id: string; business_id: string; time_zone: string }>();

  for (const location of locations) {
    const yesterday = dayKey(now - 86_400_000, location.time_zone);
    const from = startOfLocalDay(yesterday, location.time_zone);
    const to = startOfLocalDay(dayKey(now, location.time_zone), location.time_zone);

    // A ticket belongs to the day it finished, which is the day the analytics
    // screen groups it under. Everything finished yesterday is in D1 by the
    // time this runs, so the roll-up is complete and not a snapshot of a day
    // that is still moving.
    const { results: rows } = await env.DB.prepare(
      `SELECT service_id, state, served_at, wait_seconds, service_seconds
         FROM ticket
        WHERE location_id = ? AND finished_at >= ? AND finished_at < ?`,
    )
      .bind(location.id, from, to)
      .all<DayRow>();

    if (rows.length === 0) continue;

    const byService = new Map<string, DayRow[]>();
    for (const row of rows) {
      const held = byService.get(row.service_id) ?? [];
      held.push(row);
      byService.set(row.service_id, held);
    }

    for (const [serviceId, serviceRows] of byService) {
      const waits = serviceRows.flatMap((row) =>
        row.wait_seconds === null ? [] : [row.wait_seconds],
      );
      const services = serviceRows.flatMap((row) =>
        row.service_seconds === null ? [] : [row.service_seconds],
      );

      const hours = new Map<number, number>();
      for (const row of serviceRows) {
        if (row.state !== 'served' || row.served_at === null) continue;
        const hour = new Date(
          row.served_at + zoneOffsetMs(row.served_at, location.time_zone),
        ).getUTCHours();
        hours.set(hour, (hours.get(hour) ?? 0) + 1);
      }

      let peakHour: number | null = null;
      for (const [hour, count] of hours) {
        if (peakHour === null || count > (hours.get(peakHour) ?? 0)) peakHour = hour;
      }

      const count = (state: DayRow['state']) =>
        serviceRows.filter((row) => row.state === state).length;

      // `issued` is the count of tickets whose day this is: every ticket that
      // finished that day, whatever day it was issued on.
      await env.DB.prepare(
        `INSERT INTO analytics_daily
           (business_id, location_id, service_id, day, issued, served, no_shows, leaves, transfers,
            wait_p50, wait_p90, service_p50, peak_hour)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(service_id, day) DO UPDATE SET
           issued = excluded.issued,
           served = excluded.served,
           no_shows = excluded.no_shows,
           leaves = excluded.leaves,
           transfers = excluded.transfers,
           wait_p50 = excluded.wait_p50,
           wait_p90 = excluded.wait_p90,
           service_p50 = excluded.service_p50,
           peak_hour = excluded.peak_hour`,
      )
        .bind(
          location.business_id,
          location.id,
          serviceId,
          yesterday,
          serviceRows.length,
          count('served'),
          count('no_show'),
          count('left'),
          count('transferred'),
          percentile(waits, 0.5),
          percentile(waits, 0.9),
          percentile(services, 0.5),
          peakHour,
        )
        .run();
    }
  }

  await env.DB.batch([
    env.DB.prepare('DELETE FROM ticket WHERE finished_at < ?').bind(now - 2 * 365 * 86_400_000),
    env.DB.prepare('DELETE FROM audit_log WHERE created_at < ?').bind(now - 365 * 86_400_000),
    env.DB.prepare('DELETE FROM webhook_delivery WHERE created_at < ?').bind(now - 30 * 86_400_000),
    env.DB.prepare('DELETE FROM session WHERE expires_at < ?').bind(now - 86_400_000),
  ]);
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(quantile(sorted, p));
}
