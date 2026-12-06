import { runInDurableObject, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { migrate, ORIGIN, postJson, seedBusiness, wipe } from '../helpers';
import { callNext, consoleView, join, registry, seedLocation } from './queue-fixture';

interface JoinReply {
  ticket: { id: string; number: string; state: string; serviceId: string };
  position: number;
  waitCopy: string;
  seq: number;
  token: string;
  alreadyInLine: boolean;
}

interface QueueBody {
  seq: number;
  day: string;
  services: { id: string; waiting: number; openCounters: number }[];
  counters: { id: string; ticket: { number: string; state: string } | null }[];
  waiting: {
    id: string;
    number: string;
    firstName: string | null;
    position: number;
    late: boolean;
  }[];
}

beforeEach(async () => {
  await migrate();
  await wipe();
});

describe('joining by code', () => {
  it('issues the first number of the day with a signed ticket token', async () => {
    const fixture = await seedLocation();

    const response = await join(fixture, { firstName: 'Ada' });
    expect(response.status).toBe(201);

    const body = (await response.json()) as JoinReply;
    expect(body.ticket.number).toBe('A-001');
    expect(body.ticket.state).toBe('waiting');
    expect(body.ticket.serviceId).toBe(fixture.serviceId);
    expect(body.alreadyInLine).toBe(false);
    expect(body.position).toBe(1);
    expect(body.waitCopy).toBe('Not enough data yet');
    expect(body.seq).toBeGreaterThan(0);
    // The token rides in an HttpOnly cookie: two base64url halves and a dot.
    const cookie = response.headers.get('set-cookie') ?? '';
    const token = cookie.split(';')[0]?.split('=')[1] ?? '';
    expect(token.split('.')).toHaveLength(2);
  });

  it('gives a device the same ticket back instead of a second place', async () => {
    const fixture = await seedLocation();
    const deviceId = `device-${crypto.randomUUID()}`;

    const first = (await (await join(fixture, { deviceId })).json()) as JoinReply;
    const secondResponse = await join(fixture, { deviceId });
    const second = (await secondResponse.json()) as JoinReply;

    expect(secondResponse.status).toBe(200);
    expect(second.alreadyInLine).toBe(true);
    expect(second.ticket.id).toBe(first.ticket.id);
    expect(second.ticket.number).toBe('A-001');
  });

  it('refuses a line that has reached its numbers for the day', async () => {
    const fixture = await seedLocation('owner', { capacity: 1 });

    expect((await join(fixture)).status).toBe(201);

    const response = await join(fixture);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'This line is full for today. Ask the desk about tomorrow.',
    });
  });

  it('refuses a line that is not taking numbers', async () => {
    const fixture = await seedLocation('owner', { active: false });

    const response = await join(fixture);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toBe(
      'This line is not taking numbers.',
    );
  });

  it('answers an unknown join code as missing', async () => {
    const response = await postJson('/api/join/not-a-line', {
      deviceId: `device-${crypto.randomUUID()}`,
    });
    expect(response.status).toBe(404);
  });

  it('refuses a body without a usable device id', async () => {
    const fixture = await seedLocation();
    const response = await postJson(`/api/join/${fixture.joinCode}`, { deviceId: 'short' });
    expect(response.status).toBe(400);
  });
});

describe('the console read', () => {
  it('needs a session', async () => {
    const fixture = await seedLocation();
    const response = await SELF.fetch(`${ORIGIN}/api/q/${fixture.locationId}`);
    expect(response.status).toBe(401);
  });

  it('shows the waiting list without the device that joined', async () => {
    const fixture = await seedLocation();
    const deviceId = `device-${crypto.randomUUID()}`;
    const joined = (await (
      await join(fixture, { deviceId, firstName: 'Ada' })
    ).json()) as JoinReply;

    const response = await consoleView(fixture);
    expect(response.status).toBe(200);

    const body = (await response.json()) as QueueBody;
    expect(body.waiting).toHaveLength(1);
    expect(body.waiting[0]?.number).toBe(joined.ticket.number);
    expect(body.waiting[0]?.firstName).toBe('Ada');
    expect(body.waiting[0]?.position).toBe(1);
    expect(body.services[0]?.waiting).toBe(1);
    expect(body.services[0]?.openCounters).toBe(1);
    expect(JSON.stringify(body)).not.toContain(deviceId);
  });

  it('never shows one business the queue of another', async () => {
    const fixture = await seedLocation();
    const stranger = await seedBusiness('Delta', 'owner');

    expect((await consoleView(fixture, stranger.cookie)).status).toBe(404);
    expect((await callNext(fixture, { cookie: stranger.cookie })).status).toBe(404);
  });

  it('lists only the locations of the session business', async () => {
    const fixture = await seedLocation('owner');
    const stranger = await seedBusiness('Delta', 'owner');

    const response = await SELF.fetch(`${ORIGIN}/api/locations`, {
      headers: { Cookie: stranger.cookie },
    });
    const body = (await response.json()) as { locations: { id: string }[] };
    expect(body.locations.map((row) => row.id)).not.toContain(fixture.locationId);
  });
});

describe('calling the next person', () => {
  it('calls the next person at the counter and refuses a second call', async () => {
    const fixture = await seedLocation('agent');
    const joined = (await (await join(fixture)).json()) as JoinReply;

    const first = await callNext(fixture);
    expect(first.status).toBe(200);

    const body = (await first.json()) as {
      called: { id: string; number: string } | null;
      queue: QueueBody;
    };
    expect(body.called?.number).toBe(joined.ticket.number);
    expect(body.queue.counters[0]?.ticket?.state).toBe('called');

    const second = await callNext(fixture);
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: string }).error).toContain('already called here');
  });

  it('refuses to call from a counter that is closed', async () => {
    const fixture = await seedLocation('agent', { open: false });

    const response = await callNext(fixture);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toBe(
      'Open this counter before calling anyone.',
    );
  });

  it('refuses a line an agent is not assigned to', async () => {
    const fixture = await seedLocation('agent', { assign: false });

    const response = await callNext(fixture);
    expect(response.status).toBe(403);
  });

  it('lets a manager work any line at their location', async () => {
    const fixture = await seedLocation('manager', { assign: false });
    await join(fixture);

    expect((await callNext(fixture)).status).toBe(200);
  });
});

describe('the alarm', () => {
  it('leaves a called ticket alone while it still has time and wakes again', async () => {
    const fixture = await seedLocation('agent');
    await join(fixture);
    await callNext(fixture);

    const stub = registry().get(registry().idFromName(fixture.locationId));
    const next = await runInDurableObject(stub, async (instance, state) => {
      await (instance as unknown as { alarm(): Promise<void> }).alarm();
      return state.storage.getAlarm();
    });

    expect(next).toBeGreaterThan(Date.now());

    const body = (await (await consoleView(fixture)).json()) as QueueBody;
    expect(body.counters[0]?.ticket?.state).toBe('called');
  });
});
