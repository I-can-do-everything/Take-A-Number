import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { migrate, ORIGIN, postJson, seedBusiness, wipe } from './helpers';
import { callNext, type Fixture, join, seedLocation } from './queue/queue-fixture';

interface BoardBody {
  business: { name: string };
  location: { name: string; joinCode: string };
  board: {
    seq: number;
    now: number;
    locationOpen: boolean;
    paused: boolean;
    counters: { name: string; number: string | null }[];
    next: string[];
  };
}

/** Asks for a code on the staff side and exchanges it for a display cookie. */
async function pair(fixture: Fixture) {
  const created = await postJson(
    '/api/displays',
    { locationId: fixture.locationId },
    fixture.cookie,
  );
  const { code } = (await created.json()) as { code: string };
  const response = await postJson('/api/display/pair', { code });
  const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return { created, code, response, cookie };
}

async function readBoard(cookie: string) {
  return SELF.fetch(`${ORIGIN}/api/display`, { headers: { Cookie: cookie } });
}

function socketFeed(socket: WebSocket): () => Promise<Record<string, unknown>> {
  const queued: Record<string, unknown>[] = [];
  const waiting: ((value: Record<string, unknown>) => void)[] = [];

  socket.addEventListener('message', (event) => {
    const value = JSON.parse(String(event.data)) as Record<string, unknown>;
    const waiter = waiting.shift();
    if (waiter) waiter(value);
    else queued.push(value);
  });

  return () =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const ready = queued.shift();
      if (ready) {
        resolve(ready);
        return;
      }
      waiting.push(resolve);
      setTimeout(() => reject(new Error('no board arrived')), 2_000);
    });
}

async function openBoardSocket(cookie: string, origin = ORIGIN) {
  const response = await SELF.fetch(`${ORIGIN}/api/display/socket`, {
    headers: { Upgrade: 'websocket', Origin: origin, Cookie: cookie },
  });
  if (response.status !== 101 || !response.webSocket) {
    return { response, socket: null, next: null };
  }

  const socket = response.webSocket;
  socket.accept();
  return { response, socket, next: socketFeed(socket) };
}

beforeEach(async () => {
  await migrate();
  await wipe();
});

describe('pairing a wall display', () => {
  it('exchanges a six character code for a token that reads a board', async () => {
    const fixture = await seedLocation('owner');
    const { created, code, response, cookie } = await pair(fixture);

    expect(created.status).toBe(201);
    expect(code).toMatch(/^[A-Z2-9]{6}$/);

    expect(response.status).toBe(201);
    expect(cookie.startsWith('tan_display=')).toBe(true);
    expect(response.headers.get('set-cookie')).toContain('HttpOnly');

    const board = await readBoard(cookie);
    expect(board.status).toBe(200);
    expect(board.headers.get('x-board-version')).not.toBeNull();

    const body = (await board.json()) as BoardBody;
    expect(body.location.name).toBe('Barrow Street');
    expect(body.business.name).toBe('Barrow Street');
  });

  it('accepts a code once', async () => {
    const fixture = await seedLocation('owner');
    const { code } = await pair(fixture);

    const again = await postJson('/api/display/pair', { code });
    expect(again.status).toBe(404);
  });

  it('refuses an expired code', async () => {
    const fixture = await seedLocation('owner');
    const created = await postJson(
      '/api/displays',
      { locationId: fixture.locationId },
      fixture.cookie,
    );
    const { code } = (await created.json()) as { code: string };

    await env.DB.prepare('UPDATE display_pairing_code SET expires_at = ?')
      .bind(Date.now() - 1_000)
      .run();

    expect((await postJson('/api/display/pair', { code })).status).toBe(404);
  });

  it('lets only an owner or manager make a code, and only for their own location', async () => {
    const fixture = await seedLocation('owner');

    const agent = await seedBusiness('Gamma', 'agent');
    const asAgent = await postJson(
      '/api/displays',
      { locationId: fixture.locationId },
      agent.cookie,
    );
    expect(asAgent.status).toBe(403);

    const stranger = await seedBusiness('Delta', 'owner');
    const asStranger = await postJson(
      '/api/displays',
      { locationId: fixture.locationId },
      stranger.cookie,
    );
    expect(asStranger.status).toBe(404);
  });

  it('keeps a paired token out of every staff route', async () => {
    const fixture = await seedLocation('owner');
    const { cookie } = await pair(fixture);

    expect((await SELF.fetch(`${ORIGIN}/api/me`, { headers: { Cookie: cookie } })).status).toBe(
      401,
    );
    expect((await SELF.fetch(`${ORIGIN}/api/staff`, { headers: { Cookie: cookie } })).status).toBe(
      401,
    );
    expect(
      (await SELF.fetch(`${ORIGIN}/api/q/${fixture.locationId}`, { headers: { Cookie: cookie } }))
        .status,
    ).toBe(401);
  });

  it('needs the token to read a board', async () => {
    expect((await SELF.fetch(`${ORIGIN}/api/display`)).status).toBe(401);
    expect(
      (await SELF.fetch(`${ORIGIN}/api/display`, { headers: { Cookie: 'tan_display=forged' } }))
        .status,
    ).toBe(401);
  });
});

describe('the board payload', () => {
  it('shows counters, the next six numbers and no person', async () => {
    const fixture = await seedLocation('owner');
    const { cookie } = await pair(fixture);

    for (let index = 0; index < 8; index += 1) {
      await join(fixture, index === 0 ? { firstName: 'Ada' } : {});
    }
    await callNext(fixture);

    const response = await readBoard(cookie);
    const text = await response.text();
    const body = JSON.parse(text) as BoardBody;

    expect(Object.keys(body.board).sort()).toEqual([
      'counters',
      'locationOpen',
      'next',
      'now',
      'paused',
      'seq',
    ]);
    expect(Object.keys(body.board.counters[0] ?? {}).sort()).toEqual(['name', 'number']);

    expect(body.board.counters).toEqual([{ name: 'Chair 1', number: 'A-001' }]);
    expect(body.board.next).toEqual(['A-002', 'A-003', 'A-004', 'A-005', 'A-006', 'A-007']);

    // A wall is public: a first name, a wait or a device must never reach it.
    expect(text).not.toContain('Ada');
    expect(text).not.toContain('device-');
    expect(text).not.toContain('wait');
  });

  it('leaves a closed counter off the board', async () => {
    const fixture = await seedLocation('owner', { open: false });
    const { cookie } = await pair(fixture);

    const body = (await (await readBoard(cookie)).json()) as BoardBody;
    expect(body.board.counters).toEqual([]);
    expect(body.board.next).toEqual([]);
  });
});

describe('the board socket', () => {
  it('sends the display shape and nothing else', async () => {
    const fixture = await seedLocation('owner');
    const { cookie } = await pair(fixture);
    await join(fixture, { firstName: 'Ada' });

    const { socket, next } = await openBoardSocket(cookie);
    if (!socket || !next) throw new Error('socket was refused');

    const initial = await next();
    expect(Object.keys(initial).sort()).toEqual([
      'counters',
      'locationOpen',
      'next',
      'now',
      'paused',
      'seq',
      'type',
    ]);
    expect(initial.next).toEqual(['A-001']);
    expect(JSON.stringify(initial)).not.toContain('Ada');

    await callNext(fixture);

    const called = await next();
    expect(called.counters).toEqual([{ name: 'Chair 1', number: 'A-001' }]);

    socket.close();
  });

  it('refuses an upgrade without the token or from another origin', async () => {
    const fixture = await seedLocation('owner');
    const { cookie } = await pair(fixture);

    const anonymous = await SELF.fetch(`${ORIGIN}/api/display/socket`, {
      headers: { Upgrade: 'websocket', Origin: ORIGIN },
    });
    expect(anonymous.status).toBe(401);

    const stranger = await openBoardSocket(cookie, 'https://evil.example');
    expect(stranger.response.status).toBe(403);
  });

  it('refuses a plain request on the socket route', async () => {
    const fixture = await seedLocation('owner');
    const { cookie } = await pair(fixture);

    const response = await SELF.fetch(`${ORIGIN}/api/display/socket`, {
      headers: { Cookie: cookie, Origin: ORIGIN },
    });
    expect(response.status).toBe(426);
  });
});
