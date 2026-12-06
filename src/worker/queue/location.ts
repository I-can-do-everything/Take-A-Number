import {
  applyCommand,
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
import {
  type CommandReply,
  type LocationConfig,
  type QueueSnapshot,
  queueRequestSchema,
} from './protocol';

/**
 * One object per location. It holds the live queue and nothing else: the
 * configuration arrives with each command, and finished tickets move out of the
 * snapshot the moment they end, so a day of trade does not make every write
 * heavier than the last.
 */
export class LocationQueue implements DurableObject {
  private state: QueueState = emptyState();
  private seq = 0;
  private timeZone = 'UTC';

  constructor(private readonly ctx: DurableObjectState) {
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
         payload TEXT NOT NULL
       )`,
    );
  }

  private load(): void {
    const row = this.ctx.storage.sql
      .exec('SELECT seq, time_zone, snapshot FROM queue_state WHERE id = 1')
      .toArray()[0];

    if (!row) return;

    this.seq = Number(row.seq ?? 0);
    this.timeZone = String(row.time_zone ?? 'UTC');
    this.state = readState(String(row.snapshot ?? ''));
  }

  async fetch(request: Request): Promise<Response> {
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
      case 'snapshot':
        return Response.json(this.snapshot(now));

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
    }
  }

  /** Folds the current configuration into the state without touching numbering. */
  private applyConfig(config: LocationConfig, now: number): void {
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

    this.seq += 1;
    this.state = next;
    await this.scheduleAlarm(now);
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

function emptyState(): QueueState {
  return { locationOpen: true, day: '', services: {}, counters: {}, tickets: [], durations: [] };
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
