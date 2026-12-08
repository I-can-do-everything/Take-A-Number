import { type FormEvent, useState } from 'react';
import { post } from '../api';
import {
  type AdminCounter,
  AdminFailure,
  AdminNotice,
  type AdminService,
  AdminShell,
  LocationSelect,
  message,
  useAdminDetail,
  useAdminLocations,
  useSelectedLocation,
} from './admin-shared';

function toggled(ids: string[], id: string, on: boolean): string[] {
  return on ? [...ids, id] : ids.filter((row) => row !== id);
}

function Lines({
  services,
  chosen,
  onChange,
  name,
}: {
  services: AdminService[];
  chosen: string[];
  onChange: (ids: string[]) => void;
  name: string;
}) {
  return (
    <fieldset className="admin__checks">
      <legend>Lines this counter serves</legend>
      {services.map((service) => (
        <label key={service.id} className="admin__check">
          <input
            type="checkbox"
            name={name}
            value={service.id}
            checked={chosen.includes(service.id)}
            onChange={(event) => onChange(toggled(chosen, service.id, event.target.checked))}
          />
          {service.name}
        </label>
      ))}
    </fieldset>
  );
}

function CounterEditor({
  counter,
  services,
  onSaved,
}: {
  counter: AdminCounter;
  services: AdminService[];
  onSaved: () => void;
}) {
  const [name, setName] = useState(counter.name);
  const [open, setOpen] = useState(counter.open);
  const [serviceIds, setServiceIds] = useState<string[]>(counter.serviceIds);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const id = `counter-${counter.id}`;

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    setFailure(null);
    try {
      await post(`/api/admin/counters/${counter.id}`, { name, open, serviceIds });
      setNotice('Saved.');
      onSaved();
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="admin__card" aria-labelledby={`${id}-title`}>
      <div className="admin__card-head">
        <h2 className="admin__card-title" id={`${id}-title`}>
          {counter.name}
        </h2>
        <p className="admin__code">{open ? 'Open' : 'Closed'}</p>
      </div>

      <form onSubmit={(event) => void save(event)}>
        <div className="field">
          <label htmlFor={`${id}-name`}>Name</label>
          <input
            id={`${id}-name`}
            value={name}
            maxLength={80}
            autoComplete="off"
            required
            onChange={(event) => setName(event.target.value)}
          />
        </div>

        <div className="admin__check">
          <input
            id={`${id}-open`}
            type="checkbox"
            checked={open}
            onChange={(event) => setOpen(event.target.checked)}
          />
          <label htmlFor={`${id}-open`}>Open now</label>
        </div>

        <Lines
          name={`${id}-lines`}
          services={services}
          chosen={serviceIds}
          onChange={setServiceIds}
        />

        <div className="admin__actions">
          <button type="submit" className="button" disabled={busy || serviceIds.length === 0}>
            Save
          </button>
        </div>
      </form>

      {notice ? <AdminNotice text={notice} /> : null}
      {failure ? <AdminFailure text={failure} /> : null}
    </section>
  );
}

function AddCounter({
  locationId,
  services,
  onAdded,
}: {
  locationId: string;
  services: AdminService[];
  onAdded: () => void;
}) {
  const [name, setName] = useState('');
  const [serviceIds, setServiceIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);

  async function create(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setFailure(null);
    setAdded(null);
    try {
      await post(`/api/admin/locations/${locationId}/counters`, { name, serviceIds });
      setAdded(`Added ${name}. It starts closed, so open it when someone is there.`);
      setName('');
      setServiceIds([]);
      onAdded();
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="admin__card" aria-labelledby="add-counter-title">
      <h2 className="admin__card-title" id="add-counter-title">
        Add a counter
      </h2>

      <form onSubmit={(event) => void create(event)}>
        <div className="field">
          <label htmlFor="new-counter-name">Name</label>
          <input
            id="new-counter-name"
            value={name}
            maxLength={80}
            autoComplete="off"
            required
            onChange={(event) => setName(event.target.value)}
          />
        </div>

        <Lines
          name="new-counter-lines"
          services={services}
          chosen={serviceIds}
          onChange={setServiceIds}
        />

        <div className="admin__actions">
          <button type="submit" className="button" disabled={busy || serviceIds.length === 0}>
            Add the counter
          </button>
        </div>
      </form>

      {added ? <AdminNotice text={added} /> : null}
      {failure ? <AdminFailure text={failure} /> : null}
    </section>
  );
}

export function AdminCounters() {
  const { locations, failure, reload } = useAdminLocations();
  const [locationId, setLocationId] = useSelectedLocation(locations);
  const { detail, failure: detailFailure, reload: reloadDetail } = useAdminDetail(locationId);

  return (
    <AdminShell
      title="Counters"
      lede="A counter is a place someone serves from. It starts closed, and it can only close while nobody is being served there."
    >
      {failure ? <AdminFailure text={failure} /> : null}

      {locations.length === 0 && !failure ? (
        <p className="admin__empty">
          Add a location first, then come back to set up its counters.{' '}
          <a className="link-quiet" href="/admin/locations">
            Locations
          </a>
        </p>
      ) : null}

      <LocationSelect locations={locations} value={locationId} onChange={setLocationId} />

      {detailFailure ? <AdminFailure text={detailFailure} /> : null}

      {detail ? (
        <>
          {detail.services.length === 0 ? (
            <p className="admin__empty">This location has no service, so it cannot take numbers.</p>
          ) : null}

          {detail.counters.length === 0 ? (
            <p className="admin__empty">No counter is set up yet.</p>
          ) : null}

          {detail.counters.map((counter) => (
            <CounterEditor
              key={counter.id}
              counter={counter}
              services={detail.services}
              onSaved={() => {
                reloadDetail();
                reload();
              }}
            />
          ))}

          {detail.services.length > 0 ? (
            <AddCounter
              locationId={detail.location.id}
              services={detail.services}
              onAdded={() => {
                reloadDetail();
                reload();
              }}
            />
          ) : null}
        </>
      ) : null}
    </AdminShell>
  );
}
