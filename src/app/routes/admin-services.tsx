import { type FormEvent, useState } from 'react';
import { post } from '../api';
import {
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

function ServiceEditor({ service, onSaved }: { service: AdminService; onSaved: () => void }) {
  const [name, setName] = useState(service.name);
  const [prefix, setPrefix] = useState(service.prefix);
  const [active, setActive] = useState(service.active);
  const [noShow, setNoShow] = useState(String(service.noShowSeconds));
  const [capacity, setCapacity] = useState(
    service.capacityPerDay === null ? '' : String(service.capacityPerDay),
  );
  const [serviceSeconds, setServiceSeconds] = useState(
    service.serviceSecondsOverride === null ? '' : String(service.serviceSecondsOverride),
  );
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const id = `service-${service.id}`;

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    setFailure(null);
    try {
      await post(`/api/admin/services/${service.id}`, {
        name,
        prefix,
        active,
        noShowSeconds: Number(noShow),
        capacityPerDay: capacity.trim() === '' ? null : Number(capacity),
        serviceSecondsOverride: serviceSeconds.trim() === '' ? null : Number(serviceSeconds),
      });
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
          {service.name}
        </h2>
        <p className="admin__code">
          Numbers look like <strong>{prefix}-014</strong>
        </p>
      </div>

      <form onSubmit={(event) => void save(event)}>
        <div className="admin__grid">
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

          <div className="field">
            <label htmlFor={`${id}-prefix`}>Prefix</label>
            <input
              id={`${id}-prefix`}
              value={prefix}
              maxLength={2}
              autoComplete="off"
              required
              onChange={(event) => setPrefix(event.target.value.toUpperCase())}
            />
            <span className="hint">One or two letters, so two lines stay apart.</span>
          </div>

          <div className="field">
            <label htmlFor={`${id}-no-show`}>No-show timeout in seconds</label>
            <input
              id={`${id}-no-show`}
              type="number"
              min={60}
              max={600}
              value={noShow}
              required
              onChange={(event) => setNoShow(event.target.value)}
            />
            <span className="hint">Between 60 and 600 seconds after a call.</span>
          </div>

          <div className="field">
            <label htmlFor={`${id}-capacity`}>Capacity per day</label>
            <input
              id={`${id}-capacity`}
              type="number"
              min={1}
              max={100000}
              value={capacity}
              onChange={(event) => setCapacity(event.target.value)}
            />
            <span className="hint">Leave blank for no limit.</span>
          </div>

          <div className="field">
            <label htmlFor={`${id}-seconds`}>Average service time in seconds</label>
            <input
              id={`${id}-seconds`}
              type="number"
              min={30}
              max={36000}
              value={serviceSeconds}
              onChange={(event) => setServiceSeconds(event.target.value)}
            />
            <span className="hint">Leave blank to use the measured average.</span>
          </div>
        </div>

        <div className="admin__check">
          <input
            id={`${id}-active`}
            type="checkbox"
            checked={active}
            onChange={(event) => setActive(event.target.checked)}
          />
          <label htmlFor={`${id}-active`}>Taking numbers</label>
        </div>

        <div className="admin__actions">
          <button type="submit" className="button" disabled={busy}>
            Save
          </button>
        </div>
      </form>

      {notice ? <AdminNotice text={notice} /> : null}
      {failure ? <AdminFailure text={failure} /> : null}
    </section>
  );
}

function AddService({ locationId, onAdded }: { locationId: string; onAdded: () => void }) {
  const [name, setName] = useState('');
  const [prefix, setPrefix] = useState('A');
  const [noShow, setNoShow] = useState('120');
  const [capacity, setCapacity] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);

  async function create(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setFailure(null);
    setAdded(null);
    try {
      await post(`/api/admin/locations/${locationId}/services`, {
        name,
        prefix,
        noShowSeconds: Number(noShow),
        capacityPerDay: capacity.trim() === '' ? null : Number(capacity),
        serviceSecondsOverride: null,
      });
      setAdded(`Added ${name}.`);
      setName('');
      onAdded();
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="admin__card" aria-labelledby="add-service-title">
      <h2 className="admin__card-title" id="add-service-title">
        Add a service
      </h2>

      <form onSubmit={(event) => void create(event)}>
        <div className="admin__grid">
          <div className="field">
            <label htmlFor="new-service-name">Name</label>
            <input
              id="new-service-name"
              value={name}
              maxLength={80}
              autoComplete="off"
              required
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="new-service-prefix">Prefix</label>
            <input
              id="new-service-prefix"
              value={prefix}
              maxLength={2}
              autoComplete="off"
              required
              onChange={(event) => setPrefix(event.target.value.toUpperCase())}
            />
          </div>

          <div className="field">
            <label htmlFor="new-service-no-show">No-show timeout in seconds</label>
            <input
              id="new-service-no-show"
              type="number"
              min={60}
              max={600}
              value={noShow}
              required
              onChange={(event) => setNoShow(event.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="new-service-capacity">Capacity per day</label>
            <input
              id="new-service-capacity"
              type="number"
              min={1}
              max={100000}
              value={capacity}
              onChange={(event) => setCapacity(event.target.value)}
            />
            <span className="hint">Leave blank for no limit.</span>
          </div>
        </div>

        <div className="admin__actions">
          <button type="submit" className="button" disabled={busy}>
            Add the service
          </button>
        </div>
      </form>

      {added ? <AdminNotice text={added} /> : null}
      {failure ? <AdminFailure text={failure} /> : null}
    </section>
  );
}

export function AdminServices() {
  const { locations, failure, reload } = useAdminLocations();
  const [locationId, setLocationId] = useSelectedLocation(locations);
  const { detail, failure: detailFailure, reload: reloadDetail } = useAdminDetail(locationId);

  return (
    <AdminShell
      title="Services"
      lede="A service is one line at one location. The prefix is what separates its numbers from another line's on the same screen."
    >
      {failure ? <AdminFailure text={failure} /> : null}

      {locations.length === 0 && !failure ? (
        <p className="admin__empty">
          Add a location first, then come back to give it a line.{' '}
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
            <p className="admin__empty">This location has no service yet.</p>
          ) : null}

          {detail.services.map((service) => (
            <ServiceEditor key={service.id} service={service} onSaved={reloadDetail} />
          ))}

          <AddService
            locationId={detail.location.id}
            onAdded={() => {
              reloadDetail();
              reload();
            }}
          />
        </>
      ) : null}
    </AdminShell>
  );
}
