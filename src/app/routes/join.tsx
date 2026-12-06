import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { ApiError, getJson, post } from '../api';

interface ServiceRow {
  id: string;
  name: string;
  slug: string;
  paused: boolean;
  waiting: number;
  waitCopy: string;
}

interface JoinInfo {
  location: { name: string; joinCode: string };
  locationOpen: boolean;
  services: ServiceRow[];
}

interface Existing {
  location: { name: string; joinCode: string };
}

/** The device id is what stops the same phone taking two places in one line. */
function deviceId(): string {
  const key = 'tan-device';
  const held = localStorage.getItem(key);
  if (held && held.length >= 16) return held;

  const fresh = crypto.randomUUID();
  localStorage.setItem(key, fresh);
  return fresh;
}

export function Join() {
  const { joinCode } = useParams({ from: '/$joinCode' });
  return <JoinScreen joinCode={joinCode} />;
}

export function JoinAtService() {
  const { joinCode, serviceSlug } = useParams({ from: '/$joinCode/$serviceSlug' });
  return <JoinScreen joinCode={joinCode} serviceSlug={serviceSlug} />;
}

/**
 * Joining is one screen with one decision: which line, and what to call you.
 * A single-service location skips the choice entirely, because the reason a
 * person is standing at a door is to get a number, not to fill in a form.
 */
function JoinScreen({ joinCode, serviceSlug }: { joinCode: string; serviceSlug?: string }) {
  const navigate = useNavigate();
  const [info, setInfo] = useState<JoinInfo | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [firstName, setFirstName] = useState('');
  const [already, setAlready] = useState(false);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let live = true;

    getJson<JoinInfo>(`/api/join/${encodeURIComponent(joinCode)}`)
      .then((body) => {
        if (!live) return;
        setInfo(body);

        const bySlug = serviceSlug
          ? body.services.find((row) => row.slug === serviceSlug)
          : undefined;
        const only = body.services.length === 1 ? body.services[0] : undefined;
        setChosen(bySlug?.id ?? only?.id ?? null);
      })
      .catch((error: unknown) => {
        if (!live) return;
        setMissing(true);
        setFailure(error instanceof ApiError ? error.message : 'That line could not be found.');
      });

    getJson<Existing>('/api/ticket')
      .then((body) => {
        if (live) setAlready(body.location.joinCode === joinCode);
      })
      .catch(() => undefined);

    return () => {
      live = false;
    };
  }, [joinCode, serviceSlug]);

  const service = info?.services.find((row) => row.id === chosen) ?? null;
  const paused =
    info !== null && info.services.length > 0 && info.services.every((row) => row.paused);

  async function join(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!service) {
      setFailure('Choose a line.');
      return;
    }

    setBusy(true);
    setFailure(null);
    try {
      await post(`/api/join/${encodeURIComponent(joinCode)}`, {
        serviceId: service.id,
        firstName: firstName.trim() === '' ? undefined : firstName.trim(),
        deviceId: deviceId(),
        source: 'qr',
      });
      await navigate({ to: '/ticket' });
    } catch (error) {
      setFailure(error instanceof ApiError ? error.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (already) {
    return (
      <div className="shell">
        <section className="join">
          <p className="label">{info?.location.name ?? 'Join the line'}</p>
          <h1 className="join__title">You are already in this line</h1>
          <p className="join__lede">Your number is waiting for you.</p>
          <Link to="/ticket" className="button button--primary">
            Show my number
          </Link>
        </section>
      </div>
    );
  }

  if (missing) {
    return (
      <div className="shell">
        <section className="join">
          <p className="label">Join the line</p>
          <h1 className="join__title">No line here</h1>
          <p className="join__lede">{failure ?? 'Check the code on the poster and try again.'}</p>
          <Link to="/" className="link-quiet">
            Back to the start
          </Link>
        </section>
      </div>
    );
  }

  if (!info) {
    return (
      <div className="shell">
        <section className="join">
          <p className="label">Join the line</p>
          <p className="join__lede">Loading the line.</p>
        </section>
      </div>
    );
  }

  if (paused) {
    return (
      <div className="shell">
        <section className="join">
          <p className="label">{info.location.name}</p>
          <h1 className="join__title">This line is paused</h1>
          <p className="join__lede">Ask the desk. Numbers open again when the desk resumes.</p>
        </section>
      </div>
    );
  }

  if (!info.locationOpen) {
    return (
      <div className="shell">
        <section className="join">
          <p className="label">{info.location.name}</p>
          <h1 className="join__title">This location is closed</h1>
          <p className="join__lede">It takes numbers again during opening hours.</p>
        </section>
      </div>
    );
  }

  return (
    <div className="shell">
      <section className="join">
        <p className="label">{info.location.name}</p>
        <h1 className="join__title">Join the line</h1>
        <p className="join__lede">
          Take a number and wait somewhere comfortable. The screen keeps your place.
        </p>

        <form onSubmit={(event) => void join(event)}>
          {info.services.length > 1 ? (
            <fieldset className="join__services">
              <legend className="label">Line</legend>
              {info.services.map((row) => (
                <label key={row.id} className="join__service">
                  <span className="join__choice">
                    <input
                      type="radio"
                      name="service"
                      value={row.id}
                      checked={chosen === row.id}
                      onChange={() => setChosen(row.id)}
                    />
                    {row.name}
                  </span>
                  <span className="join__wait">{row.waitCopy}</span>
                </label>
              ))}
            </fieldset>
          ) : (
            <p className="join__single">
              <span>{info.services[0]?.name ?? 'The line'}</span>
              <span className="join__wait">{info.services[0]?.waitCopy ?? ''}</span>
            </p>
          )}

          <div className="field">
            <label htmlFor="first-name">First name (optional)</label>
            <input
              id="first-name"
              name="firstName"
              value={firstName}
              maxLength={40}
              autoComplete="given-name"
              onChange={(event) => setFirstName(event.target.value)}
            />
            <p className="hint">Only the desk sees this.</p>
          </div>

          {failure ? (
            <p className="notice notice--stop" role="alert">
              {failure}
            </p>
          ) : null}

          <div className="actions">
            <button type="submit" className="button button--primary" disabled={busy || !service}>
              {busy ? 'Joining' : 'Join the line'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
