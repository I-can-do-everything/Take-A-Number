import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { getJson, post } from '../api';
import { AdminFailure, AdminNotice, AdminShell, message } from './admin-shared';

interface Delivery {
  id: string;
  event: string;
  status: string;
  responseStatus: number | null;
  attempt: number;
  createdAt: number;
}

interface Endpoint {
  id: string;
  url: string;
  events: string[];
  active: boolean;
  failures: number;
  createdAt: number;
  deliveries: Delivery[];
}

interface WebhooksBody {
  events: string[];
  endpoints: Endpoint[];
}

export function AdminWebhooks() {
  const [body, setBody] = useState<WebhooksBody | null>(null);
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>([]);
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const reply = await getJson<WebhooksBody>('/api/admin/webhooks');
      setBody(reply);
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
    setSecret(null);
    setNotice(null);
    setFailure(null);
    try {
      const reply = await post<{ secret: string }>('/api/admin/webhooks', { url, events });
      setSecret(reply.secret);
      setUrl('');
      setEvents([]);
      await load();
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  }

  async function act(path: string, said: string): Promise<void> {
    setNotice(null);
    setFailure(null);
    try {
      await post(path);
      setNotice(said);
      await load();
    } catch (error) {
      setFailure(message(error));
    }
  }

  return (
    <AdminShell
      title="Webhooks"
      lede="When a ticket ends, this product posts the event to your address and signs it, so your side can check it came from here."
    >
      {failure ? <AdminFailure text={failure} /> : null}

      <section className="admin__card" aria-labelledby="new-webhook-title">
        <h2 className="admin__card-title" id="new-webhook-title">
          Add an endpoint
        </h2>

        <form onSubmit={(event) => void create(event)}>
          <div className="field">
            <label htmlFor="webhook-url">Address</label>
            <input
              id="webhook-url"
              value={url}
              maxLength={500}
              autoComplete="off"
              inputMode="url"
              placeholder="https://example.com/tan"
              required
              onChange={(event) => setUrl(event.target.value)}
            />
          </div>

          <fieldset className="admin__checks">
            <legend>Events</legend>
            {(body?.events ?? []).map((event) => (
              <label className="admin__check" key={event}>
                <input
                  type="checkbox"
                  value={event}
                  checked={events.includes(event)}
                  onChange={(change) =>
                    setEvents(
                      change.target.checked
                        ? [...events, event]
                        : events.filter((held) => held !== event),
                    )
                  }
                />
                {event}
              </label>
            ))}
          </fieldset>

          <div className="admin__actions">
            <button type="submit" className="button" disabled={busy || events.length === 0}>
              Add the endpoint
            </button>
          </div>
        </form>

        {secret ? (
          <AdminNotice text={`Copy this signing secret now. It is not shown again: ${secret}`} />
        ) : null}
        <p className="hint">
          Each request carries X-TakeANumber-Signature: t=seconds,v1=signature, where the signature
          is an HMAC-SHA256 of the timestamp, a dot, and the exact body, keyed with the secret.
        </p>
      </section>

      {notice ? <AdminNotice text={notice} /> : null}

      {body && body.endpoints.length === 0 ? (
        <p className="admin__empty">No endpoint is set up yet.</p>
      ) : null}

      {(body?.endpoints ?? []).map((endpoint) => (
        <section className="admin__card" key={endpoint.id} aria-labelledby={`hook-${endpoint.id}`}>
          <div className="admin__card-head">
            <h2 className="admin__card-title" id={`hook-${endpoint.id}`}>
              <code>{endpoint.url}</code>
            </h2>
            <p className="admin__code">
              {endpoint.active ? 'Active' : 'Stopped'} · {endpoint.failures} failures
            </p>
          </div>

          <p className="hint">Events: {endpoint.events.join(', ')}</p>

          <div className="admin__actions">
            <button
              type="button"
              className="button"
              onClick={() =>
                void act(`/api/admin/webhooks/${endpoint.id}/test`, 'A test delivery is queued.')
              }
            >
              Send a test
            </button>
            {endpoint.active ? (
              <button
                type="button"
                className="button button--quiet"
                onClick={() =>
                  void act(`/api/admin/webhooks/${endpoint.id}/revoke`, 'That endpoint stopped.')
                }
              >
                Stop sending
              </button>
            ) : null}
          </div>

          {endpoint.deliveries.length === 0 ? (
            <p className="hint">Nothing has been sent yet.</p>
          ) : (
            <table className="admin__table">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Event</th>
                  <th scope="col">Status</th>
                  <th scope="col">Attempt</th>
                </tr>
              </thead>
              <tbody>
                {endpoint.deliveries.map((delivery) => (
                  <tr key={delivery.id}>
                    <td>{new Date(delivery.createdAt).toLocaleString()}</td>
                    <td>
                      <code>{delivery.event}</code>
                    </td>
                    <td>
                      {delivery.status}
                      {delivery.responseStatus === null ? '' : ` (${delivery.responseStatus})`}
                    </td>
                    <td>{delivery.attempt}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ))}
    </AdminShell>
  );
}
