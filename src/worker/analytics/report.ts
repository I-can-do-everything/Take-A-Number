import { dayKey, quantile, zoneOffsetMs } from '../../core/queue';

/**
 * The four views the analytics screen shows, computed from one read of the
 * finished tickets. A month at one location is a few thousand rows, which is
 * cheaper to shape here than in four separate aggregate queries, and it keeps
 * the percentiles out of SQLite, which has no percentile function.
 */
export interface AnalyticsReport {
  window: { from: string; to: string; days: number; timeZone: string };
  totals: {
    finished: number;
    served: number;
    noShows: number;
    leaves: number;
    transfers: number;
    servedRate: number;
    noShowRate: number;
    leaveRate: number;
    medianWaitSeconds: number | null;
    medianServiceSeconds: number | null;
  };
  wait: {
    buckets: { label: string; count: number }[];
    medianSeconds: number | null;
    p90Seconds: number | null;
  };
  hours: {
    /** Seven rows, Monday first. */
    days: { day: string; counts: number[] }[];
    peak: { day: string; hour: number; count: number } | null;
  };
  trend: {
    day: string;
    served: number;
    noShows: number;
    leaves: number;
    noShowRate: number;
    leaveRate: number;
  }[];
  counters: { id: string; name: string; served: number; medianServiceSeconds: number | null }[];
  empty: boolean;
}

interface TicketRow {
  state: 'served' | 'no_show' | 'left' | 'transferred';
  counter_id: string | null;
  issued_at: number;
  served_at: number | null;
  finished_at: number;
  wait_seconds: number | null;
  service_seconds: number | null;
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Monday first, which is how a week is read on this side of the product. */
function mondayIndex(weekday: number): number {
  return (weekday + 6) % 7;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(quantile(sorted, 0.5));
}

function rate(part: number, whole: number): number {
  return whole === 0 ? 0 : part / whole;
}

/** The first moment of a local date, read from the zone offset on that date. */
export function startOfLocalDay(date: string, timeZone: string): number {
  const asUtc = Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
  );
  return asUtc - zoneOffsetMs(asUtc + 12 * 3_600_000, timeZone);
}

const WAIT_BUCKETS: { label: string; upTo: number }[] = [
  { label: 'Under 5 minutes', upTo: 5 * 60 },
  { label: '5 to 10 minutes', upTo: 10 * 60 },
  { label: '10 to 15 minutes', upTo: 15 * 60 },
  { label: '15 to 20 minutes', upTo: 20 * 60 },
  { label: '20 to 30 minutes', upTo: 30 * 60 },
  { label: '30 minutes or more', upTo: Number.POSITIVE_INFINITY },
];

export async function buildReport(
  db: D1Database,
  options: {
    businessId: string;
    locationId: string;
    timeZone: string;
    days: number;
    now?: number;
  },
): Promise<AnalyticsReport> {
  const now = options.now ?? Date.now();
  const to = dayKey(now, options.timeZone);
  const fromDate = dayKey(now - (options.days - 1) * 86_400_000, options.timeZone);
  const from = startOfLocalDay(fromDate, options.timeZone);

  // A ticket belongs to the day it finished. The nightly roll-up uses the
  // same rule, so a day on this screen is the day a day in the history is.
  const { results: rows } = await db
    .prepare(
      `SELECT state, counter_id, issued_at, served_at, finished_at, wait_seconds, service_seconds
         FROM ticket
        WHERE business_id = ? AND location_id = ? AND finished_at >= ?
        ORDER BY finished_at
        LIMIT 20000`,
    )
    .bind(options.businessId, options.locationId, from)
    .all<TicketRow>();

  // Days whose live tickets were trimmed by the two-year retention still have
  // a row in analytics_daily, so read them too. A day that still has live
  // tickets wins, because it carries the detail (wait buckets, hours, counters)
  // that the roll-up does not keep.
  const toDay = to;
  const { results: dailyRows } = await db
    .prepare(
      `SELECT day, issued, served, no_shows, leaves, transfers
         FROM analytics_daily
        WHERE location_id = ? AND day >= ? AND day <= ?`,
    )
    .bind(options.locationId, fromDate, toDay)
    .all<{
      day: string;
      issued: number;
      served: number;
      no_shows: number;
      leaves: number;
      transfers: number;
    }>();

  const liveDays = new Set(rows.map((row) => dayKey(row.finished_at, options.timeZone)));
  const fallbackByDay = new Map<
    string,
    { issued: number; served: number; noShows: number; leaves: number; transfers: number }
  >();
  for (const daily of dailyRows) {
    if (liveDays.has(daily.day)) continue;
    const current = fallbackByDay.get(daily.day) ?? {
      issued: 0,
      served: 0,
      noShows: 0,
      leaves: 0,
      transfers: 0,
    };
    current.issued += daily.issued;
    current.served += daily.served;
    current.noShows += daily.no_shows;
    current.leaves += daily.leaves;
    current.transfers += daily.transfers;
    fallbackByDay.set(daily.day, current);
  }

  const fallbackTotals = { issued: 0, served: 0, noShows: 0, leaves: 0, transfers: 0 };
  for (const value of fallbackByDay.values()) {
    fallbackTotals.issued += value.issued;
    fallbackTotals.served += value.served;
    fallbackTotals.noShows += value.noShows;
    fallbackTotals.leaves += value.leaves;
    fallbackTotals.transfers += value.transfers;
  }
  const { results: counters } = await db
    .prepare('SELECT id, name FROM counter WHERE location_id = ? ORDER BY position, name')
    .bind(options.locationId)
    .all<{ id: string; name: string }>();

  const finished = rows.length + fallbackTotals.issued;
  const served = rows.filter((row) => row.state === 'served').length + fallbackTotals.served;
  const noShows = rows.filter((row) => row.state === 'no_show').length + fallbackTotals.noShows;
  const leaves = rows.filter((row) => row.state === 'left').length + fallbackTotals.leaves;
  const transfers =
    rows.filter((row) => row.state === 'transferred').length + fallbackTotals.transfers;

  const waits = rows.flatMap((row) => (row.wait_seconds === null ? [] : [row.wait_seconds]));
  const services = rows.flatMap((row) =>
    row.service_seconds === null ? [] : [row.service_seconds],
  );

  const sortedWaits = [...waits].sort((a, b) => a - b);
  const buckets = WAIT_BUCKETS.map((bucket, index) => {
    const previous = index === 0 ? -1 : (WAIT_BUCKETS[index - 1]?.upTo ?? -1);
    return {
      label: bucket.label,
      count: waits.filter((value) => value > previous && value <= bucket.upTo).length,
    };
  });

  const hourRows = WEEKDAYS.map((day) => ({ day, counts: Array.from({ length: 24 }, () => 0) }));
  const hits = served > 0;

  for (const row of rows) {
    if (row.state !== 'served' || row.served_at === null) continue;
    const offset = zoneOffsetMs(row.served_at, options.timeZone);
    const local = new Date(row.served_at + offset);
    const index = mondayIndex(local.getUTCDay());
    const bucket = hourRows[index];
    if (!bucket) continue;
    const hour = local.getUTCHours();
    bucket.counts[hour] = (bucket.counts[hour] ?? 0) + 1;
  }

  let peak: AnalyticsReport['hours']['peak'] = null;
  for (const row of hourRows) {
    row.counts.forEach((count, hour) => {
      if (count > 0 && (peak === null || count > peak.count)) peak = { day: row.day, hour, count };
    });
  }

  const trend: AnalyticsReport['trend'] = [];
  for (let offset = options.days - 1; offset >= 0; offset -= 1) {
    const day = dayKey(now - offset * 86_400_000, options.timeZone);
    const onDay = rows.filter((row) => dayKey(row.finished_at, options.timeZone) === day);
    const fallback = fallbackByDay.get(day);
    const dayServed =
      onDay.length > 0
        ? onDay.filter((row) => row.state === 'served').length
        : (fallback?.served ?? 0);
    const dayNoShows =
      onDay.length > 0
        ? onDay.filter((row) => row.state === 'no_show').length
        : (fallback?.noShows ?? 0);
    const dayLeaves =
      onDay.length > 0
        ? onDay.filter((row) => row.state === 'left').length
        : (fallback?.leaves ?? 0);
    const dayFinished = onDay.length > 0 ? onDay.length : (fallback?.issued ?? 0);
    trend.push({
      day,
      served: dayServed,
      noShows: dayNoShows,
      leaves: dayLeaves,
      noShowRate: rate(dayNoShows, dayFinished),
      leaveRate: rate(dayLeaves, dayFinished),
    });
  }

  const counterRows = counters.map((counter) => {
    const at = rows.filter((row) => row.counter_id === counter.id && row.state === 'served');
    return {
      id: counter.id,
      name: counter.name,
      served: at.length,
      medianServiceSeconds: median(
        at.flatMap((row) => (row.service_seconds === null ? [] : [row.service_seconds])),
      ),
    };
  });

  return {
    window: { from: fromDate, to, days: options.days, timeZone: options.timeZone },
    totals: {
      finished,
      served,
      noShows,
      leaves,
      transfers,
      servedRate: rate(served, finished),
      noShowRate: rate(noShows, finished),
      leaveRate: rate(leaves, finished),
      medianWaitSeconds: median(waits),
      medianServiceSeconds: median(services),
    },
    wait: {
      buckets,
      medianSeconds: median(waits),
      p90Seconds: sortedWaits.length === 0 ? null : Math.round(quantile(sortedWaits, 0.9)),
    },
    hours: { days: hourRows, peak: hits ? peak : null },
    trend,
    counters: counterRows,
    empty: finished === 0,
  };
}

/** The sentence under the wait chart, which is a number, not a promise. */
export function waitCopy(report: AnalyticsReport): string {
  const minutes =
    report.wait.medianSeconds === null ? null : Math.round(report.wait.medianSeconds / 60);
  if (minutes === null)
    return 'No finished tickets yet. Numbers appear here after the first day of service.';
  if (minutes === 0) return 'Half of all customers were called within the minute.';
  return `Half of all customers waited less than ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
}

/** One CSV file, one row per day, so a spreadsheet can chart the same numbers. */
export function reportCsv(report: AnalyticsReport): string {
  const lines = [
    'day,served,no_shows,leaves,no_show_rate,leave_rate',
    ...report.trend.map((row) =>
      [
        row.day,
        String(row.served),
        String(row.noShows),
        String(row.leaves),
        row.noShowRate.toFixed(3),
        row.leaveRate.toFixed(3),
      ].join(','),
    ),
    '',
    'counter,served,median_service_seconds',
    ...report.counters.map((row) =>
      [
        row.name,
        String(row.served),
        row.medianServiceSeconds === null ? '' : String(row.medianServiceSeconds),
      ].join(','),
    ),
  ];

  return `${lines.join('\n')}\n`;
}
