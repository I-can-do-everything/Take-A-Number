import { useEffect, useState } from 'react';
import { ApiError, getJson, post } from '../api';
import { inviteRoute } from '../router';

interface Preview {
  businessName: string;
  role: 'owner' | 'manager' | 'agent';
  services: string[];
}

const ROLE_WORDS: Record<Preview['role'], string> = {
  owner: 'an owner',
  manager: 'a manager',
  agent: 'an agent',
};

/**
 * The invite link is only half the door: the person has to make a passkey here,
 * which is what binds the account to a device they hold.
 */
export function Invite() {
  const { token } = inviteRoute.useParams();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);

  useEffect(() => {
    let live = true;
    getJson<Preview>(`/api/invite/${encodeURIComponent(token)}`)
      .then((data) => {
        if (live) setPreview(data);
      })
      .catch((error: unknown) => {
        if (live) setFailure(error instanceof ApiError ? error.message : 'This link did not open.');
      });
    return () => {
      live = false;
    };
  }, [token]);

  async function accept(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setFailure(null);

    try {
      const begin = await post<{ options: unknown }>('/api/auth/register/begin', {
        token,
        name,
      });
      const { startRegistration } = await import('@simplewebauthn/browser');
      const optionsJSON = begin.options as Parameters<typeof startRegistration>[0]['optionsJSON'];
      const credential = await startRegistration({ optionsJSON });

      const done = await post<{ codes: string[] }>('/api/auth/register/finish', credential);
      setCodes(done.codes);
    } catch (error) {
      setFailure(
        error instanceof ApiError ? error.message : 'That did not work. Ask for a new link.',
      );
    } finally {
      setBusy(false);
    }
  }

  if (codes) {
    return (
      <div className="shell">
        <section className="sign-in">
          <p className="label">Join</p>
          <h1>Save these nine codes</h1>
          <p>Each one signs you in once if you lose your passkey. They are shown only now.</p>
          <ol className="codes">
            {codes.map((code) => (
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

  if (failure && !preview) {
    return (
      <div className="shell">
        <section className="sign-in">
          <p className="label">Join</p>
          <h1>That link will not work</h1>
          <div className="notice notice--stop" role="alert">
            {failure}
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="shell">
      <section className="sign-in">
        <p className="label">Join</p>
        <h1>{preview ? `Join ${preview.businessName}` : 'Join'}</h1>
        <p>
          {preview
            ? `You are joining as ${ROLE_WORDS[preview.role]}. Your name is what the queue and the wall display show.`
            : 'Reading the invite.'}
        </p>

        <form onSubmit={accept}>
          <div className="field">
            <label htmlFor="name">Your name</label>
            <input
              id="name"
              name="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="name"
              maxLength={80}
              required
            />
            <span className="hint">Short is fine. First name and initial, as on a name tag.</span>
          </div>

          <div className="actions">
            <button type="submit" className="button button--primary" disabled={busy || !preview}>
              {busy ? 'Waiting for the device' : 'Create a passkey and join'}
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
