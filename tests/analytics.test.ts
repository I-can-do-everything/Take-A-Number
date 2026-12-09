import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/worker/env';
import { runNightly } from '../src/worker/jobs/schedule';
import { migrate, ORIGIN, seedBusiness, wipe } from './helpers';
import { callNext, command, type Fixture, join, seedLocation } from './queue/queue-fixture';

function get(path: string, cookie?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (cookie) headers.Cookie = cookie;
  return SELF.fetch(`${ORIGIN}${path}`, { headers });
}

interface Report {
  window: { from: string; to: string; days: number; timeZone: string };
  totals: {
    finished: number;
    served: number;
    noShows: number;
    leaves: number;
    medianWaitSeconds: number | null;
  };
  wait: { buckets: { label: string; count: number }[]; p90Seconds: number | null };
  hours: { days: { day: string; counts: number[] }[]; peak: unknown };
  trend: { day: string; served: number }[];
  counters: { name: string; served: number; medianServiceSeconds: number | null }[];
  empty: boolean;
}

async function served(fixture: Fixture): Promise<string> {
  await join(fixture);
  const called = (await (await callNext(fixture)).json()) as { called: { id: string } };
  const ticketId = called.called.id;

  await command(fixture, { type: 'serve', ticketId, counterId: fixture.counterId });
  await command(fixture, { type: 'finish', ticketId });
  return ticketId;
}

async function report(fixture: Fixture, days = 7): Promise<{ report: Report; waitCopy: string }> {
  const response = await get(
    `/api/admin/analytics?locationId=${fixture.locationId}&days=${days}`,
    fixture.cookie,
  );
  expect(response.status).toBe(200);
  return (await response.json()) as { report: Report; waitCopy: string };
}

beforeEach(async () => {
  await migrate();
  await wipe();
});

describe('the analytics report', () => {
  it('counts a served ticket and writes it to D1 when it finishes', async () => {
    const fixture = await seedLocation('manager');
    await served(fixture);

    const row = await env.DB.prepare(
      'SELECT state, source, number, service_seconds FROM ticket WHERE location_id = ?',
    )
      .bind(fixture.locationId)
      .first<{ state: string; source: string; number: string; service_seconds: number | null }>();

    expect(row?.state).toBe('served');
    expect(row?.source).toBe('qr');
    expect(row?.number).toBe('A-001');

    const body = await report(fixture);
    expect(body.report.totals.finished).toBe(1);
    expect(body.report.totals.served).toBe(1);
    expect(body.report.totals.medianWaitSeconds).not.toBeNull();
    expect(body.report.counters[0]?.name).toBe('Chair 1');
    expect(body.report.counters[0]?.served).toBe(1);
    expect(body.report.trend).toHaveLength(7);
    expect(body.waitCopy).toMatch(
      /^Half of all customers (waited less than \d+ minutes?|were called within the minute)\.$/,
    );
  });

  it('says so when nothing has finished', async () => {
    const fixture = await seedLocation('manager');

    const body = await report(fixture);
    expect(body.report.empty).toBe(true);
    expect(body.waitCopy).toBe(
      'No finished tickets yet. Numbers appear here after the first day of service.',
    );
  });

  it('exports the same numbers as a file', async () => {
    const fixture = await seedLocation('manager');
    await served(fixture);

    const csv = await get(
      `/api/admin/analytics.csv?locationId=${fixture.locationId}&days=7`,
      fixture.cookie,
    );
    expect(csv.status).toBe(200);
    expect(csv.headers.get('Content-Type')).toContain('text/csv');

    const text = await csv.text();
    const lines = text.split('\n');
    expect(lines[0]).toBe('day,served,no_shows,leaves,no_show_rate,leave_rate');
    expect(text).toContain('counter,served,median_service_seconds');
    expect(lines.find((line) => line.startsWith('Chair 1,'))).toBeDefined();
  });

  it('refuses an agent and a location from another business', async () => {
    const fixture = await seedLocation('manager');
    const agent = await seedBusiness('Agent Co', 'agent');
    const stranger = await seedBusiness('Delta Road', 'owner');

    expect(
      (await get(`/api/admin/analytics?locationId=${fixture.locationId}`, agent.cookie)).status,
    ).toBe(403);

    expect(
      (await get(`/api/admin/analytics?locationId=${fixture.locationId}`, stranger.cookie)).status,
    ).toBe(404);
  });
});

describe('the nightly roll-up', () => {
  it('writes one row per service for the day before, and trims what has expired', async () => {
    const fixture = await seedLocation('manager');
    const now = Date.now();
    const yesterday = now - 86_400_000;

    const insert = (id: string, finished: number, issued: number, state: string) =>
      env.DB.prepare(
        `INSERT INTO ticket
           (id, business_id, location_id, service_id, number, number_int, counter_id, state,
            source, first_name, issued_at, called_at, served_at, finished_at,
            wait_seconds, service_seconds, transfer_to_ticket_id, late)
         VALUES (?, ?, ?, ?, 'A-001', 1, ?, ?, 'qr', NULL, ?, ?, ?, ?, 120, 600, NULL, 0)`,
      )
        .bind(
          id,
          fixture.businessId,
          fixture.locationId,
          fixture.serviceId,
          fixture.counterId,
          state,
          issued,
          issued + 120_000,
          issued + 120_000,
          finished,
        )
        .run();

    await insert('today', now - 3_600_000, now - 7_200_000, 'served');
    await insert('yesterday', yesterday, yesterday - 3_600_000, 'served');
    await insert('old', now - 3 * 365 * 86_400_000, now - 3 * 365 * 86_400_000, 'served');

    await runNightly(env as unknown as Env, now);

    const rolled = await env.DB.prepare(
      'SELECT issued, served, wait_p50, service_p50 FROM analytics_daily WHERE service_id = ?',
    )
      .bind(fixture.serviceId)
      .first<{ issued: number; served: number; wait_p50: number; service_p50: number }>();

    expect(rolled?.issued).toBe(1);
    expect(rolled?.served).toBe(1);
    expect(rolled?.wait_p50).toBe(120);
    expect(rolled?.service_p50).toBe(600);

    const old = await env.DB.prepare('SELECT id FROM ticket WHERE id = ?').bind('old').first();
    expect(old).toBeNull();
  });

  it('shows days that have aged out of the live tickets from the roll-up', async () => {
    const fixture = await seedLocation('manager');
    const now = Date.now();
    const yesterday = now - 86_400_000;

    await env.DB.prepare(
      `INSERT INTO ticket
         (id, business_id, location_id, service_id, number, number_int, counter_id, state,
          source, first_name, issued_at, called_at, served_at, finished_at,
          wait_seconds, service_seconds, transfer_to_ticket_id, late)
       VALUES (?, ?, ?, ?, 'A-001', 1, ?, 'served', 'qr', NULL, ?, ?, ?, ?, 120, 600, NULL, 0)`,
    )
      .bind(
        crypto.randomUUID(),
        fixture.businessId,
        fixture.locationId,
        fixture.serviceId,
        fixture.counterId,
        yesterday - 3_600_000,
        yesterday - 3_480_000,
        yesterday - 3_480_000,
        yesterday,
      )
      .run();

    await runNightly(env as unknown as Env, now);

    // Simulate the two-year retention having removed the live ticket.
    await env.DB.prepare('DELETE FROM ticket WHERE location_id = ?').bind(fixture.locationId).run();

    const body = await report(fixture);
    expect(body.report.empty).toBe(false);
    expect(body.report.totals.finished).toBe(1);
    expect(body.report.totals.served).toBe(1);
    expect(body.report.trend.some((row) => row.served === 1)).toBe(true);
  });

  it('puts a ticket on the day it finished, on the screen and in the roll-up', async () => {
    const fixture = await seedLocation('manager');
    const now = Date.now();
    const issued = now - 2 * 86_400_000;

    await env.DB.prepare(
      `INSERT INTO ticket
         (id, business_id, location_id, service_id, number, number_int, counter_id, state,
          source, first_name, issued_at, called_at, served_at, finished_at,
          wait_seconds, service_seconds, transfer_to_ticket_id, late)
       VALUES (?, ?, ?, ?, 'A-001', 1, ?, 'served', 'qr', NULL, ?, ?, ?, ?, 120, 600, NULL, 0)`,
    )
      .bind(
        crypto.randomUUID(),
        fixture.businessId,
        fixture.locationId,
        fixture.serviceId,
        fixture.counterId,
        issued,
        now - 3_600_000,
        now - 3_600_000,
        now,
      )
      .run();

    // The screen counts it once, today.
    const body = await report(fixture);
    expect(body.report.trend.find((row) => row.day === body.report.window.to)?.served).toBe(1);
    expect(body.report.trend.reduce((sum, row) => sum + row.served, 0)).toBe(1);

    // The roll-up files it under the same day, not the day it was issued.
    await runNightly(env as unknown as Env, now + 86_400_000);
    const { results } = await env.DB.prepare(
      'SELECT day, served, no_shows FROM analytics_daily WHERE service_id = ?',
    )
      .bind(fixture.serviceId)
      .all<{ day: string; served: number; no_shows: number }>();

    expect(results).toEqual([{ day: body.report.window.to, served: 1, no_shows: 0 }]);
  });
});
