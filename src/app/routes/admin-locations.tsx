import { type FormEvent, useState } from 'react';
import { post } from '../api';
import {
  AdminFailure,
  type AdminLocationSummary,
  AdminNotice,
  AdminShell,
  message,
  useAdminLocations,
} from './admin-shared';

function LocationEditor({
  location,
  onSaved,
}: {
  location: AdminLocationSummary;
  onSaved: () => void;
}) {
  const [name, setName] = useState(location.name);
  const [address, setAddress] = useState(location.address ?? '');
  const [timeZone, setTimeZone] = useState(location.timeZone);
  const [code, setCode] = useState(location.joinCode);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const id = `location-${location.id}`;

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    setFailure(null);
    try {
      await post(`/api/admin/locations/${location.id}`, {
        name,
        address: address.trim() === '' ? null : address,
        timeZone,
      });
      setNotice('Saved.');
      onSaved();
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  }

  async function toggleBoard(): Promise<void> {
    setBusy(true);
    setNotice(null);
    setFailure(null);
    try {
      const enabled = !location.publicBoard;
      await post(`/api/admin/locations/${location.id}/public-board`, { enabled });
      setNotice(
        enabled
          ? `The board is public. Anyone with ${location.joinCode}/board can see the numbers.`
          : 'The board is off. Only staff and paired displays see the numbers.',
      );
      onSaved();
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  }

  async function regenerate(): Promise<void> {
    setBusy(true);
    setNotice(null);
    setFailure(null);
    try {
      const reply = await post<{ joinCode: string }>(
        `/api/admin/locations/${location.id}/join-code`,
      );
      setCode(reply.joinCode);
      setNotice('New join code. Print the poster again, because the old one stopped working.');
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
          {location.name}
        </h2>
        <p className="admin__code">
          Join code <strong>{code}</strong>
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
            <label htmlFor={`${id}-address`}>Address</label>
            <input
              id={`${id}-address`}
              value={address}
              maxLength={200}
              autoComplete="street-address"
              onChange={(event) => setAddress(event.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor={`${id}-zone`}>Time zone</label>
            <input
              id={`${id}-zone`}
              value={timeZone}
              maxLength={60}
              autoComplete="off"
              spellCheck={false}
              required
              onChange={(event) => setTimeZone(event.target.value)}
            />
            <span className="hint">Numbers reset at midnight in this time zone.</span>
          </div>
        </div>

        <div className="admin__actions">
          <button type="submit" className="button" disabled={busy}>
            Save
          </button>
          <button
            type="button"
            className="button button--quiet"
            onClick={() => void regenerate()}
            disabled={busy}
          >
            New join code
          </button>
        </div>
      </form>

      <div className="admin__actions">
        <button
          type="button"
          className="button button--quiet"
          onClick={() => void toggleBoard()}
          disabled={busy}
        >
          {location.publicBoard ? 'Turn off the public board' : 'Turn on the public board'}
        </button>
        {location.publicBoard ? (
          <a
            className="link-quiet"
            href={`/${location.joinCode}/board`}
            target="_blank"
            rel="noreferrer"
          >
            Open the board
          </a>
        ) : (
          <span className="hint">Off by default. It shows numbers, never names or waits.</span>
        )}
      </div>

      {notice ? <AdminNotice text={notice} /> : null}
      {failure ? <AdminFailure text={failure} /> : null}
    </section>
  );
}

function AddLocation({ onAdded }: { onAdded: () => void }) {
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [timeZone, setTimeZone] = useState(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return 'UTC';
    }
  });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);

  async function create(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setFailure(null);
    setAdded(null);
    try {
      const reply = await post<{ location: { name: string; joinCode: string } }>(
        '/api/admin/locations',
        { name, address: address.trim() === '' ? undefined : address, timeZone },
      );
      setAdded(`Added ${reply.location.name} with the code ${reply.location.joinCode}.`);
      setName('');
      setAddress('');
      onAdded();
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="admin__card" aria-labelledby="add-location-title">
      <h2 className="admin__card-title" id="add-location-title">
        Add a location
      </h2>

      <form onSubmit={(event) => void create(event)}>
        <div className="admin__grid">
          <div className="field">
            <label htmlFor="new-location-name">Name</label>
            <input
              id="new-location-name"
              value={name}
              maxLength={80}
              autoComplete="organization"
              required
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="new-location-address">Address</label>
            <input
              id="new-location-address"
              value={address}
              maxLength={200}
              autoComplete="street-address"
              onChange={(event) => setAddress(event.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="new-location-zone">Time zone</label>
            <input
              id="new-location-zone"
              value={timeZone}
              maxLength={60}
              autoComplete="off"
              spellCheck={false}
              required
              onChange={(event) => setTimeZone(event.target.value)}
            />
            <span className="hint">The join code is made from the name.</span>
          </div>
        </div>

        <div className="admin__actions">
          <button type="submit" className="button" disabled={busy}>
            Add the location
          </button>
        </div>
      </form>

      {added ? <AdminNotice text={added} /> : null}
      {failure ? <AdminFailure text={failure} /> : null}
    </section>
  );
}

export function AdminLocations() {
  const { locations, failure, reload } = useAdminLocations();

  return (
    <AdminShell
      title="Locations"
      lede="Each location has its own join code and its own line. Regenerating a code stops the old poster from working. A public board shows the numbers to anyone with the link until it is turned off."
    >
      {failure ? <AdminFailure text={failure} /> : null}

      {locations.length === 0 && !failure ? (
        <p className="admin__empty">No location is set up yet. Add the first one below.</p>
      ) : null}

      {locations.map((location) => (
        <LocationEditor
          key={`${location.id}-${location.joinCode}`}
          location={location}
          onSaved={reload}
        />
      ))}

      <AddLocation onAdded={reload} />
    </AdminShell>
  );
}
