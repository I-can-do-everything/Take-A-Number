import { useState } from 'react';

type State = { kind: 'idle' } | { kind: 'working' } | { kind: 'error'; message: string };

/**
 * Sign-in is a passkey ceremony in two calls: the server issues options and a
 * challenge, the authenticator signs it, and the server verifies against the
 * challenge it issued. Nothing here decides whether the person is allowed in.
 */
export function SignIn() {
  const [state, setState] = useState<State>({ kind: 'idle' });

  async function signIn() {
    setState({ kind: 'working' });
    try {
      const begin = await fetch('/api/auth/sign-in/begin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
      });
      if (!begin.ok) throw new Error('begin failed');

      const { options } = (await begin.json()) as {
        options: { publicKey: PublicKeyCredentialRequestOptionsJSON };
      };

      const { startAuthentication } = await import('@simplewebauthn/browser');
      const assertion = await startAuthentication({ optionsJSON: options.publicKey });

      const finish = await fetch('/api/auth/sign-in/finish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(assertion),
      });

      if (!finish.ok) throw new Error('finish failed');
      window.location.assign('/');
    } catch {
      setState({
        kind: 'error',
        message: 'That did not work. Try again, or use a recovery code.',
      });
    }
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
          <button
            type="button"
            className="button button--primary"
            onClick={signIn}
            disabled={state.kind === 'working'}
          >
            {state.kind === 'working' ? 'Checking' : 'Sign in with a passkey'}
          </button>
        </div>

        {state.kind === 'error' ? (
          <div className="notice notice--stop" role="alert" style={{ marginTop: 'var(--space-4)' }}>
            {state.message}
          </div>
        ) : null}

        <p style={{ marginTop: 'var(--space-4)' }}>
          Lost the passkey? A recovery code signs you in once and asks you to register a new one.
        </p>
      </section>
    </div>
  );
}

interface PublicKeyCredentialRequestOptionsJSON {
  challenge: string;
  rpId?: string;
  allowCredentials?: { id: string; type: 'public-key' }[];
  userVerification?: 'required' | 'preferred' | 'discouraged';
  timeout?: number;
}
