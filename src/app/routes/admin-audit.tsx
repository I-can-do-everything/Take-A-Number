import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { getJson } from '../api';
import { type AdminAuditEntry, AdminFailure, AdminShell, message } from './admin-shared';

interface Filters {
  actor: string;
  action: string;
}

const EMPTY: Filters = { actor: '', action: '' };

function query(filters: Filters, limit = 100): string {
  const search = new URLSearchParams();
  if (filters.actor !== '') search.set('actor', filters.actor);
  if (filters.action !== '') search.set('action', filters.action);
  search.set('limit', String(limit));
  return search.toString();
}

export function AdminAudit() {
  const [entries, setEntries] = useState<AdminAuditEntry[]>([]);
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [draft, setDraft] = useState<Filters>(EMPTY);
  const [applied, setApplied] = useState<Filters>(EMPTY);
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const body = await getJson<{ entries: AdminAuditEntry[] }>(
        `/api/admin/audit?${query(applied)}`,
      );
      setEntries(body.entries);
      setFailure(null);
    } catch (error) {
      setFailure(message(error));
    }
  }, [applied]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    getJson<{ staff: { id: string; name: string }[] }>('/api/admin/staff')
      .then((body) => setPeople(body.staff))
      .catch(() => undefined);
  }, []);

  function apply(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setApplied(draft);
  }

  return (
    <AdminShell
      title="Audit log"
      lede="Every configuration change, who made it and when. Nothing here can be edited or deleted."
    >
      {failure ? <AdminFailure text={failure} /> : null}

      <form className="admin__card" onSubmit={apply}>
        <div className="admin__grid">
          <div className="field">
            <label htmlFor="audit-actor">Person</label>
            <select
              id="audit-actor"
              value={draft.actor}
              onChange={(event) => setDraft({ ...draft, actor: event.target.value })}
            >
              <option value="">Anyone</option>
              {people.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.name}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="audit-action">Action</label>
            <input
              id="audit-action"
              value={draft.action}
              maxLength={60}
              autoComplete="off"
              placeholder="location"
              onChange={(event) => setDraft({ ...draft, action: event.target.value })}
            />
            <span className="hint">Part of a name is enough, for example location or staff.</span>
          </div>
        </div>

        <div className="admin__actions">
          <button type="submit" className="button">
            Show these
          </button>
          <a className="button button--quiet" href={`/api/admin/audit.csv?${query(applied, 500)}`}>
            Download CSV
          </a>
        </div>
      </form>

      {entries.length === 0 && !failure ? (
        <p className="admin__empty">Nothing matches yet.</p>
      ) : null}

      {entries.length === 0 ? null : (
        <table className="admin__table">
          <caption className="hint">Newest first. The table shows the latest hundred rows.</caption>
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Person</th>
              <th scope="col">Action</th>
              <th scope="col">Target</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id}>
                <td>{new Date(entry.createdAt).toLocaleString()}</td>
                <td>{entry.actorName}</td>
                <td>
                  <code>{entry.action}</code>
                </td>
                <td>
                  {entry.targetType} <span className="hint">{entry.targetId.slice(0, 8)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </AdminShell>
  );
}
