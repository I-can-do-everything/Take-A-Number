import { dayKey } from './queue';

/**
 * Opening hours are a weekly pattern plus exceptions, and both are written in
 * minutes from local midnight. Nothing here reads a clock: the caller passes the
 * moment and the location's time zone, so the rule can be tested at any hour of
 * any day without waiting for one.
 *
 * A window must end after it starts, and a day ends at 1440, so a business that
 * serves past midnight says it closes at 1440 and starts again at midnight.
 */
export interface DayHours {
  /** 0 is Sunday, as `Date.getUTCDay` numbers it. */
  weekday: number;
  opensAt: number;
  closesAt: number;
}

export interface DayException {
  /** YYYY-MM-DD in the location's time zone. */
  date: string;
  closed: boolean;
  opensAt: number | null;
  closesAt: number | null;
}

export interface HoursPattern {
  days: readonly DayHours[];
  exceptions: readonly DayException[];
}

const DAY_MS = 86_400_000;
const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const clocks = new Map<string, Intl.DateTimeFormat>();

function clock(timeZone: string): Intl.DateTimeFormat {
  const held = clocks.get(timeZone);
  if (held) return held;

  const made = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  });
  clocks.set(timeZone, made);
  return made;
}

export function weekdayName(weekday: number): string {
  return WEEKDAYS[weekday] ?? 'Sunday';
}

/** A minute of the day as a person reads a clock: 540 is "9:00". */
export function formatMinute(minute: number): string {
  const clamped = Math.min(1440, Math.max(0, Math.trunc(minute)));
  const hour = Math.floor(clamped / 60);
  const rest = clamped % 60;
  return `${hour}:${String(rest).padStart(2, '0')}`;
}

/** "09:30" from a time field, as minutes, or null when it is not a time. */
export function parseMinute(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;

  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour > 24 || minute > 59) return null;

  const total = hour * 60 + minute;
  return total <= 1440 ? total : null;
}

/** The weekday of a YYYY-MM-DD date, read as a plain calendar date. */
export function weekdayOf(date: string): number {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1)).getUTCDay();
}

interface LocalMoment {
  date: string;
  minute: number;
}

/**
 * The local date and minute of an instant. The date comes from the same helper
 * that numbers the queue day, so hours and numbering cannot disagree about
 * which day it is.
 */
function localMoment(epochMs: number, timeZone: string): LocalMoment {
  const parts = clock(timeZone).formatToParts(new Date(epochMs));
  const read = (type: Intl.DateTimeFormatPartTypes): number => {
    const value = Number(parts.find((part) => part.type === type)?.value);
    return Number.isFinite(value) ? value : 0;
  };

  const hour = read('hour') % 24;
  return {
    date: dayKey(epochMs, timeZone),
    minute: Math.min(1439, Math.max(0, hour * 60 + read('minute'))),
  };
}

/** The window in force on one local date: an exception beats the weekly pattern. */
export function windowOn(date: string, pattern: HoursPattern): DayHours | null {
  const exception = pattern.exceptions.find((row) => row.date === date);
  if (exception) {
    if (exception.closed) return null;
    if (exception.opensAt === null || exception.closesAt === null) return null;
    return { weekday: weekdayOf(date), opensAt: exception.opensAt, closesAt: exception.closesAt };
  }

  const weekday = weekdayOf(date);
  return pattern.days.find((row) => row.weekday === weekday) ?? null;
}

/**
 * A location with no weekly pattern is open, because it has not said otherwise.
 * The moment it says otherwise, a day it left out is a day it is closed.
 */
export function isOpenAt(epochMs: number, timeZone: string, pattern: HoursPattern): boolean {
  const moment = localMoment(epochMs, timeZone);

  // Nothing has been set yet, so the door is open, unless someone closed today.
  if (pattern.days.length === 0) {
    return pattern.exceptions.find((row) => row.date === moment.date)?.closed !== true;
  }

  const window = windowOn(moment.date, pattern);
  if (!window) return false;

  return moment.minute >= window.opensAt && moment.minute < window.closesAt;
}

export interface NextOpening {
  date: string;
  weekday: number;
  opensAt: number;
}

/** The next window that has not started yet, searching two weeks ahead. */
export function nextOpening(
  epochMs: number,
  timeZone: string,
  pattern: HoursPattern,
): NextOpening | null {
  if (pattern.days.length === 0) return null;

  const now = localMoment(epochMs, timeZone);
  for (let ahead = 0; ahead <= 14; ahead += 1) {
    const date = dayKey(epochMs + ahead * DAY_MS, timeZone);
    const window = windowOn(date, pattern);
    if (!window) continue;

    if (date === now.date && now.minute >= window.opensAt) continue;

    return { date, weekday: weekdayOf(date), opensAt: window.opensAt };
  }

  return null;
}

/**
 * The half sentence the join page and the board both use: "9:00 on Monday".
 * A window later today reads "9:00 today", because a day name for a time that
 * has not happened yet today would send the wrong message.
 */
export function nextOpeningCopy(
  epochMs: number,
  timeZone: string,
  pattern: HoursPattern,
): string | null {
  const next = nextOpening(epochMs, timeZone, pattern);
  if (!next) return null;

  const today = dayKey(epochMs, timeZone);
  const when = next.date === today ? 'today' : `on ${weekdayName(next.weekday)}`;
  return `${formatMinute(next.opensAt)} ${when}`;
}
