import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { formatMinute, parseMinute, weekdayName } from '../../core/hours';
import { getJson, post } from '../api';
import {
  AdminFailure,
  AdminNotice,
  AdminShell,
  type AdminHours as HoursPayload,
  message,
  useAdminLocations,
  useSelectedLocation,
} from './admin-shared';

/** Monday first, the way a week is read on a wall, with Sunday at the end. */
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;

interface DayRow {
  open: boolean;
  opens: string;
  closes: string;
}

interface ExceptionRow {
  /** Only for React: two rows may share a date while it is being typed. */
  key: string;
  date: string;
  closed: boolean;
  opens: string;
  closes: string;
}

function tomorrow(): string {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return date.toISOString().slice(0, 10);
}

function daysFrom(hours: HoursPayload): Record<number, DayRow> {
  const rows: Record<number, DayRow> = {};
  for (const weekday of WEEK) {
    const found = hours.days.find((day) => day.weekday === weekday);
    rows[weekday] = {
      open: found !== undefined,
      opens: formatMinute(found?.opensAt ?? 540),
      closes: formatMinute(found?.closesAt ?? 1_020),
    };
  }
  return rows;
}

function exceptionsFrom(hours: HoursPayload): ExceptionRow[] {
  return hours.exceptions.map((row) => ({
    key: crypto.randomUUID(),
    date: row.date,
    closed: row.closed,
    opens: formatMinute(row.opensAt ?? 540),
    closes: formatMinute(row.closesAt ?? 1_020),
  }));
}

function HoursEditor({ locationId }: { locationId: string }) {
  const [hours, setHours] = useState<HoursPayload | null>(null);
  const [days, setDays] = useState<Record<number, DayRow>>({});
  const [exceptions, setExceptions] = useState<ExceptionRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const body = await getJson<HoursPayload>(`/api/admin/locations/${locationId}/hours`);
      setHours(body);
      setDays(daysFrom(body));
      setExceptions(exceptionsFrom(body));
      setFailure(null);
    } catch (error) {
      setFailure(message(error));
    }
  }, [locationId]);

  useEffect(() => {
    void load();
  }, [load]);

  function setDay(weekday: number, change: Partial<DayRow>): void {
    const row = days[weekday] ?? { open: false, opens: '9:00', closes: '17:00' };
    setDays({ ...days, [weekday]: { ...row, ...change } });
  }

  function setException(index: number, change: Partial<ExceptionRow>): void {
    setExceptions(exceptions.map((row, at) => (at === index ? { ...row, ...change } : row)));
  }

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    setFailure(null);

    const payloadDays: { weekday: number; opensAt: number; closesAt: number }[] = [];
    for (const weekday of WEEK) {
      const row = days[weekday];
      if (!row?.open) continue;

      const opensAt = parseMinute(row.opens);
      const closesAt = parseMinute(row.closes);
      if (opensAt === null || closesAt === null || closesAt <= opensAt) {
        setFailure(`Check the hours for ${weekdayName(weekday)}. The closing time comes later.`);
        setBusy(false);
        return;
      }
      payloadDays.push({ weekday, opensAt, closesAt });
    }

    const payloadExceptions: {
      date: string;
      closed: boolean;
      opensAt: number | null;
      closesAt: number | null;
    }[] = [];

    for (const row of exceptions) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date)) {
        setFailure('Each exception needs a date.');
        setBusy(false);
        return;
      }

      if (row.closed) {
        payloadExceptions.push({ date: row.date, closed: true, opensAt: null, closesAt: null });
        continue;
      }

      const opensAt = parseMinute(row.opens);
      const closesAt = parseMinute(row.closes);
      if (opensAt === null || closesAt === null || closesAt <= opensAt) {
        setFailure(`Check the hours for ${row.date}. The closing time comes later.`);
        setBusy(false);
        return;
      }
      payloadExceptions.push({ date: row.date, closed: false, opensAt, closesAt });
    }

    try {
      await post(`/api/admin/locations/${locationId}/hours`, {
        days: payloadDays,
        exceptions: payloadExceptions,
      });
      setNotice(
        payloadDays.length === 0
          ? 'Saved. With no open day the door reads as open at any hour, so set a week before you rely on this.'
          : 'Saved.',
      );
      await load();
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  }

  if (!hours) {
    return failure ? (
      <AdminFailure text={failure} />
    ) : (
      <p className="admin__empty">Loading hours.</p>
    );
  }

  return (
    <form onSubmit={(event) => void save(event)} className="admin__card">
      <div className="admin__card-head">
        <h2 className="admin__card-title">Opening hours</h2>
        <p className="admin__code">
          {hours.openNow ? 'Open now' : `Closed. Opens ${hours.closedUntil ?? 'on request'}.`}
        </p>
      </div>

      <p className="hint">
        Times are checked in {hours.timeZone}. A location with no open day is treated as open at any
        hour, so a new location keeps taking numbers until its week is set.
      </p>

      <fieldset className="admin__checks">
        <legend>The week</legend>
        {WEEK.map((weekday) => {
          const row = days[weekday] ?? { open: false, opens: '9:00', closes: '17:00' };
          return (
            <div className="admin__hours-row" key={weekday}>
              <label className="admin__check">
                <input
                  type="checkbox"
                  checked={row.open}
                  onChange={(event) => setDay(weekday, { open: event.target.checked })}
                />
                {weekdayName(weekday)}
              </label>
              <div className="field">
                <label htmlFor={`opens-${weekday}`}>Opens</label>
                <input
                  id={`opens-${weekday}`}
                  type="time"
                  value={row.opens}
                  disabled={!row.open}
                  onChange={(event) => setDay(weekday, { opens: event.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor={`closes-${weekday}`}>Closes</label>
                <input
                  id={`closes-${weekday}`}
                  type="time"
                  value={row.closes}
                  disabled={!row.open}
                  onChange={(event) => setDay(weekday, { closes: event.target.value })}
                />
              </div>
            </div>
          );
        })}
      </fieldset>

      <fieldset className="admin__checks">
        <legend>Exceptions</legend>
        {exceptions.length === 0 ? (
          <p className="hint">No exception. Every day follows the week above.</p>
        ) : null}

        {exceptions.map((row, index) => (
          <div className="admin__hours-row" key={row.key}>
            <div className="field">
              <label htmlFor={`exception-date-${index}`}>Date</label>
              <input
                id={`exception-date-${index}`}
                type="date"
                value={row.date}
                onChange={(event) => setException(index, { date: event.target.value })}
              />
            </div>
            <label className="admin__check">
              <input
                type="checkbox"
                checked={row.closed}
                onChange={(event) => setException(index, { closed: event.target.checked })}
              />
              Closed all day
            </label>
            <div className="field">
              <label htmlFor={`exception-opens-${index}`}>Opens</label>
              <input
                id={`exception-opens-${index}`}
                type="time"
                value={row.opens}
                disabled={row.closed}
                onChange={(event) => setException(index, { opens: event.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor={`exception-closes-${index}`}>Closes</label>
              <input
                id={`exception-closes-${index}`}
                type="time"
                value={row.closes}
                disabled={row.closed}
                onChange={(event) => setException(index, { closes: event.target.value })}
              />
            </div>
            <button
              type="button"
              className="button button--quiet"
              onClick={() => setExceptions(exceptions.filter((_, at) => at !== index))}
            >
              Remove
            </button>
          </div>
        ))}

        <div className="admin__actions">
          <button
            type="button"
            className="button button--quiet"
            onClick={() =>
              setExceptions([
                ...exceptions,
                {
                  key: crypto.randomUUID(),
                  date: tomorrow(),
                  closed: true,
                  opens: '9:00',
                  closes: '17:00',
                },
              ])
            }
          >
            Add an exception
          </button>
        </div>
      </fieldset>

      <div className="admin__actions">
        <button type="submit" className="button" disabled={busy}>
          Save
        </button>
      </div>

      {notice ? <AdminNotice text={notice} /> : null}
      {failure ? <AdminFailure text={failure} /> : null}
    </form>
  );
}

export function AdminHours() {
  const { locations, failure } = useAdminLocations();
  const [locationId, setLocationId] = useSelectedLocation(locations);
  const location = locations.find((row) => row.id === locationId) ?? null;

  return (
    <AdminShell
      title="Hours"
      lede="A weekly pattern, plus a date that is different. Joining is refused outside these hours, and the join page says when the door opens again."
    >
      {failure ? <AdminFailure text={failure} /> : null}

      {locations.length === 0 && !failure ? (
        <p className="admin__empty">
          Add a location first, then come back to set its hours.{' '}
          <a className="link-quiet" href="/admin/locations">
            Locations
          </a>
        </p>
      ) : null}

      {locations.length > 1 ? (
        <div className="field admin__picker">
          <label htmlFor="hours-location">Location</label>
          <select
            id="hours-location"
            value={locationId ?? ''}
            onChange={(event) => setLocationId(event.target.value)}
          >
            {locations.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {locationId === null ? null : <HoursEditor locationId={locationId} />}

      {location ? (
        <p className="hint">
          {location.name} is {location.openNow ? 'open' : 'closed'} at the moment this page loaded.
        </p>
      ) : null}
    </AdminShell>
  );
}
