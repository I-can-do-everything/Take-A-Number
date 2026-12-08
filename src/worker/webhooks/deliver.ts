import type { Env } from '../env';
import { hmacSign } from '../lib/crypto';

/**
 * A webhook is a promise this product does not fully control: the endpoint can
 * be down, slow or gone. The delivery row is written in the same request that
 * finishes the ticket, and a five-minute job retries it, so a bad endpoint
 * delays a customer's integration and never the queue.
 */
export interface WebhookTicket {
  id: string;
  number: string;
  serviceId: string;
  state: string;
  issuedAt: number;
  finishedAt: number | null;
  counterId: string | null;
  late: boolean;
}

export const WEBHOOK_EVENTS = [
  'ticket.served',
  'ticket.no_show',
  'ticket.left',
  'ticket.transferred',
  'test',
] as const;

interface EndpointRow {
  id: string;
  events: string;
}

/** One delivery row per endpoint that asked for this kind of ticket. */
export async function queueTicketEvents(
  env: Env,
  businessId: string,
  tickets: WebhookTicket[],
): Promise<void> {
  if (tickets.length === 0) return;

  const { results: endpoints } = await env.DB.prepare(
    'SELECT id, events FROM webhook_endpoint WHERE business_id = ? AND active = 1',
  )
    .bind(businessId)
    .all<EndpointRow>();
  if (endpoints.length === 0) return;

  const now = Date.now();
  const statements = [];

  for (const endpoint of endpoints) {
    let wanted: string[] = [];
    try {
      const parsed: unknown = JSON.parse(endpoint.events);
      if (Array.isArray(parsed))
        wanted = parsed.filter((row): row is string => typeof row === 'string');
    } catch {
      // An endpoint whose events cannot be read receives nothing.
      continue;
    }

    for (const ticket of tickets) {
      const event = `ticket.${ticket.state}`;
      if (!wanted.includes(event) && !wanted.includes('*')) continue;

      const payload = JSON.stringify({
        event,
        createdAt: new Date(now).toISOString(),
        data: {
          ticketId: ticket.id,
          number: ticket.number,
          serviceId: ticket.serviceId,
          state: ticket.state,
          issuedAt: new Date(ticket.issuedAt).toISOString(),
          finishedAt: ticket.finishedAt === null ? null : new Date(ticket.finishedAt).toISOString(),
          counterId: ticket.counterId,
          late: ticket.late,
        },
      });

      statements.push(
        env.DB.prepare(
          `INSERT INTO webhook_delivery
             (id, business_id, endpoint_id, event, payload, attempt, status, response_status, next_attempt_at, created_at)
           VALUES (?, ?, ?, ?, ?, 1, 'pending', NULL, ?, ?)`,
        ).bind(crypto.randomUUID(), businessId, endpoint.id, event, payload, now, now),
      );
    }
  }

  if (statements.length > 0) await env.DB.batch(statements);
}

/** A test delivery proves the endpoint and the secret without a customer. */
export async function queueTestDelivery(
  env: Env,
  businessId: string,
  endpointId: string,
): Promise<void> {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO webhook_delivery
       (id, business_id, endpoint_id, event, payload, attempt, status, response_status, next_attempt_at, created_at)
     VALUES (?, ?, ?, 'test', ?, 1, 'pending', NULL, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      businessId,
      endpointId,
      JSON.stringify({ event: 'test', createdAt: new Date(now).toISOString(), data: {} }),
      now,
      now,
    )
    .run();
}

interface DeliveryRow {
  id: string;
  endpoint_id: string;
  event: string;
  payload: string;
  attempt: number;
  url: string;
  secret: string;
}

const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000];
const MAX_ATTEMPTS = 5;

/**
 * The signature covers the timestamp and the body, so a replay of an old
 * request cannot pass for a new one once the receiver checks the time.
 */
function signature(secret: string, body: string, at: number): Promise<string> {
  return hmacSign(secret, `${at}.${body}`);
}

/** Injected so a test can refuse a connection without a real network. */
export type WebhookSender = (url: string, init: RequestInit) => Promise<Response>;

export async function deliverWebhooks(
  env: Env,
  now = Date.now(),
  send: WebhookSender = (url, init) => fetch(url, init),
): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT d.id, d.endpoint_id, d.event, d.payload, d.attempt, e.url, e.secret
       FROM webhook_delivery d
       JOIN webhook_endpoint e ON e.id = d.endpoint_id
      WHERE d.status = 'pending' AND d.next_attempt_at <= ? AND e.active = 1
      ORDER BY d.next_attempt_at
      LIMIT 20`,
  )
    .bind(now)
    .all<DeliveryRow>();

  let delivered = 0;

  for (const row of results) {
    let status = 0;
    let ok = false;
    try {
      const response = await send(row.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-TakeANumber-Event': row.event,
          'X-TakeANumber-Signature': `t=${Math.floor(now / 1000)},v1=${await signature(row.secret, row.payload, now)}`,
        },
        body: row.payload,
        signal: AbortSignal.timeout(5_000),
      });
      status = response.status;
      ok = response.ok;
    } catch {
      // A refused connection is a failed attempt with no status to report.
    }

    if (ok) {
      delivered += 1;
      await env.DB.prepare(
        "UPDATE webhook_delivery SET status = 'delivered', response_status = ? WHERE id = ?",
      )
        .bind(status, row.id)
        .run();
      continue;
    }

    const attempt = row.attempt + 1;
    const exhausted = attempt > MAX_ATTEMPTS;
    const wait = BACKOFF_MS[Math.min(row.attempt - 1, BACKOFF_MS.length - 1)] ?? 60_000;

    const statements = [
      env.DB.prepare(
        `UPDATE webhook_delivery
            SET attempt = ?, status = ?, response_status = ?, next_attempt_at = ?
          WHERE id = ?`,
      ).bind(
        attempt,
        exhausted ? 'failed' : 'pending',
        status === 0 ? null : status,
        now + wait,
        row.id,
      ),
    ];

    if (exhausted) {
      statements.push(
        env.DB.prepare('UPDATE webhook_endpoint SET failures = failures + 1 WHERE id = ?').bind(
          row.endpoint_id,
        ),
      );
    }

    await env.DB.batch(statements);
  }

  return delivered;
}
