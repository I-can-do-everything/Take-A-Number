import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { getJson, post } from './api';
import { readTheme, type Theme, writeTheme } from './router';

export function ThemeSwitch() {
  const [theme, setTheme] = useState<Theme>(readTheme);

  const change = (next: Theme) => {
    setTheme(next);
    writeTheme(next);
  };

  return (
    <fieldset className="theme-switch">
      <legend className="visually-hidden">Theme</legend>
      {(['light', 'dark'] as const).map((option) => (
        <button
          key={option}
          type="button"
          className="theme-switch__button"
          aria-pressed={theme === option}
          onClick={() => change(option)}
        >
          {option === 'light' ? 'Light' : 'Dark'}
        </button>
      ))}
    </fieldset>
  );
}

/**
 * The header only offers one of the two: an invitation to sign in, or a way out
 * of the session that is already open.
 */
function Account() {
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    let live = true;
    getJson('/api/me')
      .then(() => {
        if (live) setSignedIn(true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  async function signOut() {
    await post('/api/auth/sign-out').catch(() => undefined);
    window.location.assign('/');
  }

  if (!signedIn) {
    return <Link to="/sign-in">Staff sign-in</Link>;
  }

  return (
    <button type="button" onClick={signOut}>
      Sign out
    </button>
  );
}

export function Shell() {
  const bare = useRouterState({
    select: (state) =>
      state.location.pathname === '/display' ||
      state.location.pathname.startsWith('/kiosk/') ||
      state.location.pathname.endsWith('/board'),
  });

  // A kiosk, a wall display and a public board are one screen each, not sites
  // someone browses: no navigation away from what they exist for.
  if (bare) {
    return (
      <main id="main">
        <Outlet />
      </main>
    );
  }

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="band">
        <Link to="/" className="band__brand">
          <span className="band__name">Take a Number</span>
        </Link>
        <nav className="band__nav" aria-label="Main">
          <Link to="/console">Console</Link>
          <Link to="/tokens">Design tokens</Link>
          <Account />
          <ThemeSwitch />
        </nav>
      </header>
      <main id="main">
        <Outlet />
      </main>
      <footer className="footer">
        <div className="footer__inner">
          <div>
            <a href="https://github.com/I-can-do-everything">GitHub</a>
            <a href="https://www.linkedin.com/in/murtaza-qureshi/">LinkedIn</a>
            <a href="https://murtaza-qureshi.vercel.app/">murtaza-qureshi.vercel.app</a>
          </div>
          <p>Built by Murtaza Qureshi. Runs on Cloudflare's free plan.</p>
        </div>
      </footer>
    </>
  );
}
