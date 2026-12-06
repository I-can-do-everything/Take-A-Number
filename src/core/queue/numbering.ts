import type { ServiceState } from './state';

/**
 * Numbers are per service and per local day: A-001 up to A-999, then A-1000.
 * A number is never reused, so a gap from a ticket that left or transferred is
 * correct and is not repaired.
 */
export function formatNumber(prefix: string, value: number): string {
  return `${prefix}-${String(value).padStart(3, '0')}`;
}

/** The local day a moment falls on, as YYYY-MM-DD in the given time zone. */
export function dayKey(epochMs: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(epochMs));

  const find = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';

  return `${find('year')}-${find('month')}-${find('day')}`;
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
