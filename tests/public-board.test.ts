import { SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { migrate, ORIGIN, postJson, seedBusiness, wipe } from './helpers';
import { callNext, type Fixture, join, seedLocation } from './queue/queue-fixture';

function get(path: string, cookie?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (cookie) headers.Cookie = cookie;
  return SELF.fetch(`${ORIGIN}${path}`, { headers });
}

function setBoard(fixture: Fixture, enabled: boolean, cookie?: string): Promise<Response> {
  return postJson(
    `/api/admin/locations/${fixture.locationId}/public-board`,
    { enabled },
    cookie ?? fixture.cookie,
  );
}

interface BoardBody {
  business: { name: string };
  location: { name: string; joinCode: string };
  board: {
    seq: number;
    locationOpen: boolean;
    paused: boolean;
    counters: { name: string; number: string | null }[];
    next: string[];
  };
}

beforeEach(async () => {
  await migrate();
  await wipe();
});

describe('the public board', () => {
  it('is off until a manager turns it on, and off again when turned off', async () => {
    const fixture = await seedLocation('manager');
    const path = `/api/board/${fixture.joinCode}`;

    expect((await get(path)).status).toBe(404);

    const enabled = await setBoard(fixture, true);
    expect(enabled.status).toBe(200);

    const listed = (await (await get('/api/admin/locations', fixture.cookie)).json()) as {
      locations: { id: string; publicBoard: boolean }[];
    };
    expect(listed.locations[0]?.publicBoard).toBe(true);

    const response = await get(path);
    expect(response.status).toBe(200);
    const body = (await response.json()) as BoardBody;

    expect(body.business.name).toBe('Barrow Street');
    expect(body.location.joinCode).toBe(fixture.joinCode);
    expect(Object.keys(body.board).sort()).toEqual([
      'counters',
      'locationOpen',
      'next',
      'now',
      'paused',
      'seq',
    ]);

    expect((await setBoard(fixture, false)).status).toBe(200);
    expect((await get(path)).status).toBe(404);
  });

  it('shows a number and never the name or the wait behind it', async () => {
    const fixture = await seedLocation('manager');
    await setBoard(fixture, true);

    await join(fixture, { firstName: 'Ada' });
    const called = (await (await callNext(fixture)).json()) as {
      called: { number: string };
    };

    const response = await get(`/api/board/${fixture.joinCode}`);
    const text = await response.text();
    const body = JSON.parse(text) as BoardBody;

    expect(body.board.counters[0]?.number).toBe(called.called.number);
    expect(text).not.toContain('Ada');
    expect(text).not.toContain('firstName');
    expect(text).not.toContain('wait');
  });

  it('is changed by an owner or manager only', async () => {
    const fixture = await seedLocation('manager');
    const agent = await seedBusiness('Agent Co', 'agent');
    const path = `/api/admin/locations/${fixture.locationId}/public-board`;

    expect((await postJson(path, { enabled: true })).status).toBe(401);
    expect((await postJson(path, { enabled: true }, agent.cookie)).status).toBe(403);
  });

  it('never turns on a location from another business', async () => {
    const fixture = await seedLocation('manager');
    const stranger = await seedBusiness('Delta Road', 'owner');

    expect((await setBoard(fixture, true, stranger.cookie)).status).toBe(404);
    expect((await get(`/api/board/${fixture.joinCode}`)).status).toBe(404);
  });

  it('has no board for a code that is not a location', async () => {
    expect((await get('/api/board/no-such-code')).status).toBe(404);
  });
});
