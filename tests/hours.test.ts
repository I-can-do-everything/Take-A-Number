import { describe, expect, it } from 'vitest';
import {
  type DayHours,
  formatMinute,
  isOpenAt,
  nextOpening,
  nextOpeningCopy,
  parseMinute,
  weekdayOf,
} from '../src/core/hours';

/** Monday to Friday, 9:00 to 17:00, and nothing at the weekend. */
const weekdays: DayHours[] = [1, 2, 3, 4, 5].map((weekday) => ({
  weekday,
  opensAt: 9 * 60,
  closesAt: 17 * 60,
}));

/** 2026-12-07 is a Monday. */
const monday = (hour: number, minute = 0): number => Date.UTC(2026, 11, 7, hour, minute);

describe('a minute of the day', () => {
  it('reads and writes a clock', () => {
    expect(formatMinute(540)).toBe('9:00');
    expect(formatMinute(1_065)).toBe('17:45');
    expect(formatMinute(1_440)).toBe('24:00');

    expect(parseMinute('09:30')).toBe(570);
    expect(parseMinute('9:30')).toBe(570);
    expect(parseMinute('24:00')).toBe(1_440);
    expect(parseMinute('24:01')).toBeNull();
    expect(parseMinute('noon')).toBeNull();
  });

  it('knows which day a date is', () => {
    expect(weekdayOf('2026-12-07')).toBe(1);
    expect(weekdayOf('2026-12-06')).toBe(0);
  });
});

describe('whether a location is open', () => {
  it('treats a location with no pattern as open', () => {
    expect(isOpenAt(monday(3), 'UTC', { days: [], exceptions: [] })).toBe(true);
  });

  it('still honours a closed exception before a week is set', () => {
    const pattern = {
      days: [],
      exceptions: [{ date: '2026-12-07', closed: true, opensAt: null, closesAt: null }],
    };
    expect(isOpenAt(monday(3), 'UTC', pattern)).toBe(false);
    expect(isOpenAt(monday(3), 'UTC', { days: [], exceptions: [] })).toBe(true);
  });

  it('opens inside a weekday window and closes outside it', () => {
    const pattern = { days: weekdays, exceptions: [] };

    expect(isOpenAt(monday(8, 59), 'UTC', pattern)).toBe(false);
    expect(isOpenAt(monday(9, 0), 'UTC', pattern)).toBe(true);
    expect(isOpenAt(monday(16, 59), 'UTC', pattern)).toBe(true);
    // The closing minute belongs to the closed side of the door.
    expect(isOpenAt(monday(17, 0), 'UTC', pattern)).toBe(false);
    expect(isOpenAt(monday(23, 0), 'UTC', pattern)).toBe(false);
  });

  it('closes on a day the pattern leaves out', () => {
    const sunday = Date.UTC(2026, 11, 6, 12);
    expect(isOpenAt(sunday, 'UTC', { days: weekdays, exceptions: [] })).toBe(false);
  });

  it('lets an exception close a normal weekday', () => {
    const pattern = {
      days: weekdays,
      exceptions: [{ date: '2026-12-07', closed: true, opensAt: null, closesAt: null }],
    };
    expect(isOpenAt(monday(12), 'UTC', pattern)).toBe(false);
    expect(isOpenAt(monday(12), 'UTC', { days: weekdays, exceptions: [] })).toBe(true);
  });

  it('lets an exception open a day with different hours', () => {
    const pattern = {
      days: weekdays,
      exceptions: [{ date: '2026-12-06', closed: false, opensAt: 600, closesAt: 780 }],
    };
    const sunday = (hour: number, minute = 0) => Date.UTC(2026, 11, 6, hour, minute);

    expect(isOpenAt(sunday(9), 'UTC', pattern)).toBe(false);
    expect(isOpenAt(sunday(10), 'UTC', pattern)).toBe(true);
    expect(isOpenAt(sunday(12, 59), 'UTC', pattern)).toBe(true);
    expect(isOpenAt(sunday(13), 'UTC', pattern)).toBe(false);
  });

  it('reads the window in the location time zone, not the server one', () => {
    // 00:00 UTC is 09:00 in Tokyo, where the door opens.
    expect(
      isOpenAt(Date.UTC(2026, 11, 7, 0, 0), 'Asia/Tokyo', { days: weekdays, exceptions: [] }),
    ).toBe(true);
    expect(isOpenAt(Date.UTC(2026, 11, 7, 0, 0), 'UTC', { days: weekdays, exceptions: [] })).toBe(
      false,
    );
  });
});

describe('when it opens next', () => {
  it('names the next day that has a window', () => {
    const pattern = { days: weekdays, exceptions: [] };
    const sunday = Date.UTC(2026, 11, 6, 12);

    expect(nextOpeningCopy(sunday, 'UTC', pattern)).toBe('9:00 on Monday');
    expect(nextOpening(sunday, 'UTC', pattern)).toEqual({
      date: '2026-12-07',
      weekday: 1,
      opensAt: 540,
    });
  });

  it('says today while the window is still ahead', () => {
    const pattern = { days: weekdays, exceptions: [] };
    expect(nextOpeningCopy(monday(7), 'UTC', pattern)).toBe('9:00 today');
  });

  it('moves to tomorrow once the window has started', () => {
    const pattern = { days: weekdays, exceptions: [] };
    expect(nextOpeningCopy(monday(18), 'UTC', pattern)).toBe('9:00 on Tuesday');
  });

  it('answers nothing for a location that never opens', () => {
    expect(nextOpeningCopy(monday(12), 'UTC', { days: [], exceptions: [] })).toBeNull();
  });
});
