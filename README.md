# Take a Number

A virtual waiting line for places where people queue, such as a barber shop or a clinic counter. A customer scans a code at the door, gets a number on their phone and watches their place move while they wait somewhere else. Staff call the next person from a console, and a screen on the wall shows who is being served.

The product spec is in [docs/spec.md](docs/spec.md) and the threat model is in [docs/security.md](docs/security.md). Where the spec and the code disagree, the spec says the code is wrong, so read it first if you want to know what a screen is meant to do.

## What is in it

| Part | Where it lives |
|---|---|
| Customer screens: join by code, link or kiosk, and the ticket that updates live | `src/app/routes/join.tsx`, `ticket.tsx` |
| Staff console: call, recall, serve, no-show, transfer | `src/app/routes/console.tsx` |
| Wall display and the public board | `src/app/routes/display.tsx`, `board.tsx` |
| Owner setup, staff invites and passkey sign-in | `setup.tsx`, `invite.tsx`, `sign-in.tsx` |
| Admin: locations, services, counters, hours, staff, paired displays, analytics, API keys, webhooks, audit log | `src/app/routes/admin-*.tsx` |
| Queue rules as pure TypeScript with no platform imports | `src/core/queue` |
| One Durable Object per location holding the live queue | `src/worker/queue/location.ts` |
| Finished tickets and analytics in D1 | `src/db`, `src/worker/analytics` |
| Web Push and signed webhooks | `src/worker/push`, `src/worker/webhooks` |

A ticket is in one of seven states: waiting, called, serving, served, no-show, left or transferred. The transitions between them are in `src/core/queue/transitions.ts` and are covered by their own tests.

## Built with

TypeScript, React 19 and TanStack Router on the front end, built with Vite. The back end is a Cloudflare Worker using Hono, with a Durable Object for each location, D1 through Drizzle for stored data, WebAuthn passkeys through SimpleWebAuthn for staff sign-in, and Web Push for notifications. Tests run with Vitest and Playwright, and Biome checks the code.

## Run it locally

You need Node 26 or newer, which is what CI uses.

```bash
npm ci
cp .env.example .env
node scripts/vapid.mjs
```

`scripts/vapid.mjs` writes the Web Push key pair into `.env`. In the same file, set `TICKET_KEY` and `SESSION_PEPPER` to 32 random bytes each, for example with `openssl rand -base64 32`. Then start the app:

```bash
npm run dev
```

It serves on http://localhost:5173, which is the `APP_ORIGIN` the example file already sets. Passkeys depend on that address matching the browser's.

## Checks

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

`npm test` runs 267 tests in 25 files against a local Worker, and the browser tests run with `npm run test:e2e`. `npm run build` also checks that the client scripts stay under a budget of 150 kB gzipped; the current build is 128.2 kB. CI runs the same steps, plus `npm audit --omit=dev`, on every push to `main`.

## Honest limits

The wait estimate is a guess from recent service times, and a queue with fewer than ten recent services says there is not enough data instead of inventing a number. Push notifications are best effort, so the ticket screen is the source of truth. There is no SMS, no customer account and no appointment booking, on purpose; [docs/spec.md](docs/spec.md) explains why.

## Licence

MIT, see [LICENSE](LICENSE).
