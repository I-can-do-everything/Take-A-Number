import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
} from '@tanstack/react-router';
import { PublicBoard } from './routes/board';
import { Console } from './routes/console';
import { Display } from './routes/display';
import { Home } from './routes/home';
import { Invite } from './routes/invite';
import { Join, JoinAtService, Kiosk } from './routes/join';
import { Poster } from './routes/poster';
import { Setup } from './routes/setup';
import { SignIn } from './routes/sign-in';
import { Ticket } from './routes/ticket';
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

/** The admin screens are split out, so a customer never downloads them. */
const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin',
  beforeLoad: () => {
    throw redirect({ to: '/admin/overview' });
  },
});

const adminOverviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/overview',
  component: lazyRouteComponent(() => import('./routes/admin-overview'), 'AdminOverview'),
});

const adminAnalyticsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/analytics',
  component: lazyRouteComponent(() => import('./routes/admin-analytics'), 'AdminAnalytics'),
});

const adminLocationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/locations',
  component: lazyRouteComponent(() => import('./routes/admin-locations'), 'AdminLocations'),
});

const adminServicesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/services',
  component: lazyRouteComponent(() => import('./routes/admin-services'), 'AdminServices'),
});

const adminCountersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/counters',
  component: lazyRouteComponent(() => import('./routes/admin-counters'), 'AdminCounters'),
});

const adminHoursRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/hours',
  component: lazyRouteComponent(() => import('./routes/admin-hours'), 'AdminHours'),
});

const adminStaffRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/staff',
  component: lazyRouteComponent(() => import('./routes/admin-staff'), 'AdminStaff'),
});

const adminDisplaysRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/displays',
  component: lazyRouteComponent(() => import('./routes/admin-displays'), 'AdminDisplays'),
});

const adminApiKeysRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/api-keys',
  component: lazyRouteComponent(() => import('./routes/admin-api-keys'), 'AdminApiKeys'),
});

const adminWebhooksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/webhooks',
  component: lazyRouteComponent(() => import('./routes/admin-webhooks'), 'AdminWebhooks'),
});

const adminAuditRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin/audit',
  component: lazyRouteComponent(() => import('./routes/admin-audit'), 'AdminAudit'),
});

/** A customer lands on the join code itself, which is what the poster shows. */
const joinRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/$joinCode',
  component: Join,
});

const joinServiceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/$joinCode/$serviceSlug',
  component: JoinAtService,
});

/** The board is a public page, so it is not behind the display token. */
const publicBoardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/$joinCode/board',
  component: PublicBoard,
});

/** A screen on a wall has no navigation and no staff chrome at all. */
const displayRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/display',
  component: Display,
});

/** A tablet in a doorway shows the same screen without the staff header. */
const kioskRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/kiosk/$joinCode',
  component: Kiosk,
});

/** The sheet on the door is its own page, so a browser can print it alone. */
const posterRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/poster/$joinCode',
  component: Poster,
});

const ticketRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/ticket',
  component: Ticket,
});

const routeTree = rootRoute.addChildren([
  homeRoute,
  consoleRoute,
  signInRoute,
  setupRoute,
  adminRoute,
  adminOverviewRoute,
  adminAnalyticsRoute,
  adminLocationsRoute,
  adminServicesRoute,
  adminCountersRoute,
  adminHoursRoute,
  adminStaffRoute,
  adminDisplaysRoute,
  adminApiKeysRoute,
  adminWebhooksRoute,
  adminAuditRoute,
  tokensRoute,
  inviteRoute,
  joinRoute,
  joinServiceRoute,
  publicBoardRoute,
  kioskRoute,
  posterRoute,
  displayRoute,
  ticketRoute,
]);

export const router = createRouter({ routeTree, defaultPreload: 'intent' });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
