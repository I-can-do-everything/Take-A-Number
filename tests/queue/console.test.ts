import { SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { migrate, ORIGIN, seedBusiness, wipe } from '../helpers';
import {
  addService,
  callNext,
  command,
  consoleView,
  type Fixture,
  join,
  seedLocation,
} from './queue-fixture';

interface View {
  seq: number;
  now: number;
  services: { id: string; name: string; waiting: number; paused: boolean }[];
  counters: {
    id: string;
    open: boolean;
    serviceIds: string[];
    ticket: {
      id: string;
      number: string;
      state: string;
      noShowSeconds: number;
      recalled?: number;
    } | null;
  }[];
  waiting: { id: string; number: string; serviceId: string; position: number; late: boolean }[];
}

interface JoinReply {
  ticket: { id: string; number: string };
}

interface CommandReply {
  ok: boolean;
  seq: number;
  queue: View;
}

/** Queues messages so a test can wait for the next one without a race. */
function socketFeed(socket: WebSocket): () => Promise<View> {
  const queued: View[] = [];
  const waiting: ((value: View) => void)[] = [];

  socket.addEventListener('message', (event) => {
    const value = JSON.parse(String(event.data)) as View;
    const waiter = waiting.shift();
    if (waiter) waiter(value);
    else queued.push(value);
  });

  return () =>
    new Promise<View>((resolve, reject) => {
      const ready = queued.shift();
      if (ready) {
        resolve(ready);
        return;
      }
      waiting.push(resolve);
      setTimeout(() => reject(new Error('no state arrived')), 2_000);
    });
}

function upgrade(fixture: Fixture, options: { cookie?: string; origin?: string } = {}) {
  return SELF.fetch(`${ORIGIN}/api/q/${fixture.locationId}/socket`, {
    headers: {
      Upgrade: 'websocket',
      Origin: options.origin ?? ORIGIN,
      Cookie: options.cookie ?? fixture.cookie,
    },
  });
}

async function openSocket(fixture: Fixture) {
  const response = await upgrade(fixture);
  if (response.status !== 101 || !response.webSocket) {
    throw new Error(`socket refused with ${response.status}`);
  }
  const socket = response.webSocket;
  socket.accept();
  return { socket, next: socketFeed(socket) };
}

beforeEach(async () => {
  await migrate();
  await wipe();
});

describe('desk commands', () => {
  it('serves the called ticket and then finishes it', async () => {
    const fixture = await seedLocation('agent');
    const joined = (await (await join(fixture)).json()) as JoinReply;
    await callNext(fixture);

    const served = await command(fixture, {
      type: 'serve',
      ticketId: joined.ticket.id,
      counterId: fixture.counterId,
    });
    expect(served.status).toBe(200);

    const servedBody = (await served.json()) as CommandReply;
    expect(servedBody.queue.counters[0]?.ticket?.state).toBe('serving');

    const finished = await command(fixture, { type: 'finish', ticketId: joined.ticket.id });
    expect(finished.status).toBe(200);

    const finishedBody = (await finished.json()) as CommandReply;
    expect(finishedBody.queue.counters[0]?.ticket).toBeNull();
    expect(finishedBody.queue.waiting).toHaveLength(0);
    expect(finishedBody.seq).toBeGreaterThan(servedBody.seq);
  });

  it('recalls only at the counter holding the ticket', async () => {
    const fixture = await seedLocation('agent');
    const joined = (await (await join(fixture)).json()) as JoinReply;
    await callNext(fixture);
    const elsewhere = await addService(fixture);

    const wrong = await command(fixture, {
      type: 'recall',
      ticketId: joined.ticket.id,
      counterId: elsewhere.counterId,
    });
    expect(wrong.status).toBe(409);
    expect(((await wrong.json()) as { error: string }).error).toContain(
      'called at another counter',
    );

    const right = await command(fixture, {
      type: 'recall',
      ticketId: joined.ticket.id,
      counterId: fixture.counterId,
    });
    expect(right.status).toBe(200);
  });

  it('marks a no-show and clears the counter', async () => {
    const fixture = await seedLocation('agent');
    const joined = (await (await join(fixture)).json()) as JoinReply;
    await callNext(fixture);

    const response = await command(fixture, { type: 'noShow', ticketId: joined.ticket.id });
    expect(response.status).toBe(200);

    const body = (await response.json()) as CommandReply;
    expect(body.queue.counters[0]?.ticket).toBeNull();
    expect(body.queue.waiting).toHaveLength(0);
  });

  it('removes someone who is still waiting', async () => {
    const fixture = await seedLocation('agent');
    const joined = (await (await join(fixture)).json()) as JoinReply;

    const response = await command(fixture, { type: 'remove', ticketId: joined.ticket.id });
    expect(response.status).toBe(200);

    const body = (await response.json()) as CommandReply;
    expect(body.queue.waiting).toHaveLength(0);
  });

  it('transfers a waiting ticket to another line and shows the new number', async () => {
    // A manager sees both lines, so the moved ticket stays on screen.
    const fixture = await seedLocation('manager');
    const consult = await addService(fixture);
    const joined = (await (
      await join(fixture, { serviceId: fixture.serviceId })
    ).json()) as JoinReply;

    const response = await command(fixture, {
      type: 'transfer',
      ticketId: joined.ticket.id,
      targetServiceId: consult.serviceId,
    });
    expect(response.status).toBe(200);

    const body = (await response.json()) as CommandReply;
    expect(body.queue.waiting).toHaveLength(1);
    expect(body.queue.waiting[0]?.number).toBe('C-001');
    expect(body.queue.waiting[0]?.serviceId).toBe(consult.serviceId);
  });

  it('refuses an agent a command on a line they do not work', async () => {
    const fixture = await seedLocation('agent');
    const consult = await addService(fixture);
    const elsewhere = (await (
      await join(fixture, { serviceId: consult.serviceId })
    ).json()) as JoinReply;

    const response = await command(fixture, {
      type: 'remove',
      ticketId: elsewhere.ticket.id,
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: string }).error).toBe(
      'Your role cannot work this line.',
    );
  });

  it('refuses a command from another business', async () => {
    const fixture = await seedLocation('agent');
    const joined = (await (await join(fixture)).json()) as JoinReply;
    const stranger = await seedBusiness('Delta', 'owner');

    const response = await command(
      fixture,
      { type: 'remove', ticketId: joined.ticket.id },
      stranger.cookie,
    );
    expect(response.status).toBe(404);
  });

  it('pauses and resumes a line, and a paused line refuses joins', async () => {
    const fixture = await seedLocation('manager');

    const paused = await command(fixture, { type: 'pause', serviceId: fixture.serviceId });
    expect(paused.status).toBe(200);
    expect(((await paused.json()) as CommandReply).queue.services[0]?.paused).toBe(true);

    const refused = await join(fixture);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: 'This line is paused. Ask the desk.' });

    const resumed = await command(fixture, { type: 'resume', serviceId: fixture.serviceId });
    expect(resumed.status).toBe(200);
    expect(((await resumed.json()) as CommandReply).queue.services[0]?.paused).toBe(false);
    expect((await join(fixture)).status).toBe(201);
  });

  it('refuses an agent the pause and keeps it off their own line', async () => {
    const fixture = await seedLocation('agent');

    const response = await command(fixture, { type: 'pause', serviceId: fixture.serviceId });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: string }).error).toBe(
      'Your role cannot pause or resume a line.',
    );
  });

  it('closes a counter only when it is free, and keeps that in the database', async () => {
    const fixture = await seedLocation('agent');
    const joined = (await (await join(fixture)).json()) as JoinReply;
    await callNext(fixture);

    const busy = await command(fixture, {
      type: 'closeCounter',
      counterId: fixture.counterId,
    });
    expect(busy.status).toBe(409);
    expect(((await busy.json()) as { error: string }).error).toBe(
      `Finish or transfer ${joined.ticket.number} first.`,
    );

    await command(fixture, { type: 'noShow', ticketId: joined.ticket.id });

    const closed = await command(fixture, {
      type: 'closeCounter',
      counterId: fixture.counterId,
    });
    expect(closed.status).toBe(200);
    expect(((await closed.json()) as CommandReply).queue.counters[0]?.open).toBe(false);

    // A counter is configuration, so the next read comes back closed too.
    const view = (await (await consoleView(fixture)).json()) as View;
    expect(view.counters[0]?.open).toBe(false);

    const reopened = await command(fixture, {
      type: 'openCounter',
      counterId: fixture.counterId,
    });
    expect(reopened.status).toBe(200);
    expect(((await reopened.json()) as CommandReply).queue.counters[0]?.open).toBe(true);
  });

  it('refuses an agent a counter that serves another line', async () => {
    const fixture = await seedLocation('agent');
    const consult = await addService(fixture);

    const response = await command(fixture, {
      type: 'closeCounter',
      counterId: consult.counterId,
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: string }).error).toBe(
      'Your role cannot work this line.',
    );
  });

  it('adds a walk-in at the back of the line and returns the number', async () => {
    const fixture = await seedLocation('agent');
    const joined = (await (await join(fixture)).json()) as JoinReply;

    const response = await command(fixture, {
      type: 'walkIn',
      serviceId: fixture.serviceId,
      firstName: 'Sam',
    });
    expect(response.status).toBe(200);

    const body = (await response.json()) as CommandReply & {
      added: { id: string; number: string } | null;
    };
    expect(body.added?.number).toBe('A-002');
    expect(body.queue.waiting.map((row) => row.number)).toEqual([joined.ticket.number, 'A-002']);
    expect(body.queue.waiting[1]?.position).toBe(2);
  });

  it('refuses a walk-in on a paused line', async () => {
    const fixture = await seedLocation('manager');
    await command(fixture, { type: 'pause', serviceId: fixture.serviceId });

    const response = await command(fixture, {
      type: 'walkIn',
      serviceId: fixture.serviceId,
      firstName: 'Sam',
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toBe(
      'This line is paused. Ask the desk.',
    );
  });

  it('refuses an agent a walk-in on a line they do not work', async () => {
    const fixture = await seedLocation('agent');
    const consult = await addService(fixture);

    const response = await command(fixture, {
      type: 'walkIn',
      serviceId: consult.serviceId,
      firstName: 'Sam',
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: string }).error).toBe(
      'Your role cannot work this line.',
    );
  });

  it('needs a name to add a walk-in', async () => {
    const fixture = await seedLocation('agent');

    const response = await command(fixture, {
      type: 'walkIn',
      serviceId: fixture.serviceId,
      firstName: '   ',
    });
    expect(response.status).toBe(400);
  });

  it('refuses a command body that names an action we do not have', async () => {
    const fixture = await seedLocation('agent');
    const joined = (await (await join(fixture)).json()) as JoinReply;

    const response = await command(fixture, { type: 'erase', ticketId: joined.ticket.id });
    expect(response.status).toBe(400);
  });
});

describe('the staff socket', () => {
  it('sends the whole view on connect and again when the line moves', async () => {
    const fixture = await seedLocation('agent');
    const joined = (await (await join(fixture)).json()) as JoinReply;

    const { socket, next } = await openSocket(fixture);

    const initial = await next();
    expect(initial.waiting.map((row) => row.number)).toEqual([joined.ticket.number]);
    expect(initial.counters[0]?.ticket).toBeNull();
    expect(initial.counters[0]?.ticket).toBeNull();

    await callNext(fixture);
    const after = await next();
    expect(after.counters[0]?.ticket?.state).toBe('called');
    expect(after.counters[0]?.ticket?.number).toBe(joined.ticket.number);
    expect(after.counters[0]?.ticket?.noShowSeconds).toBe(120);

    socket.close();
  });

  it('answers a resync with the current state and nothing else', async () => {
    const fixture = await seedLocation('agent');
    await join(fixture);

    const { socket, next } = await openSocket(fixture);
    await next();

    socket.send(JSON.stringify({ type: 'resync' }));
    const again = await next();
    expect(again.waiting).toHaveLength(1);

    // A socket is not a command channel: anything else is ignored.
    socket.send(JSON.stringify({ type: 'join', serviceId: fixture.serviceId }));
    socket.send('not json');

    const view = (await (await consoleView(fixture)).json()) as View;
    expect(view.waiting).toHaveLength(1);

    socket.close();
  });

  it('carries only the lines an agent works', async () => {
    const fixture = await seedLocation('agent');
    const consult = await addService(fixture);
    await join(fixture, { serviceId: consult.serviceId });

    const { socket, next } = await openSocket(fixture);
    const initial = await next();

    expect(initial.services.map((service) => service.id)).toEqual([fixture.serviceId]);
    expect(initial.waiting).toHaveLength(0);
    expect(
      initial.counters.every((counter) => counter.serviceIds.includes(fixture.serviceId)),
    ).toBe(true);

    // A change on the hidden line still wakes the socket, and still carries
    // nothing about that line.
    await join(fixture, { serviceId: consult.serviceId });
    const after = await next();
    expect(after.waiting).toHaveLength(0);

    socket.close();
  });

  it('refuses an upgrade without a session', async () => {
    const fixture = await seedLocation();
    const response = await SELF.fetch(`${ORIGIN}/api/q/${fixture.locationId}/socket`, {
      headers: { Upgrade: 'websocket', Origin: ORIGIN },
    });
    expect(response.status).toBe(401);
  });

  it('refuses an upgrade from another origin', async () => {
    const fixture = await seedLocation();
    const response = await upgrade(fixture, { origin: 'https://evil.example' });
    expect(response.status).toBe(403);
  });

  it('refuses an upgrade for another business', async () => {
    const fixture = await seedLocation();
    const stranger = await seedBusiness('Delta', 'owner');
    const response = await upgrade(fixture, { cookie: stranger.cookie });
    expect(response.status).toBe(404);
  });

  it('refuses a plain request on the socket route', async () => {
    const fixture = await seedLocation();
    const response = await SELF.fetch(`${ORIGIN}/api/q/${fixture.locationId}/socket`, {
      headers: { Origin: ORIGIN, Cookie: fixture.cookie },
    });
    expect(response.status).toBe(426);
  });
});

describe('the location list', () => {
  it('returns the session business locations for a signed-in person', async () => {
    const fixture = await seedLocation('owner');

    const response = await SELF.fetch(`${ORIGIN}/api/locations`, {
      headers: { Cookie: fixture.cookie },
    });
    expect(response.status).toBe(200);

    const body = (await response.json()) as { locations: { id: string; joinCode: string }[] };
    expect(body.locations.map((row) => row.id)).toContain(fixture.locationId);
    expect(body.locations[0]?.joinCode).toBe(fixture.joinCode);
  });

  it('needs a session', async () => {
    const response = await SELF.fetch(`${ORIGIN}/api/locations`);
    expect(response.status).toBe(401);
  });
});

describe('the join payload', () => {
  it('keeps the wait copy honest when there is no history', async () => {
    const fixture = await seedLocation();
    const response = await SELF.fetch(`${ORIGIN}/api/join/${fixture.joinCode}`);
    const body = (await response.json()) as { services: { waitCopy: string }[] };
    expect(body.services[0]?.waitCopy).toBe('Not enough data yet');
  });
});
