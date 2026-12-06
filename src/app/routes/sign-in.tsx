import { useEffect, useState } from 'react';
import { ApiError, getJson, post } from '../api';

type State =
  | { kind: 'idle' }
  | { kind: 'working' }
  | { kind: 'error'; message: string }
  | { kind: 'needs-passkey' };

interface Options {
  options: unknown;
}

/**
 * Sign-in is a passkey ceremony in two calls: the server issues options and a
 * challenge, the authenticator signs it, and the server verifies against the
 * challenge it issued. Nothing here decides whether the person is allowed in.
 */
export function SignIn() {
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [setupOpen, setSetupOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [recovering, setRecovering] = useState(false);

  // A recovery session can do one thing, so the page offers exactly that.
  useEffect(() => {
    let live = true;
    getJson<{ restricted?: boolean }>('/api/me')
      .then((me) => {
        if (live && me.restricted === true) setState({ kind: 'needs-passkey' });
      })
      .catch(() => undefined);

    getJson<{ open: boolean }>('/api/setup')
      .then((status) => {
        if (live && status.open) setSetupOpen(true);
      })
      .catch(() => undefined);

    return () => {
      live = false;
    };
  }, []);

  async function signIn() {
    setBusy(true);
    try {
      const begin = await post<Options>('/api/auth/sign-in/begin');
      const { startAuthentication } = await import('@simplewebauthn/browser');
      const optionsJSON = begin.options as Parameters<typeof startAuthentication>[0]['optionsJSON'];
      const assertion = await startAuthentication({ optionsJSON });

      await post('/api/auth/sign-in/finish', assertion);
      window.location.assign('/');
    } catch (error) {
      setBusy(false);
      setState({
        kind: 'error',
        message:
          error instanceof ApiError
            ? error.message
            : 'That did not work. Try again, or use a recovery code.',
      });
    }
  }

  async function addPasskey() {
    setBusy(true);
    try {
      const begin = await post<Options>('/api/auth/passkey/begin');
      const { startRegistration } = await import('@simplewebauthn/browser');
      const optionsJSON = begin.options as Parameters<typeof startRegistration>[0]['optionsJSON'];
      const credential = await startRegistration({ optionsJSON });

      await post('/api/auth/passkey/finish', credential);
      window.location.assign('/');
    } catch (error) {
      setBusy(false);
      setState({
        kind: 'error',
        message: error instanceof ApiError ? error.message : 'That did not work. Try again.',
      });
    }
  }

  async function submitRecovery(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      await post('/api/auth/recovery', { code });
      setState({ kind: 'needs-passkey' });
    } catch (error) {
      setState({
        kind: 'error',
        message: error instanceof ApiError ? error.message : 'That code did not work.',
      });
    } finally {
      setBusy(false);
    }
  }

  if (state.kind === 'needs-passkey') {
    return (
      <div className="shell">
        <section className="sign-in">
          <p className="label">Staff</p>
          <h1>Add a passkey</h1>
          <div className="notice notice--signal" style={{ marginBottom: 'var(--space-4)' }}>
            That code is spent. Register a passkey now and this window becomes a normal session.
          </div>
          <div className="actions">
            <button
              type="button"
              className="button button--primary"
              onClick={addPasskey}
              disabled={busy}
            >
              {busy ? 'Checking' : 'Register a passkey'}
            </button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="shell">
      <section className="sign-in">
        <p className="label">Staff</p>
        <h1>Sign in</h1>
        <p>
          Use the passkey on this device, or the one stored in your password manager. There is no
          password to remember and none to leak.
        </p>

        <div className="actions">
          <button type="button" className="button button--primary" onClick={signIn} disabled={busy}>
            {busy ? 'Checking' : 'Sign in with a passkey'}
          </button>
          <button
            type="button"
            className="button button--quiet"
            onClick={() => setRecovering((open) => !open)}
            aria-expanded={recovering}
          >
            Use a recovery code
          </button>
        </div>

        {state.kind === 'error' ? (
          <div className="notice notice--stop" role="alert" style={{ marginTop: 'var(--space-4)' }}>
            {state.message}
          </div>
        ) : null}

        {recovering ? (
          <form onSubmit={submitRecovery} style={{ marginTop: 'var(--space-4)' }}>
            <div className="field">
              <label htmlFor="recovery-code">Recovery code</label>
              <input
                id="recovery-code"
                name="code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                autoComplete="one-time-code"
                spellCheck={false}
                placeholder="XXXX-XXXX"
                required
              />
              <span className="hint">One of the nine codes saved at setup. Each works once.</span>
            </div>
            <div className="actions">
              <button type="submit" className="button" disabled={busy}>
                Sign in with a code
              </button>
            </div>
          </form>
        ) : null}

        <p style={{ marginTop: 'var(--space-4)' }}>
          Lost the passkey? A recovery code signs you in once and asks you to register a new one.
        </p>

        {setupOpen ? (
          <p className="hint">
            No business here yet? <a href="/setup">Set up this business</a>
          </p>
        ) : null}
      </section>
    </div>
  );
}
