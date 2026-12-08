import { useEffect, useState } from 'react';
import { getJson } from '../api';
import {
  AdminFailure,
  AdminShell,
  LocationSelect,
  message,
  useAdminLocations,
  useSelectedLocation,
} from './admin-shared';

interface Report {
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

/** The heat map covers every hour of the day, empty ones included. */
const HOURS = Array.from({ length: 24 }, (_, index) => index);

function minutes(seconds: number | null): string {
  if (seconds === null) return 'Not enough data';
  const value = Math.round(seconds / 60);
  return `${value} ${value === 1 ? 'minute' : 'minutes'}`;
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/** A bar and a table of the same numbers, never a bar alone. */
function Chart({
  title,
  caption,
  bars,
  columns,
  rows,
}: {
  title: string;
  caption: string;
  bars: { label: string; value: number; text: string }[];
  columns: string[];
  rows: (string | number)[][];
}) {
  const [open, setOpen] = useState(false);
  const most = Math.max(1, ...bars.map((bar) => bar.value));

  return (
    <section className="admin__card" aria-labelledby={`chart-${title}`}>
      <div className="admin__card-head">
        <h2 className="admin__card-title" id={`chart-${title}`}>
          {title}
        </h2>
        <button type="button" className="button button--quiet" onClick={() => setOpen(!open)}>
          {open ? 'Hide table' : 'Show table'}
        </button>
      </div>

      <p className="hint">{caption}</p>

      <div className="admin__bars">
        {bars.map((bar) => (
          <div className="admin__bar-row" key={bar.label}>
            <span className="admin__bar-label">{bar.label}</span>
            <span
              className="admin__bar"
              style={{ inlineSize: `${Math.round((bar.value / most) * 100)}%` }}
            />
            <span className="admin__bar-value">{bar.text}</span>
          </div>
        ))}
      </div>

      {open ? (
        <table className="admin__table">
          <thead>
            <tr>
              {columns.map((column) => (
                <th scope="col" key={column}>
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.join('|')}>
                {row.map((cell) => (
                  <td key={String(cell)}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}

function ReportView({ report, waitCopy }: { report: Report; waitCopy: string }) {
  if (report.empty) {
    return (
      <p className="admin__empty">
        No finished tickets yet. Numbers appear here after the first day of service.
      </p>
    );
  }

  const dayRows = report.hours.days;
  const heatMost = Math.max(1, ...dayRows.flatMap((row) => row.counts));

  return (
    <>
      <div className="admin__stats">
        <div>
          <p className="label">Served</p>
          <p className="admin__stat">{report.totals.served}</p>
          <p className="hint">{percent(report.totals.servedRate)} of tickets</p>
        </div>
        <div>
          <p className="label">No-shows</p>
          <p className="admin__stat">{report.totals.noShows}</p>
          <p className="hint">{percent(report.totals.noShowRate)}</p>
        </div>
        <div>
          <p className="label">Left the line</p>
          <p className="admin__stat">{report.totals.leaves}</p>
          <p className="hint">{percent(report.totals.leaveRate)}</p>
        </div>
        <div>
          <p className="label">Median wait</p>
          <p className="admin__stat">{minutes(report.totals.medianWaitSeconds)}</p>
          <p className="hint">90th percentile {minutes(report.wait.p90Seconds)}</p>
        </div>
      </div>

      <Chart
        title="Wait time distribution"
        caption={`${waitCopy} The window is ${report.window.from} to ${report.window.to} in ${report.window.timeZone}.`}
        bars={report.wait.buckets.map((bucket) => ({
          label: bucket.label,
          value: bucket.count,
          text: String(bucket.count),
        }))}
        columns={['Wait', 'Tickets']}
        rows={report.wait.buckets.map((bucket) => [bucket.label, bucket.count])}
      />

      <section className="admin__card" aria-labelledby="heat-title">
        <h2 className="admin__card-title" id="heat-title">
          Tickets served per hour
        </h2>
        <p className="hint">
          Colour and number together, so the shape survives a black and white print.
          {report.hours.peak
            ? ` Busiest hour: ${report.hours.peak.day} at ${String(report.hours.peak.hour).padStart(2, '0')}:00, ${report.hours.peak.count} served.`
            : ''}
        </p>

        <table className="admin__table admin__heat">
          <caption className="hint">Each cell is the number served in that hour.</caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              {HOURS.map((hour) => (
                <th scope="col" key={`hour-${hour}`}>
                  {String(hour).padStart(2, '0')}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {dayRows.map((row) => (
              <tr key={row.day}>
                <th scope="row">{row.day}</th>
                {HOURS.map((hour) => {
                  const count = row.counts[hour] ?? 0;
                  const strength = count === 0 ? 0 : Math.ceil((count / heatMost) * 4);
                  return (
                    <td
                      key={`cell-${row.day}-${hour}`}
                      className={`admin__cell admin__cell--${strength}`}
                    >
                      {count === 0 ? '' : count}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <Chart
        title="No-shows and leaves over time"
        caption="Two lines of the same kind, each with its own percentage of the day's finished tickets."
        bars={report.trend.map((row) => ({
          label: row.day.slice(5),
          value: row.served,
          text: `${row.served} served`,
        }))}
        columns={['Day', 'Served', 'No-shows', 'Left', 'No-show rate', 'Leave rate']}
        rows={report.trend.map((row) => [
          row.day,
          row.served,
          row.noShows,
          row.leaves,
          percent(row.noShowRate),
          percent(row.leaveRate),
        ])}
      />

      <Chart
        title="Service time per counter"
        caption="The median time between being seated and being finished, per counter."
        bars={report.counters.map((counter) => ({
          label: counter.name,
          value: counter.served,
          text:
            counter.medianServiceSeconds === null
              ? 'Not enough data'
              : `${minutes(counter.medianServiceSeconds)} · ${counter.served} served`,
        }))}
        columns={['Counter', 'Served', 'Median service time']}
        rows={report.counters.map((counter) => [
          counter.name,
          counter.served,
          counter.medianServiceSeconds === null
            ? 'Not enough data'
            : minutes(counter.medianServiceSeconds),
        ])}
      />
    </>
  );
}

export function AdminAnalytics() {
  const { locations, failure } = useAdminLocations();
  const [locationId, setLocationId] = useSelectedLocation(locations);
  const [days, setDays] = useState(7);
  const [body, setBody] = useState<{ report: Report; waitCopy: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (locationId === null) {
      setBody(null);
      return;
    }

    let live = true;
    getJson<{ report: Report; waitCopy: string }>(
      `/api/admin/analytics?locationId=${locationId}&days=${days}`,
    )
      .then((reply) => {
        if (live) {
          setBody(reply);
          setProblem(null);
        }
      })
      .catch((error: unknown) => {
        if (live) setProblem(message(error));
      });

    return () => {
      live = false;
    };
  }, [locationId, days]);

  return (
    <AdminShell
      title="Analytics"
      lede="How the week went and where the line is slow. Every figure comes from finished tickets, and every chart has a table behind it."
    >
      {failure ? <AdminFailure text={failure} /> : null}
      {problem ? <AdminFailure text={problem} /> : null}

      {locations.length === 0 && !failure ? (
        <p className="admin__empty">
          Add a location and take some numbers first.{' '}
          <a className="link-quiet" href="/admin/locations">
            Locations
          </a>
        </p>
      ) : null}

      <LocationSelect locations={locations} value={locationId} onChange={setLocationId} />

      {locationId === null ? null : (
        <div className="admin__actions admin__picker">
          <div className="field">
            <label htmlFor="analytics-days">Window</label>
            <select
              id="analytics-days"
              value={days}
              onChange={(event) => setDays(Number(event.target.value))}
            >
              <option value={7}>Last 7 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
            </select>
          </div>
          <a
            className="button"
            href={`/api/admin/analytics.csv?locationId=${locationId}&days=${days}`}
          >
            Export CSV
          </a>
        </div>
      )}

      {body ? <ReportView report={body.report} waitCopy={body.waitCopy} /> : null}
    </AdminShell>
  );
}
