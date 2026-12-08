import { useCallback, useEffect, useState } from 'react';
import { getJson, post } from '../api';
import {
  type AdminDisplay,
  AdminFailure,
  AdminNotice,
  AdminShell,
  LocationSelect,
  message,
  useAdminLocations,
  useSelectedLocation,
} from './admin-shared';

function when(epochMs: number | null): string {
  if (epochMs === null) return 'Never';
  return new Date(epochMs).toLocaleString();
}

function DisplayList({ locationId }: { locationId: string }) {
  const [displays, setDisplays] = useState<AdminDisplay[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const body = await getJson<{ displays: AdminDisplay[] }>(
        `/api/admin/locations/${locationId}/displays`,
      );
      setDisplays(body.displays);
      setFailure(null);
    } catch (error) {
      setFailure(message(error));
    }
  }, [locationId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function unpair(id: string): Promise<void> {
    setNotice(null);
    setFailure(null);
    try {
      await post(`/api/admin/displays/${id}/unpair`);
      setNotice('Unpaired. That screen stops showing the board on its next poll.');
      await load();
    } catch (error) {
      setFailure(message(error));
    }
  }

  return (
    <>
      {displays.length === 0 ? (
        <p className="admin__empty">No screen is paired to this location.</p>
      ) : null}

      {displays.map((display) => (
        <section className="admin__card" key={display.id}>
          <div className="admin__card-head">
            <h2 className="admin__card-title">{display.name}</h2>
            <p className="admin__code">Last seen {when(display.lastSeenAt)}</p>
          </div>
          <p className="hint">Paired {when(display.pairedAt)}</p>
          <div className="admin__actions">
            <button
              type="button"
              className="button button--quiet"
              onClick={() => void unpair(display.id)}
            >
              Unpair
            </button>
          </div>
        </section>
      ))}

      {notice ? <AdminNotice text={notice} /> : null}
      {failure ? <AdminFailure text={failure} /> : null}
    </>
  );
}

function PairDisplay({ locationId }: { locationId: string }) {
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function pair(): Promise<void> {
    setBusy(true);
    setCode(null);
    setFailure(null);
    try {
      const reply = await post<{ code: string }>('/api/displays', { locationId });
      setCode(reply.code);
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="admin__card" aria-labelledby="pair-title">
      <h2 className="admin__card-title" id="pair-title">
        Pair a display
      </h2>
      <p className="hint">
        On the display, tap the top-left corner five times, then type the code. It lasts two minutes
        and works once.
      </p>

      {code === null ? null : (
        <p className="admin__code">
          Code <strong>{code}</strong>
        </p>
      )}

      <div className="admin__actions">
        <button type="button" className="button" disabled={busy} onClick={() => void pair()}>
          {code === null ? 'Get a code' : 'Get a new code'}
        </button>
      </div>

      {failure ? <AdminFailure text={failure} /> : null}
    </section>
  );
}

export function AdminDisplays() {
  const { locations, failure } = useAdminLocations();
  const [locationId, setLocationId] = useSelectedLocation(locations);

  return (
    <AdminShell
      title="Displays"
      lede="A paired screen shows one location's board and nothing else. Pairing a new screen needs the code from here."
    >
      {failure ? <AdminFailure text={failure} /> : null}

      {locations.length === 0 && !failure ? (
        <p className="admin__empty">
          Add a location first, then come back to pair a screen.{' '}
          <a className="link-quiet" href="/admin/locations">
            Locations
          </a>
        </p>
      ) : null}

      <LocationSelect locations={locations} value={locationId} onChange={setLocationId} />

      {locationId === null ? null : (
        <>
          <DisplayList locationId={locationId} />
          <PairDisplay locationId={locationId} />
        </>
      )}
    </AdminShell>
  );
}
