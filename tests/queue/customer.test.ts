import { SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { migrate, ORIGIN, postJson, wipe } from '../helpers';
import { addService, callNext, command, type Fixture, join, seedLocation } from './queue-fixture';

interface JoinReply {
  ticket: { id: string; number: string; state: string };
  alreadyInLine: boolean;
}

interface TicketView {
  seq: number;
  now: number;
  ticket: {
    id: string;
    number: string;
    state: string;
    serviceName: string;
    counterName: string | null;
    servedAt: number | null;
    late: boolean;
  };
  ahead: number | null;
  waitCopy: string;
  canLeave: boolean;
  canMarkLate: boolean;
  nowServing: { counterName: string; number: string }[];
}

interface TicketBody {
  view: TicketView;
  location: { name: string; joinCode: string };
}

/** Joins and returns the HttpOnly cookie a browser would then send. */
async function joinWith(fixture: Fixture, extra: Record<string, unknown> = {}) {
  const response = await join(fixture, extra);
  const setCookie = response.headers.get('set-cookie') ?? '';
  const cookie = setCookie.split(';')[0] ?? '';
  return { status: response.status, body: (await response.json()) as JoinReply, cookie };
}

async function readTicket(cookie: string): Promise<Response> {
  return SELF.fetch(`${ORIGIN}/api/ticket`, { headers: { Cookie: cookie } });
}

function socketFeed(socket: WebSocket): () => Promise<TicketView> {
  const queued: TicketView[] = [];
  const waiting: ((value: TicketView) => void)[] = [];

  socket.addEventListener('message', (event) => {
    const value = JSON.parse(String(event.data)) as TicketView;
    const waiter = waiting.shift();
    if (waiter) waiter(value);
    else queued.push(value);
  });

  return () =>
    new Promise<TicketView>((resolve, reject) => {
      const ready = queued.shift();
      if (ready) {
        resolve(ready);
        return;
      }
      waiting.push(resolve);
      setTimeout(() => reject(new Error('no ticket arrived')), 2_000);
    });
}

async function openTicketSocket(cookie: string, origin = ORIGIN) {
  const response = await SELF.fetch(`${ORIGIN}/api/ticket/socket`, {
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

describe('the join page', () => {
  it('lists the line with an honest wait when there is no history', async () => {
    const fixture = await seedLocation();

    const response = await SELF.fetch(`${ORIGIN}/api/join/${fixture.joinCode}`);
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      location: { name: string; joinCode: string };
      locationOpen: boolean;
      services: { name: string; waitCopy: string; waiting: number }[];
    };

    expect(body.location.joinCode).toBe(fixture.joinCode);
    expect(body.locationOpen).toBe(true);
    expect(body.services[0]?.name).toBe('Haircut');
    expect(body.services[0]?.waitCopy).toBe('Not enough data yet');
    expect(body.services[0]?.waiting).toBe(0);
  });

  it('answers 404 for a code that is not a line', async () => {
    const response = await SELF.fetch(`${ORIGIN}/api/join/no-such-code`);
    expect(response.status).toBe(404);
  });

  it('does not carry a service that is not taking numbers', async () => {
    const fixture = await seedLocation('owner', { active: false });

    const response = await SELF.fetch(`${ORIGIN}/api/join/${fixture.joinCode}`);
    const body = (await response.json()) as { services: unknown[] };
    expect(body.services).toHaveLength(0);
  });
});

describe('joining and reading a ticket', () => {
  it('sets an HttpOnly ticket cookie and returns the number', async () => {
    const fixture = await seedLocation();
    const { status, body, cookie } = await joinWith(fixture);

    expect(status).toBe(201);
    expect(body.ticket.number).toBe('A-001');
    expect(body.alreadyInLine).toBe(false);
    expect(cookie.startsWith('tan_ticket=')).toBe(true);
    expect(cookie).not.toContain('undefined');

    const read = await readTicket(cookie);
    expect(read.status).toBe(200);

    const view = (await read.json()) as TicketBody;
    expect(view.view.ticket.number).toBe('A-001');
    expect(view.view.ticket.state).toBe('waiting');
    expect(view.view.ahead).toBe(0);
    expect(view.view.canLeave).toBe(true);
    expect(view.view.canMarkLate).toBe(true);
    expect(view.location.joinCode).toBe(fixture.joinCode);
  });

  it('returns the existing ticket instead of a second place', async () => {
    const fixture = await seedLocation();
    const first = await joinWith(fixture, { deviceId: 'device-same-device-0001' });
    const again = await joinWith(fixture, { deviceId: 'device-same-device-0001' });

    expect(again.body.alreadyInLine).toBe(true);
    expect(again.body.ticket.id).toBe(first.body.ticket.id);
  });

  it('needs a token, and refuses a token whose signature was changed', async () => {
    const fixture = await seedLocation();
    const { cookie } = await joinWith(fixture);

    expect((await SELF.fetch(`${ORIGIN}/api/ticket`)).status).toBe(401);

    const [name, token] = cookie.split('=');
    const tampered = `${name}=${token?.slice(0, -2)}xy`;
    expect((await readTicket(tampered)).status).toBe(401);
  });

  it('counts the people ahead without naming them', async () => {
    const fixture = await seedLocation();
    const ada = await joinWith(fixture, { firstName: 'Ada' });
    const grace = await joinWith(fixture, { firstName: 'Grace' });

    expect(ada.body.ticket.number).toBe('A-001');
    expect(grace.body.ticket.number).toBe('A-002');

    const response = await readTicket(grace.cookie);
    const text = await response.text();
    const view = JSON.parse(text) as TicketBody;

    expect(view.view.ahead).toBe(1);
    // The customer's own shape names nobody, not even themselves.
    expect(text).not.toContain('Ada');
    expect(text).not.toContain('Grace');
  });

  it('keeps the ticket readable after it was served', async () => {
    const fixture = await seedLocation();
    const { body, cookie } = await joinWith(fixture);
    await callNext(fixture);
    await command(fixture, {
      type: 'serve',
      ticketId: body.ticket.id,
      counterId: fixture.counterId,
    });
    await command(fixture, { type: 'finish', ticketId: body.ticket.id });

    const view = (await (await readTicket(cookie)).json()) as TicketBody;
    expect(view.view.ticket.state).toBe('served');
    expect(view.view.ticket.servedAt).not.toBeNull();
    expect(view.view.canLeave).toBe(false);
  });
});

describe('the two things a customer may say', () => {
  it('leaves the line and clears the row from the console', async () => {
    const fixture = await seedLocation();
    const { cookie } = await joinWith(fixture);

    const response = await postJson('/api/ticket/leave', {}, cookie);
    expect(response.status).toBe(200);

    const body = (await response.json()) as { view: TicketView };
    expect(body.view.ticket.state).toBe('left');

    const queue = (await (
      await SELF.fetch(`${ORIGIN}/api/q/${fixture.locationId}`, {
        headers: { Cookie: fixture.cookie },
      })
    ).json()) as { waiting: unknown[] };
    expect(queue.waiting).toHaveLength(0);
  });

  it('marks late once, and can undo it', async () => {
    const fixture = await seedLocation();
    const { cookie } = await joinWith(fixture);

    const late = await postJson('/api/ticket/late', {}, cookie);
    expect(late.status).toBe(200);
    expect(((await late.json()) as { view: TicketView }).view.ticket.late).toBe(true);

    const twice = await postJson('/api/ticket/late', {}, cookie);
    expect(twice.status).toBe(409);
    expect(((await twice.json()) as { error: string }).error).toContain('already marked late');

    const undo = await postJson('/api/ticket/undo-late', {}, cookie);
    expect(undo.status).toBe(200);
    expect(((await undo.json()) as { view: TicketView }).view.ticket.late).toBe(false);
  });

  it('refuses to leave once the ticket has been called', async () => {
    const fixture = await seedLocation();
    const { cookie } = await joinWith(fixture);
    await callNext(fixture);

    const response = await postJson('/api/ticket/leave', {}, cookie);
    expect(response.status).toBe(409);
    expect(((await response.json()) as { error: string }).error).toContain(
      'Only a waiting ticket can leave',
    );
  });

  it('refuses every action without a token', async () => {
    expect((await postJson('/api/ticket/leave', {})).status).toBe(401);
    expect((await postJson('/api/ticket/late', {})).status).toBe(401);
    expect((await postJson('/api/ticket/undo-late', {})).status).toBe(401);
  });
});

describe('the ticket socket', () => {
  it('sends this ticket on connect and again when it is called', async () => {
    const fixture = await seedLocation();
    const { cookie } = await joinWith(fixture);

    const { socket, next } = await openTicketSocket(cookie);
    if (!socket || !next) throw new Error('socket was refused');

    const initial = await next();
    expect(initial.ticket.number).toBe('A-001');
    expect(initial.ticket.state).toBe('waiting');
    expect(initial.ahead).toBe(0);

    await callNext(fixture);

    const called = await next();
    expect(called.ticket.state).toBe('called');
    expect(called.ticket.counterName).toBe('Chair 1');
    expect(called.ahead).toBeNull();

    socket.close();
  });

  it('sends the shape and no other customer detail', async () => {
    const fixture = await seedLocation();
    const { cookie } = await joinWith(fixture);
    await joinWith(fixture, { firstName: 'Grace' });

    const { socket, next } = await openTicketSocket(cookie);
    if (!socket || !next) throw new Error('socket was refused');

    const initial = await next();
    expect(Object.keys(initial.ticket).sort()).toEqual([
      'counterName',
      'id',
      'late',
      'number',
      'servedAt',
      'serviceName',
      'state',
    ]);

    // A change elsewhere in the line is a number, never a person.
    expect(JSON.stringify(initial)).not.toContain('Grace');
    expect(initial.nowServing).toEqual([]);

    socket.close();
  });

  it('refuses an upgrade without a token or from another origin', async () => {
    const fixture = await seedLocation();
    const { cookie } = await joinWith(fixture);

    const anonymous = await SELF.fetch(`${ORIGIN}/api/ticket/socket`, {
      headers: { Upgrade: 'websocket', Origin: ORIGIN },
    });
    expect(anonymous.status).toBe(401);

    const stranger = await openTicketSocket(cookie, 'https://evil.example');
    expect(stranger.response.status).toBe(403);
  });

  it('refuses a plain request on the socket route', async () => {
    const fixture = await seedLocation();
    const { cookie } = await joinWith(fixture);

    const response = await SELF.fetch(`${ORIGIN}/api/ticket/socket`, {
      headers: { Cookie: cookie, Origin: ORIGIN },
    });
    expect(response.status).toBe(426);
  });
});

describe('a kiosk in the doorway', () => {
  it('takes a number without leaving a ticket on the tablet', async () => {
    const fixture = await seedLocation();

    const response = await join(fixture, { source: 'kiosk', firstName: 'Ada' });
    expect(response.status).toBe(201);
    expect(response.headers.get('set-cookie')).toBeNull();

    const body = (await response.json()) as JoinReply;
    expect(body.ticket.number).toBe('A-001');

    const row = await SELF.fetch(`${ORIGIN}/api/q/${fixture.locationId}`, {
      headers: { Cookie: fixture.cookie },
    });
    const queue = (await row.json()) as { waiting: { firstName: string | null }[] };
    // A kiosk cannot be trusted with a name.
    expect(queue.waiting[0]?.firstName).toBeNull();
  });
});

describe('two lines at one location', () => {
  it('shows the chosen line and its own counter', async () => {
    const fixture = await seedLocation('manager');
    const consult = await addService(fixture);

    const { cookie } = await joinWith(fixture, { serviceId: consult.serviceId });

    const view = (await (await readTicket(cookie)).json()) as TicketBody;
    expect(view.view.ticket.serviceName).toBe('Consultations');
    expect(view.view.ticket.number).toBe('C-001');
  });
});
