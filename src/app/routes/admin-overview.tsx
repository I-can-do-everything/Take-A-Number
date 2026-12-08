import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { getJson } from '../api';
import { AdminFailure, AdminShell, message } from './admin-shared';

interface OverviewRow {
  id: string;
  name: string;
  joinCode: string;
  openNow: boolean;
  waiting: number;
  called: number;
  servedToday: number;
  services: number;
  counters: number;
  openCounters: number;
  setup: {
    location: boolean;
    service: boolean;
    counter: boolean;
    openCounter: boolean;
    hours: boolean;
  };
}

function Checklist({ row }: { row: OverviewRow }) {
  const steps: { key: keyof OverviewRow['setup']; label: string; to: string }[] = [
    { key: 'location', label: 'A location exists', to: '/admin/locations' },
    { key: 'service', label: 'A line to take numbers for', to: '/admin/services' },
    { key: 'counter', label: 'A counter to serve from', to: '/admin/counters' },
    { key: 'openCounter', label: 'A counter that is open', to: '/admin/counters' },
    { key: 'hours', label: 'Opening hours set', to: '/admin/hours' },
  ];

  if (steps.every((step) => row.setup[step.key])) return null;

  return (
    <div className="admin__card-head">
      <p className="hint">
        Still to do:{' '}
        {steps
          .filter((step) => !row.setup[step.key])
          .map((step, index) => (
            <span key={step.key}>
              {index === 0 ? '' : ', '}
              <Link className="link-quiet" to={step.to}>
                {step.label}
              </Link>
            </span>
          ))}
      </p>
    </div>
  );
}

export function AdminOverview() {
  const [rows, setRows] = useState<OverviewRow[]>([]);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    getJson<{ locations: OverviewRow[] }>('/api/admin/overview')
      .then((body) => setRows(body.locations))
      .catch((error: unknown) => setFailure(message(error)));
  }, []);

  return (
    <AdminShell
      title="Overview"
      lede="Today at each location, and what is still missing before it can take a number."
    >
      {failure ? <AdminFailure text={failure} /> : null}

      {rows.length === 0 && !failure ? (
        <p className="admin__empty">
          No location yet. <Link to="/admin/locations">Add the first one.</Link>
        </p>
      ) : null}

      {rows.map((row) => (
        <section className="admin__card" key={row.id} aria-labelledby={`overview-${row.id}`}>
          <div className="admin__card-head">
            <h2 className="admin__card-title" id={`overview-${row.id}`}>
              {row.name}
            </h2>
            <p className="admin__code">
              {row.openNow ? 'Open now' : 'Closed now'} · {row.joinCode}
            </p>
          </div>

          <div className="admin__stats">
            <div>
              <p className="label">Waiting</p>
              <p className="admin__stat">{row.waiting}</p>
            </div>
            <div>
              <p className="label">Called</p>
              <p className="admin__stat">{row.called}</p>
            </div>
            <div>
              <p className="label">Served today</p>
              <p className="admin__stat">{row.servedToday}</p>
            </div>
            <div>
              <p className="label">Counters open</p>
              <p className="admin__stat">
                {row.openCounters} / {row.counters}
              </p>
            </div>
          </div>

          <Checklist row={row} />

          <div className="admin__actions">
            <Link to="/console" className="button">
              Open the console
            </Link>
            <Link to="/admin/analytics" className="button button--quiet">
              Analytics
            </Link>
          </div>
        </section>
      ))}
    </AdminShell>
  );
}
