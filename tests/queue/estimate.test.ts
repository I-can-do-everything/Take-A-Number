import { describe, expect, it } from 'vitest';
import {
  estimateCopy,
  MIN_SAMPLES,
  peopleAheadCount,
  quantile,
  summarize,
  waitEstimate,
} from '../../src/core/queue';

const ten = Array.from({ length: MIN_SAMPLES }, (_, index) => (index + 1) * 60);

describe('quantiles', () => {
  it('returns the median of an odd count', () => {
    expect(quantile([10, 20, 30], 0.5)).toBe(20);
  });

  it('interpolates between ranks', () => {
    expect(quantile([0, 100], 0.5)).toBe(50);
    expect(quantile([0, 100], 0.25)).toBe(25);
    expect(quantile([10, 20, 30, 40, 50], 0.25)).toBe(20);
  });

  it('survives an empty list', () => {
    expect(quantile([], 0.5)).toBe(0);
  });
});

describe('summarize', () => {
  it('refuses to guess from fewer than ten finished tickets', () => {
    expect(summarize(ten.slice(0, 9))).toBeNull();
    expect(summarize([])).toBeNull();
  });

  it('reports the middle and the quartiles', () => {
    const summary = summarize(ten);
    expect(summary).not.toBeNull();
    expect(summary?.median).toBe(330);
    expect(summary?.p25).toBe(195);
    expect(summary?.p75).toBe(465);
  });

  it('does not care what order the samples arrive in', () => {
    const shuffled = [...ten].reverse();
    expect(summarize(shuffled)).toEqual(summarize(ten));
  });
});

describe('people ahead', () => {
  it('is never less than one turn', () => {
    expect(peopleAheadCount(0, 1)).toBe(1);
    expect(peopleAheadCount(0, 4)).toBe(1);
  });

  it('divides by the counters that can serve the queue', () => {
    expect(peopleAheadCount(5, 1)).toBe(5);
    expect(peopleAheadCount(5, 2)).toBe(3);
    expect(peopleAheadCount(6, 3)).toBe(2);
  });

  it('treats no open counter as one, rather than dividing by zero', () => {
    expect(peopleAheadCount(4, 0)).toBe(4);
  });
});

describe('the estimate', () => {
  it('is unknown without enough history', () => {
    const estimate = waitEstimate({
      durations: ten.slice(0, 9),
      waitingBefore: 3,
      openCounters: 1,
    });
    expect(estimate).toEqual({ kind: 'unknown' });
    expect(estimateCopy(estimate)).toBe('Not enough data yet');
  });

  it('multiplies the quartiles by the turns ahead', () => {
    const estimate = waitEstimate({ durations: ten, waitingBefore: 4, openCounters: 1 });
    expect(estimate).toEqual({ kind: 'minutes', low: 13, high: 31 });
  });

  it('halves the wait when two counters serve the queue', () => {
    const estimate = waitEstimate({ durations: ten, waitingBefore: 4, openCounters: 2 });
    expect(estimate).toEqual({ kind: 'minutes', low: 7, high: 16 });
  });

  it('shows a single number when both ends round to it', () => {
    const flat = Array.from({ length: 12 }, () => 600);
    const estimate = waitEstimate({ durations: flat, waitingBefore: 2, openCounters: 1 });

    expect(estimate).toEqual({ kind: 'minutes', low: 20, high: 20 });
    expect(estimateCopy(estimate)).toBe('About 20 minutes');
  });

  it('uses the singular for one minute', () => {
    const flat = Array.from({ length: 12 }, () => 30);
    const estimate = waitEstimate({ durations: flat, waitingBefore: 2, openCounters: 1 });

    expect(estimate).toEqual({ kind: 'minutes', low: 1, high: 1 });
    expect(estimateCopy(estimate)).toBe('About 1 minute');
  });

  it('says less than a minute when the low end rounds to zero', () => {
    const instant = Array.from({ length: 12 }, () => 0);
    const estimate = waitEstimate({ durations: instant, waitingBefore: 3, openCounters: 1 });
    expect(estimateCopy(estimate)).toBe('Less than a minute');
  });

  it('reads as a range when the ends differ', () => {
    expect(estimateCopy({ kind: 'minutes', low: 10, high: 15 })).toBe('About 10 to 15 minutes');
  });
});
