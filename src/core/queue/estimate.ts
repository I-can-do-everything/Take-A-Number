/**
 * The wait estimate is a range and it is honest about its own ignorance: with
 * fewer than ten finished tickets it says so instead of guessing.
 */
export const MIN_SAMPLES = 10;

export interface Summary {
  median: number;
  p25: number;
  p75: number;
}

export type WaitEstimate = { kind: 'unknown' } | { kind: 'minutes'; low: number; high: number };

/**
 * Linear interpolation between the two nearest ranks, which is the method
 * people mean by a quartile. The input must be sorted ascending.
 */
export function quantile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const first = sorted[0] ?? 0;
  const last = sorted[sorted.length - 1] ?? first;
  if (sorted.length === 1) return first;

  const rank = (sorted.length - 1) * p;
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  const low = sorted[lower] ?? first;
  const high = sorted[upper] ?? last;

  return low + (high - low) * (rank - lower);
}

export function summarize(durations: readonly number[]): Summary | null {
  if (durations.length < MIN_SAMPLES) return null;

  const sorted = [...durations].sort((a, b) => a - b);
  return {
    median: Math.round(quantile(sorted, 0.5)),
    p25: Math.round(quantile(sorted, 0.25)),
    p75: Math.round(quantile(sorted, 0.75)),
  };
}

/**
 * People ahead, divided by the counters that can serve them, rounded up with a
 * floor of one: a ticket is always at least one turn away.
 */
export function peopleAheadCount(waitingBefore: number, openCounters: number): number {
  const ahead = Math.max(0, Math.trunc(waitingBefore));
  const counters = Math.max(1, Math.trunc(openCounters));
  return Math.max(1, Math.ceil(ahead / counters));
}

export function waitEstimate(input: {
  durations: readonly number[];
  waitingBefore: number;
  openCounters: number;
}): WaitEstimate {
  const summary = summarize(input.durations);
  if (!summary) return { kind: 'unknown' };

  const turns = peopleAheadCount(input.waitingBefore, input.openCounters);
  const low = Math.ceil((turns * summary.p25) / 60);
  const high = Math.ceil((turns * summary.p75) / 60);

  return { kind: 'minutes', low, high };
}

/** The sentence the customer sees, verbatim from the spec. */
export function estimateCopy(estimate: WaitEstimate): string {
  if (estimate.kind === 'unknown') return 'Not enough data yet';
  if (estimate.low <= 0) return 'Less than a minute';
  if (estimate.low === estimate.high) {
    return `About ${estimate.low} ${estimate.low === 1 ? 'minute' : 'minutes'}`;
  }
  return `About ${estimate.low} to ${estimate.high} minutes`;
}
