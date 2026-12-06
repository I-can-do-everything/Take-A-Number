import type { ServiceState } from './state';

/**
 * Numbers are per service and per local day: A-001 up to A-999, then A-1000.
 * A number is never reused, so a gap from a ticket that left or transferred is
 * correct and is not repaired.
 */
export function formatNumber(prefix: string, value: number): string {
  return `${prefix}-${String(value).padStart(3, '0')}`;
}

const DAY_MS = 86_400_000;

// Building a formatter is the expensive part of every local-time question, and
// the time zone of a location never changes during a request.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  const cached = formatters.get(timeZone);
  if (cached) return cached;

  const created = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  formatters.set(timeZone, created);
  return created;
}

interface ClockParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function partsAt(epochMs: number, timeZone: string): ClockParts {
  const parts = formatter(timeZone).formatToParts(new Date(epochMs));

  const read = (type: Intl.DateTimeFormatPartTypes, fallback: number): number => {
    const value = parts.find((part) => part.type === type)?.value;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };

  return {
    year: read('year', 1970),
    month: read('month', 1),
    day: read('day', 1),
    // Some engines report midnight as hour 24 with hour12 off.
    hour: read('hour', 0) % 24,
    minute: read('minute', 0),
    second: read('second', 0),
  };
}

/** The local day a moment falls on, as YYYY-MM-DD in the given time zone. */
export function dayKey(epochMs: number, timeZone: string): string {
  const { year, month, day } = partsAt(epochMs, timeZone);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** How far the zone is ahead of UTC at this moment, in milliseconds. */
export function zoneOffsetMs(epochMs: number, timeZone: string): number {
  const { year, month, day, hour, minute, second } = partsAt(epochMs, timeZone);
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  return asUtc - Math.floor(epochMs / 1000) * 1000;
}

/**
 * The first moment of the next local day, estimated from the offset in force
 * now. A daylight-saving change between now and midnight moves the real
 * boundary by an hour, so the alarm that uses this rechecks the day and
 * reschedules instead of trusting the number.
 */
export function nextDayStart(epochMs: number, timeZone: string): number {
  const { year, month, day } = partsAt(epochMs, timeZone);
  const estimate = Date.UTC(year, month - 1, day + 1) - zoneOffsetMs(epochMs, timeZone);
  return estimate > epochMs ? Math.min(estimate, epochMs + DAY_MS) : epochMs + 3_600_000;
}

/**
 * Resets the daily counters when the local day has turned. The counters go to
 * zero; `lastNumberInt` is not reset, because a number must never come back.
 */
export function rollDay(service: ServiceState, day: string): ServiceState {
  if (service.day === day) return service;
  return { ...service, day, issuedToday: 0 };
}

/** The next number for a service, and the counter state that follows it. */
export function issueNumber(service: ServiceState): {
  number: string;
  numberInt: number;
  service: ServiceState;
} {
  const numberInt = service.lastNumberInt + 1;
  return {
    number: formatNumber(service.prefix, numberInt),
    numberInt,
    service: { ...service, lastNumberInt: numberInt, issuedToday: service.issuedToday + 1 },
  };
}
