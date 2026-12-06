import { describe, expect, it } from 'vitest';
import { dayKey, nextDayStart, zoneOffsetMs } from '../../src/core/queue';

describe('local midnight', () => {
  it('reads the offset of UTC as nothing at all', () => {
    const now = Date.UTC(2026, 11, 6, 10, 0, 0);
    expect(zoneOffsetMs(now, 'UTC')).toBe(0);
    expect(nextDayStart(now, 'UTC')).toBe(Date.UTC(2026, 11, 7));
  });

  it('finds the next midnight in a zone that is ahead of UTC', () => {
    // 10:00 UTC is 15:00 in Karachi, so the local day ends at 19:00 UTC.
    const now = Date.UTC(2026, 11, 6, 10, 0, 0);
    const midnight = nextDayStart(now, 'Asia/Karachi');

    expect(zoneOffsetMs(now, 'Asia/Karachi')).toBe(5 * 3_600_000);
    expect(midnight).toBe(Date.UTC(2026, 11, 6, 19, 0, 0));
    expect(dayKey(midnight - 1_000, 'Asia/Karachi')).toBe('2026-12-06');
    expect(dayKey(midnight, 'Asia/Karachi')).toBe('2026-12-07');
  });

  it('finds the next midnight in a zone that is behind UTC', () => {
    // 12:00 UTC is 07:00 in New York, so the local day ends at 05:00 UTC.
    const now = Date.UTC(2026, 0, 15, 12, 0, 0);
    expect(zoneOffsetMs(now, 'America/New_York')).toBe(-5 * 3_600_000);
    expect(nextDayStart(now, 'America/New_York')).toBe(Date.UTC(2026, 0, 16, 5, 0, 0));
  });

  it('never answers a moment that has already passed', () => {
    const now = Date.UTC(2026, 11, 6, 23, 59, 59);
    expect(nextDayStart(now, 'UTC')).toBeGreaterThan(now);
  });
});
