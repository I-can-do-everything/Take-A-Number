import { useEffect, useState } from 'react';
import { servicePrefix, slugify } from '../../core/setup';
import { ApiError, getJson, post } from '../api';

interface Done {
  codes: string[];
  joinCode: string;
  business: { name: string };
}

/**
 * Setup is three steps on one page, not a wizard: the owner can see the whole
 * shape of what they are creating before they commit to it.
 */
export function Setup() {
  const [businessName, setBusinessName] = useState('');
  const [timeZone, setTimeZone] = useState(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return 'UTC';
    }
  });
  const [locationName, setLocationName] = useState('');
  const [serviceName, setServiceName] = useState('');
  const [prefix, setPrefix] = useState('A');
  const [name, setName] = useState('');

  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [closed, setClosed] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  useEffect(() => {
    let live = true;
    getJson<{ open: boolean }>('/api/setup')
      .then((status) => {
        if (live && !status.open) {
          setClosed('This installation already has a business. Sign in instead.');
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const resolvedService = serviceName.trim() || locationName.trim() || 'Service';
  const joinCode = slugify(locationName || 'your location');
  const shownPrefix = servicePrefix(prefix, resolvedService);

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setFailure(null);

    try {
      const begin = await post<{ options: unknown }>('/api/setup/begin', {
        businessName,
        timeZone,
        locationName,
        serviceName: resolvedService,
        prefix: shownPrefix,
        name,
      });

      const { startRegistration } = await import('@simplewebauthn/browser');
      const optionsJSON = begin.options as Parameters<typeof startRegistration>[0]['optionsJSON'];
      const credential = await startRegistration({ optionsJSON });

      const result = await post<Done>('/api/setup/finish', credential);
      setDone(result);
    } catch (error) {
      setFailure(
        error instanceof ApiError ? error.message : 'That did not work. Try again in a moment.',
      );
    } finally {
      setBusy(false);
    }
  }

  if (closed) {
    return (
      <div className="shell">
        <section className="sign-in">
          <p className="label">Setup</p>
          <h1>The line already has an owner</h1>
          <p>{closed}</p>
          <div className="actions">
            <a className="button button--primary" href="/sign-in">
              Staff sign-in
            </a>
          </div>
        </section>
      </div>
    );
  }

  if (done) {
    return (
      <div className="shell">
        <section className="sign-in">
          <p className="label">Setup</p>
          <h1>Save these nine codes</h1>
          <p>
            Each one signs you in once if you lose your passkey. They are shown only now. The join
            code for {done.business.name} is <strong>{done.joinCode}</strong>.
          </p>
          <ol className="codes">
            {done.codes.map((code) => (
              <li key={code}>
                <code>{code}</code>
              </li>
            ))}
          </ol>
          <div className="actions">
            <a className="button button--primary" href="/">
              I have saved them
            </a>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="shell">
      <section className="sign-in">
        <p className="label">Setup</p>
        <h1>Set up this business</h1>
        <p>
          The first person to finish this becomes the owner, with a passkey instead of a password,
          and gets the recovery codes.
        </p>

        <form onSubmit={create}>
          <fieldset className="steps">
            <legend className="visually-hidden">The business</legend>
            <p className="label">Step 1</p>

            <div className="field">
              <label htmlFor="business-name">Business name</label>
              <input
                id="business-name"
                value={businessName}
                onChange={(event) => setBusinessName(event.target.value)}
                autoComplete="organization"
                maxLength={80}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="time-zone">Time zone</label>
              <input
                id="time-zone"
                value={timeZone}
                onChange={(event) => setTimeZone(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                required
              />
              <span className="hint">Your queue numbers reset at midnight in this time zone.</span>
            </div>
          </fieldset>

          <fieldset className="steps">
            <legend className="visually-hidden">The first location</legend>
            <p className="label">Step 2</p>

            <div className="field">
              <label htmlFor="location-name">First location</label>
              <input
                id="location-name"
                value={locationName}
                onChange={(event) => setLocationName(event.target.value)}
                autoComplete="off"
                maxLength={80}
                required
              />
              <span className="hint">
                This is the code customers type to join: <strong>{joinCode}</strong>
              </span>
            </div>
          </fieldset>

          <fieldset className="steps">
            <legend className="visually-hidden">The first service</legend>
            <p className="label">Step 3</p>

            <div className="field">
              <label htmlFor="service-name">First service</label>
              <input
                id="service-name"
                value={serviceName}
                onChange={(event) => setServiceName(event.target.value)}
                placeholder={locationName || 'Haircut'}
                autoComplete="off"
                maxLength={80}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="service-prefix">Number prefix</label>
              <input
                id="service-prefix"
                value={prefix}
                onChange={(event) => setPrefix(event.target.value)}
                autoComplete="off"
                maxLength={1}
                required
              />
              <span className="hint">
                Numbers look like {shownPrefix}-014. The prefix keeps two services apart.
              </span>
            </div>
          </fieldset>

          <fieldset className="steps">
            <legend className="visually-hidden">You</legend>
            <p className="label">You</p>

            <div className="field">
              <label htmlFor="owner-name">Your name</label>
              <input
                id="owner-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                autoComplete="name"
                maxLength={80}
                required
              />
              <span className="hint">What the console and the audit log show.</span>
            </div>
          </fieldset>

          <div className="actions">
            <button type="submit" className="button button--primary" disabled={busy}>
              {busy ? 'Waiting for the device' : 'Create the line'}
            </button>
          </div>
        </form>

        {failure ? (
          <div className="notice notice--stop" role="alert" style={{ marginTop: 'var(--space-4)' }}>
            {failure}
          </div>
        ) : null}
      </section>
    </div>
  );
}
