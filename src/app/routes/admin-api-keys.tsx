import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { getJson, post } from '../api';
import { AdminFailure, AdminNotice, AdminShell, message } from './admin-shared';

interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  scope: 'read' | 'write';
  createdAt: number;
  lastUsedAt: number | null;
}

function when(epochMs: number | null): string {
  return epochMs === null ? 'Never' : new Date(epochMs).toLocaleString();
}

export function AdminApiKeys() {
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<'read' | 'write'>('read');
  const [fresh, setFresh] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const body = await getJson<{ keys: ApiKey[] }>('/api/admin/api-keys');
      setKeys(body.keys);
      setFailure(null);
    } catch (error) {
      setFailure(message(error));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function create(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setFresh(null);
    setNotice(null);
    setFailure(null);
    try {
      const reply = await post<{ key: string }>('/api/admin/api-keys', { name, scope });
      setFresh(reply.key);
      setName('');
      await load();
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string): Promise<void> {
    setNotice(null);
    setFailure(null);
    try {
      await post(`/api/admin/api-keys/${id}/revoke`);
      setNotice('Revoked. Anything using that key stops working now.');
      await load();
    } catch (error) {
      setFailure(message(error));
    }
  }

  return (
    <AdminShell
      title="API keys"
      lede="A key lets one of your own systems read a queue, or add a walk-in. A read key cannot change anything."
    >
      <p className="hint">
        The endpoints and their bodies are described in the{' '}
        <a className="link-quiet" href="/api/v1/openapi.json">
          OpenAPI document
        </a>
        .
      </p>
      {failure ? <AdminFailure text={failure} /> : null}

      <section className="admin__card" aria-labelledby="new-key-title">
        <h2 className="admin__card-title" id="new-key-title">
          Make a key
        </h2>

        <form onSubmit={(event) => void create(event)}>
          <div className="admin__grid">
            <div className="field">
              <label htmlFor="key-name">Name</label>
              <input
                id="key-name"
                value={name}
                maxLength={80}
                autoComplete="off"
                placeholder="Booking system"
                required
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="key-scope">Scope</label>
              <select
                id="key-scope"
                value={scope}
                onChange={(event) => setScope(event.target.value as 'read' | 'write')}
              >
                <option value="read">read</option>
                <option value="write">write</option>
              </select>
            </div>
          </div>

          <div className="admin__actions">
            <button type="submit" className="button" disabled={busy}>
              Make the key
            </button>
          </div>
        </form>

        {fresh ? <AdminNotice text={`Copy this now. It is not shown again: ${fresh}`} /> : null}
        {notice ? <AdminNotice text={notice} /> : null}
      </section>

      {keys.length === 0 ? <p className="admin__empty">No key has been made yet.</p> : null}

      {keys.length === 0 ? null : (
        <table className="admin__table">
          <caption className="hint">
            The prefix is the part of the key you can recognise later. The rest is only ever stored
            as a hash.
          </caption>
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Prefix</th>
              <th scope="col">Scope</th>
              <th scope="col">Created</th>
              <th scope="col">Last used</th>
              <th scope="col">Action</th>
            </tr>
          </thead>
          <tbody>
            {keys.map((key) => (
              <tr key={key.id}>
                <td>{key.name}</td>
                <td>
                  <code>tan_{key.prefix}</code>
                </td>
                <td>{key.scope}</td>
                <td>{when(key.createdAt)}</td>
                <td>{when(key.lastUsedAt)}</td>
                <td>
                  <button
                    type="button"
                    className="button button--quiet"
                    onClick={() => void revoke(key.id)}
                  >
                    Revoke
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </AdminShell>
  );
}
