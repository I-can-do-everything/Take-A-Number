import {
  applyCommand,
  type Command,
  dayKey,
  type FailureCode,
  isTerminal,
  nextDayStart,
  noShowDeadline,
  type QueueState,
  rollDay,
  type ServiceState,
  type Ticket,
} from '../../core/queue';
import type { Env } from '../env';
import { fromBase64url } from '../lib/crypto';
import { deliver, forgetTicket, subscribersFor } from '../push/send';
import {
  type CommandReply,
  type LocationConfig,
  locationConfigSchema,
  type QueueSnapshot,
  queueRequestSchema,
  type SocketScope,
  type StaffCommand,
  socketScopeSchema,
} from './protocol';
import { boardView, type CustomerView, customerView, staffView } from './view';

/**
 * One object per location. It holds the live queue and nothing else: the
 * configuration arrives with each request, and finished tickets move out of the
 * snapshot the moment they end, so a day of trade does not make every write
 * heavier than the last.
 */
export class LocationQueue implements DurableObject {
  private state: QueueState = emptyState();
  private seq = 0;
  private timeZone = 'UTC';
  private config: LocationConfig | null = null;
  /** The configuration text already in storage, so a refresh is not a write. */
  private configStored = '';

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: Env,
  ) {
    this.ctx.blockConcurrencyWhile(async () => {
      this.migrate();
      this.load();
    });
  }

  private migrate(): void {
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS queue_state (
         id INTEGER PRIMARY KEY CHECK (id = 1),
         seq INTEGER NOT NULL,
         time_zone TEXT NOT NULL,
         snapshot TEXT NOT NULL,
         updated_at INTEGER NOT NULL
       )`,
    );
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS finished_ticket (
         id TEXT PRIMARY KEY,
         finished_at INTEGER NOT NULL,
         payload TEXT NOT NULL,
         archived_at INTEGER
       )`,
    );
    // An object created before the archive path existed has the table without
    // the column, and SQLite has no ADD COLUMN IF NOT EXISTS.
    try {
      this.ctx.storage.sql.exec('ALTER TABLE finished_ticket ADD COLUMN archived_at INTEGER');
    } catch {
      // The column is already there, which is the normal case.
    }
    // A socket can wake a sleeping object, and a wake has no request carrying a
    // configuration, so the last one is kept for the alarm and the socket.
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS queue_config (
         id INTEGER PRIMARY KEY CHECK (id = 1),
         config TEXT NOT NULL
       )`,
    );
  }

  private load(): void {
    const row = this.ctx.storage.sql
      .exec('SELECT seq, time_zone, snapshot FROM queue_state WHERE id = 1')
      .toArray()[0];

    if (row) {
      this.seq = Number(row.seq ?? 0);
      this.timeZone = String(row.time_zone ?? 'UTC');
      this.state = readState(String(row.snapshot ?? ''));
    }

    const stored = this.ctx.storage.sql
      .exec('SELECT config FROM queue_config WHERE id = 1')
      .toArray()[0];

    if (typeof stored?.config === 'string') {
      this.configStored = stored.config;
      this.config = parseConfig(stored.config);
      if (this.config) this.timeZone = this.config.timeZone;
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      return this.upgrade(request);
    }

    const parsed = queueRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: 'bad_request' }, { status: 400 });

    const body = parsed.data;
    const ownName = this.ctx.id.name;
    if (ownName !== undefined && ownName !== body.config.locationId) {
      return Response.json({ error: 'wrong_location' }, { status: 400 });
    }

    // The object keeps its own clock. A client that could choose `at` could
    // reorder the line or stretch a no-show deadline.
    const now = Date.now();
    this.applyConfig(body.config, now);

    switch (body.type) {
      case 'snapshot': {
        this.persistConfig();
        return Response.json(this.snapshot(now));
      }

      case 'join': {
        const outcome = applyCommand(this.state, {
          type: 'join',
          at: now,
          actor: 'customer',
          ticketId: crypto.randomUUID(),
          serviceId: body.serviceId,
          deviceId: body.deviceId,
          firstName: body.firstName,
          source: body.source,
        });

        if (!outcome.ok) return Response.json(this.failure(outcome, now));

        await this.commit(outcome.state, now);
        return Response.json(this.success(outcome.ticketId, now));
      }

      case 'callNext': {
        const outcome = applyCommand(this.state, {
          type: 'callNext',
          at: now,
          actor: body.actor,
          counterId: body.counterId,
          serviceId: body.serviceId,
        });

        if (!outcome.ok) return Response.json(this.failure(outcome, now));

        await this.commit(outcome.state, now);
        return Response.json(this.success(outcome.ticketId, now));
      }

      case 'finished': {
        const rows = this.ctx.storage.sql
          .exec(
            `SELECT payload FROM finished_ticket
              WHERE archived_at IS NULL
              ORDER BY finished_at
              LIMIT ?`,
            body.limit,
          )
          .toArray();

        const tickets: Ticket[] = [];
        for (const row of rows) {
          if (typeof row.payload !== 'string') continue;
          try {
            tickets.push(JSON.parse(row.payload) as Ticket);
          } catch {
            // A row that cannot be read is not worth blocking the rest.
          }
        }

        return Response.json({ tickets });
      }

      case 'archived': {
        for (const id of body.ids) {
          this.ctx.storage.sql.exec(
            'UPDATE finished_ticket SET archived_at = ? WHERE id = ?',
            now,
            id,
          );
        }
        return Response.json({ ok: true });
      }

      case 'ticket': {
        // A finished ticket has left the live list but not the record, so the
        // customer still sees how their visit ended.
        return Response.json({ ok: true, view: this.ticketView(body.ticketId) });
      }

      case 'customerCommand': {
        const held = this.state.tickets.find((row) => row.id === body.ticketId);
        if (!held) {
          return Response.json({
            ok: false,
            reason: 'That ticket has ended.',
            view: this.ticketView(body.ticketId),
          });
        }

        // The ticket id comes from the signed token in the Worker, never from
        // the command body, so a socket cannot act on someone else's place.
        const command =
          body.command.type === 'markLate'
            ? ({ type: 'markLate', at: now, actor: 'customer', ticketId: held.id } as const)
            : body.command.type === 'undoLate'
              ? ({ type: 'undoLate', at: now, actor: 'customer', ticketId: held.id } as const)
              : ({ type: 'leave', at: now, actor: 'customer', ticketId: held.id } as const);

        const outcome = applyCommand(this.state, command);
        if (!outcome.ok) {
          return Response.json({
            ok: false,
            reason: outcome.reason,
            view: this.ticketView(held.id),
          });
        }

        await this.commit(outcome.state, now);
        return Response.json({ ok: true, view: this.ticketView(held.id) });
      }

      case 'command': {
        const named = 'ticketId' in body.command ? body.command.ticketId : null;
        const ticket = named === null ? null : this.state.tickets.find((row) => row.id === named);
        if (named !== null && !ticket) {
          return Response.json(
            this.failure({ code: 'not_found', reason: 'That ticket does not exist.' }, now),
          );
        }

        // A ticket can be named by an agent who does not work its line, so the
        // scope is checked here, against the state, not in the Worker. A line
        // or counter command names no ticket, so its own services are checked.
        if (body.actor === 'agent' && body.scope !== null) {
          let touched: string[] = ticket ? [ticket.serviceId] : [];
          if (body.command.type === 'pause' || body.command.type === 'resume') {
            touched = [body.command.serviceId];
          }
          if (body.command.type === 'openCounter' || body.command.type === 'closeCounter') {
            touched = this.state.counters[body.command.counterId]?.serviceIds ?? [];
          }
          if (body.command.type === 'walkIn') {
            touched = [body.command.serviceId];
          }

          if (!touched.some((serviceId) => body.scope?.includes(serviceId) === true)) {
            return Response.json(
              this.failure(
                { code: 'not_allowed', reason: 'Your role cannot work this line.' },
                now,
              ),
            );
          }
        }

        const command = toEngineCommand(body.command, body.actor, now);
        const outcome = applyCommand(this.state, command);

        if (!outcome.ok) return Response.json(this.failure(outcome, now));

        await this.commit(outcome.state, now);
        return Response.json(this.success(outcome.ticketId, now));
      }
    }
  }

  /** Opens a hibernating socket for one staff session and its scope. */
  private upgrade(request: Request): Response {
    const config = readConfigHeader(request);
    const scope = readScopeHeader(request);
    if (!config || !scope) return Response.json({ error: 'bad_upgrade' }, { status: 400 });

    const ownName = this.ctx.id.name;
    if (ownName !== undefined && ownName !== config.locationId) {
      return Response.json({ error: 'wrong_location' }, { status: 400 });
    }

    this.applyConfig(config, Date.now());
    this.persistConfig();

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(scope);
    server.send(JSON.stringify({ type: 'state', ...this.viewFor(scope) }));

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    // A socket never changes the queue: commands travel over HTTP, where the
    // session, the origin and the role are already checked. A resync is the one
    // thing a client may ask for, and it only reads.
    if (typeof message !== 'string' || message.length > 64) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }

    if (typeof parsed !== 'object' || parsed === null) return;
    if ((parsed as { type?: unknown }).type !== 'resync') return;

    socket.send(JSON.stringify({ type: 'state', ...this.viewFor(readScope(socket)) }));
  }

  async webSocketClose(socket: WebSocket, code: number): Promise<void> {
    // 1005 and 1006 are reserved for local reporting and may not be sent, and a
    // socket that already closed throws on a second close.
    const safe = code === 1005 || code === 1006 || code < 1000 || code > 4999 ? 1000 : code;
    try {
      socket.close(safe, 'Closing');
    } catch {
      // Nothing to tidy: the peer is already gone.
    }
  }

  async webSocketError(socket: WebSocket): Promise<void> {
    try {
      socket.close(1011, 'Closing');
    } catch {
      // Nothing to tidy: the peer is already gone.
    }
  }

  /** Folds the current configuration into the state without touching numbering. */
  private applyConfig(config: LocationConfig, now: number): void {
    this.config = config;
    this.timeZone = config.timeZone;
    const day = dayKey(now, config.timeZone);

    const services: Record<string, ServiceState> = {};
    for (const input of config.services) {
      const previous = this.state.services[input.id];
      const counters = previous
        ? rollDay(previous, day)
        : { issuedToday: 0, lastNumberInt: 0, day };

      services[input.id] = {
        id: input.id,
        name: input.name,
        prefix: input.prefix,
        active: input.active,
        noShowSeconds: input.noShowSeconds,
        capacityPerDay: input.capacityPerDay,
        // Pausing is live state, so it survives a configuration refresh.
        paused: previous?.paused ?? false,
        ...counters,
      };
    }

    const counters: QueueState['counters'] = {};
    for (const input of config.counters) {
      counters[input.id] = {
        id: input.id,
        name: input.name,
        open: input.open,
        serviceIds: [...input.serviceIds],
      };
    }

    this.state.services = services;
    this.state.counters = counters;
    this.state.locationOpen = config.locationOpen;
    this.state.day = day;
  }

  private persistConfig(): void {
    if (!this.config) return;
    const json = JSON.stringify(this.config);
    if (json === this.configStored) return;

    this.ctx.storage.sql.exec(
      `INSERT INTO queue_config (id, config) VALUES (1, ?)
       ON CONFLICT(id) DO UPDATE SET config = excluded.config`,
      json,
    );
    this.configStored = json;
  }

  private snapshot(now: number): QueueSnapshot {
    return {
      seq: this.seq,
      now,
      day: this.state.day,
      locationOpen: this.state.locationOpen,
      services: Object.values(this.state.services),
      counters: Object.values(this.state.counters),
      tickets: this.state.tickets,
      durations: this.state.durations,
    };
  }

  private viewFor(scope: SocketScope) {
    // A display is checked first: its scope names no services, which would
    // otherwise read as every line and send it a staff view.
    if (scope.board === true) return boardView(this.snapshot(Date.now()));

    if (scope.ticket !== undefined) {
      const view = this.ticketView(scope.ticket);
      // A ticket the object has never heard of is not shown as a queue: the
      // client is told the ticket is gone rather than sent a staff view.
      return view ?? { gone: true, seq: this.seq, now: Date.now() };
    }

    return staffView(
      this.snapshot(Date.now()),
      scope.services === null ? null : new Set(scope.services),
    );
  }

  private ticketView(ticketId: string): CustomerView | null {
    const ticket = this.state.tickets.find((row) => row.id === ticketId) ?? this.archived(ticketId);
    if (!ticket) return null;
    return customerView(this.snapshot(Date.now()), ticket);
  }

  /** The ticket as it ended, read from the row written when it left the line. */
  private archived(ticketId: string): Ticket | null {
    const row = this.ctx.storage.sql
      .exec('SELECT payload FROM finished_ticket WHERE id = ?', ticketId)
      .toArray()[0];
    if (typeof row?.payload !== 'string') return null;

    try {
      return JSON.parse(row.payload) as Ticket;
    } catch {
      return null;
    }
  }

  private success(ticketId: string | null, now: number): CommandReply {
    return { ok: true, seq: this.seq, now, ticketId, view: this.snapshot(now) };
  }

  private failure(
    outcome: { code: FailureCode; reason: string; ticketId?: string },
    now: number,
  ): CommandReply {
    const reply: CommandReply = {
      ok: false,
      seq: this.seq,
      now,
      code: outcome.code,
      reason: outcome.reason,
      view: this.snapshot(now),
    };

    if (outcome.ticketId !== undefined) return { ...reply, ticketId: outcome.ticketId };
    return reply;
  }

  /** Writes finished tickets once, keeps the live snapshot small, bumps the version. */
  private async commit(next: QueueState, now: number): Promise<void> {
    const live: Ticket[] = [];
    for (const ticket of next.tickets) {
      if (isTerminal(ticket.state)) {
        this.ctx.storage.sql.exec(
          'INSERT OR REPLACE INTO finished_ticket (id, finished_at, payload) VALUES (?, ?, ?)',
          ticket.id,
          ticket.finishedAt ?? now,
          JSON.stringify(ticket),
        );
        // A finished ticket must not ring a phone tomorrow from a fork lift
        // phone retry, so its subscriptions go with it.
        await forgetTicket(this.env, ticket.id).catch(() => undefined);
      } else {
        live.push(ticket);
      }
    }

    next.tickets = live;
    this.ctx.storage.sql.exec(
      `INSERT INTO queue_state (id, seq, time_zone, snapshot, updated_at)
       VALUES (1, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         seq = excluded.seq,
         time_zone = excluded.time_zone,
         snapshot = excluded.snapshot,
         updated_at = excluded.updated_at`,
      this.seq + 1,
      this.timeZone,
      JSON.stringify(next),
      now,
    );

    this.persistConfig();

    this.seq += 1;
    this.state = next;
    this.broadcast();
    // A push service is a slow third party, so it never holds up the queue.
    this.ctx.waitUntil(this.notify());
    await this.scheduleAlarm(now);
  }

  /** How many people are waiting in front of this ticket, by arrival order. */
  private aheadOf(ticket: Ticket): number {
    return this.state.tickets.filter(
      (other) =>
        other.serviceId === ticket.serviceId &&
        other.state === 'waiting' &&
        (other.issuedAt < ticket.issuedAt ||
          (other.issuedAt === ticket.issuedAt && other.numberInt < ticket.numberInt)),
    ).length;
  }

  /**
   * Two notices: being called, and being close enough to come back. Each goes
   * once, which the subscription row records so a later commit does not repeat
   * it. A ticket with no subscription costs one query for the whole location.
   */
  private async notify(): Promise<void> {
    const locationId = this.config?.locationId;
    if (locationId === undefined) return;

    const called = this.state.tickets.filter((ticket) => ticket.state === 'called');
    const near = this.state.tickets.filter(
      (ticket) => ticket.state === 'waiting' && this.aheadOf(ticket) <= 2,
    );
    if (called.length === 0 && near.length === 0) return;

    const subscribers = await subscribersFor(this.env, locationId).catch(() => []);
    if (subscribers.length === 0) return;

    await Promise.all(
      called.map((ticket) => {
        const counter = ticket.counterId ? this.state.counters[ticket.counterId] : undefined;
        return this.sendTo(subscribers, ticket, {
          kind: 'called',
          title: 'It is your turn',
          body: `Go to ${counter?.name ?? 'the counter'}.`,
          number: ticket.number,
        });
      }),
    );

    await Promise.all(
      near.map((ticket) =>
        this.sendTo(subscribers, ticket, {
          kind: 'near',
          title: 'You are nearly up',
          body: `Your number is ${ticket.number}.`,
          number: ticket.number,
        }),
      ),
    );
  }

  private async sendTo(
    subscribers: Awaited<ReturnType<typeof subscribersFor>>,
    ticket: Ticket,
    notice: Parameters<typeof deliver>[2],
  ): Promise<void> {
    const held = subscribers.filter((row) => row.ticketId === ticket.id);
    await Promise.all(held.map((row) => deliver(this.env, row, notice)));
  }

  /** One message per socket, each shaped by the scope that socket was opened with. */
  private broadcast(): void {
    const sockets = this.ctx.getWebSockets();
    if (sockets.length === 0) return;

    for (const socket of sockets) {
      try {
        socket.send(JSON.stringify({ type: 'state', ...this.viewFor(readScope(socket)) }));
      } catch {
        // A socket that cannot be written to is already gone; the close handler
        // will tidy it up, and a stale one must not stop the others.
        socket.close(1011, 'Closing');
      }
    }
  }

  /**
   * One alarm per location serves both jobs: the next no-show deadline and the
   * roll of the day. It is capped at an hour so a daylight-saving change can
   * only ever delay the roll, never skip it, and the wake itself rechecks.
   */
  private async scheduleAlarm(now: number): Promise<void> {
    let next = Math.min(nextDayStart(now, this.timeZone), now + 3_600_000);

    for (const ticket of this.state.tickets) {
      if (ticket.state !== 'called') continue;
      const service = this.state.services[ticket.serviceId];
      if (!service) continue;
      const deadline = noShowDeadline(ticket, service);
      if (deadline < next) next = deadline;
    }

    await this.ctx.storage.setAlarm(Math.max(next, now + 1_000));
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    const day = dayKey(now, this.timeZone);

    let next = this.state;
    let changed = false;

    const services: Record<string, ServiceState> = {};
    for (const [id, service] of Object.entries(next.services)) {
      const rolled = rollDay(service, day);
      if (rolled !== service) changed = true;
      services[id] = rolled;
    }
    if (changed) next = { ...next, services };
    if (next.day !== day) {
      next = { ...next, day };
      changed = true;
    }

    for (const ticket of next.tickets) {
      if (ticket.state !== 'called') continue;
      const outcome = applyCommand(next, {
        type: 'noShow',
        at: now,
        actor: 'system',
        ticketId: ticket.id,
      });
      if (outcome.ok) {
        next = outcome.state;
        changed = true;
      }
    }

    if (changed) {
      await this.commit(next, now);
    } else {
      await this.scheduleAlarm(now);
    }
  }
}

function toEngineCommand(
  command: StaffCommand,
  actor: 'agent' | 'manager' | 'owner',
  at: number,
): Command {
  switch (command.type) {
    case 'pause':
      return { type: 'pause', at, actor, serviceId: command.serviceId };
    case 'resume':
      return { type: 'resume', at, actor, serviceId: command.serviceId };
    case 'openCounter':
      return { type: 'openCounter', at, actor, counterId: command.counterId };
    case 'closeCounter':
      return { type: 'closeCounter', at, actor, counterId: command.counterId };
    case 'walkIn':
      return {
        type: 'join',
        at,
        actor,
        ticketId: crypto.randomUUID(),
        serviceId: command.serviceId,
        deviceId: null,
        firstName: command.firstName,
        source: 'walkin',
      };
    case 'serve':
      return {
        type: 'serve',
        at,
        actor,
        ticketId: command.ticketId,
        counterId: command.counterId ?? '',
      };
    case 'recall':
      return {
        type: 'recall',
        at,
        actor,
        ticketId: command.ticketId,
        counterId: command.counterId ?? '',
      };
    case 'noShow':
      return { type: 'noShow', at, actor, ticketId: command.ticketId };
    case 'finish':
      return { type: 'finish', at, actor, ticketId: command.ticketId };
    case 'remove':
      return { type: 'remove', at, actor, ticketId: command.ticketId };
    case 'transfer':
      return {
        type: 'transfer',
        at,
        actor,
        ticketId: command.ticketId,
        targetServiceId: command.targetServiceId ?? '',
        newTicketId: crypto.randomUUID(),
      };
  }
}

function readScope(socket: WebSocket): SocketScope {
  const parsed = socketScopeSchema.safeParse(socket.deserializeAttachment());
  // An attachment that cannot be read means the scope is unknown, and an
  // unknown scope must show nothing rather than everything.
  return parsed.success ? parsed.data : { services: [] };
}

function decodeHeader(request: Request, name: string): unknown | null {
  const header = request.headers.get(name);
  if (!header || header.length > 8_000) return null;

  try {
    return JSON.parse(new TextDecoder().decode(fromBase64url(header)));
  } catch {
    return null;
  }
}

function readConfigHeader(request: Request): LocationConfig | null {
  const parsed = locationConfigSchema.safeParse(decodeHeader(request, 'X-Queue-Config'));
  return parsed.success ? parsed.data : null;
}

function readScopeHeader(request: Request): SocketScope | null {
  const parsed = socketScopeSchema.safeParse(decodeHeader(request, 'X-Queue-Scope'));
  return parsed.success ? parsed.data : null;
}

function emptyState(): QueueState {
  return { locationOpen: true, day: '', services: {}, counters: {}, tickets: [], durations: [] };
}

function parseConfig(raw: string): LocationConfig | null {
  try {
    const parsed = locationConfigSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function readState(raw: string): QueueState {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object') throw new Error('queue snapshot is not an object');

  const candidate = parsed as Partial<QueueState>;
  if (
    typeof candidate.day !== 'string' ||
    typeof candidate.locationOpen !== 'boolean' ||
    typeof candidate.services !== 'object' ||
    candidate.services === null ||
    typeof candidate.counters !== 'object' ||
    candidate.counters === null ||
    !Array.isArray(candidate.tickets) ||
    !Array.isArray(candidate.durations)
  ) {
    throw new Error('queue snapshot is missing fields');
  }

  return candidate as QueueState;
}
