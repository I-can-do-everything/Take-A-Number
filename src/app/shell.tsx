import { Link, Outlet } from '@tanstack/react-router';
import { useState } from 'react';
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

export function Shell() {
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
          <Link to="/tokens">Design tokens</Link>
          <Link to="/sign-in">Staff sign-in</Link>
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
