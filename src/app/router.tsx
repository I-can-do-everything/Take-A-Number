import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { Console } from './routes/console';
import { Home } from './routes/home';
import { Invite } from './routes/invite';
import { Setup } from './routes/setup';
import { SignIn } from './routes/sign-in';
import { Tokens } from './routes/tokens';
import { Shell } from './shell';

export type Theme = 'light' | 'dark';

const STORAGE_KEY = 'tan-theme';

export function readTheme(): Theme {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === 'light' || stored === 'dark') return stored;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function writeTheme(theme: Theme): void {
  localStorage.setItem(STORAGE_KEY, theme);
  document.documentElement.dataset.theme = theme;
}

const rootRoute = createRootRoute({ component: Shell });

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: Home,
});

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sign-in',
  component: SignIn,
});

const tokensRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/tokens',
  component: Tokens,
});

export const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invite/$token',
  component: Invite,
});

const consoleRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/console',
  component: Console,
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/setup',
  component: Setup,
});

const routeTree = rootRoute.addChildren([
  homeRoute,
  consoleRoute,
  signInRoute,
  setupRoute,
  tokensRoute,
  inviteRoute,
]);

export const router = createRouter({ routeTree, defaultPreload: 'intent' });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
