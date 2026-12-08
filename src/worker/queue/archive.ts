import { isTerminal, type Ticket } from '../../core/queue';
import type { Env } from '../env';
import { queueTicketEvents } from '../webhooks/deliver';
import { askObject } from './client';
import type { LocationConfig } from './protocol';

/**
 * A finished ticket leaves the live queue at once but reaches D1 a moment later.
 * The object keeps it until the Worker says the row is written, so a failed
 * write delays analytics without losing the ticket, and a retry cannot duplicate
 * the row because the id is the same one the object used.
 */
export async function archiveFinished(env: Env, config: LocationConfig): Promise<number> {
  const business = await env.DB.prepare('SELECT business_id FROM location WHERE id = ?')
    .bind(config.locationId)
    .first<{ business_id: string }>();
  if (!business) return 0;

  let written = 0;
  for (let round = 0; round < 5; round += 1) {
    const reply = await askObject<{ tickets: Ticket[] }>(env, config.locationId, {
      type: 'finished',
      config,
      limit: 100,
    });

    const tickets = reply.tickets.filter((ticket) => isTerminal(ticket.state));
    if (tickets.length === 0) break;

    await env.DB.batch(
      tickets.map((ticket) =>
        env.DB.prepare(
          `INSERT OR IGNORE INTO ticket
             (id, business_id, location_id, service_id, number, number_int, counter_id, state,
              source, first_name, issued_at, called_at, served_at, finished_at,
              wait_seconds, service_seconds, transfer_to_ticket_id, late)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
        ).bind(
          ticket.id,
          business.business_id,
          config.locationId,
          ticket.serviceId,
          ticket.number,
          ticket.numberInt,
          ticket.counterId,
          ticket.state,
          ticket.source,
          ticket.firstName,
          ticket.issuedAt,
          ticket.calledAt,
          ticket.servedAt,
          ticket.finishedAt ?? ticket.issuedAt,
          secondsBetween(ticket.issuedAt, ticket.calledAt ?? ticket.finishedAt),
          secondsBetween(ticket.servedAt, ticket.finishedAt),
          ticket.late ? 1 : 0,
        ),
      ),
    );

    await askObject(env, config.locationId, {
      type: 'archived',
      config,
      ids: tickets.map((ticket) => ticket.id),
    });

    // After the archive write, so a retried batch cannot announce a ticket twice.
    await queueTicketEvents(
      env,
      business.business_id,
      tickets.map((ticket) => ({
        id: ticket.id,
        number: ticket.number,
        serviceId: ticket.serviceId,
        state: ticket.state,
        issuedAt: ticket.issuedAt,
        finishedAt: ticket.finishedAt,
        counterId: ticket.counterId,
        late: ticket.late,
      })),
    ).catch((error) => {
      console.error(
        'webhook queue',
        config.locationId,
        error instanceof Error ? error.name : 'unknown',
      );
    });

    written += tickets.length;
    if (reply.tickets.length < 100) break;
  }

  return written;
}

function secondsBetween(from: number | null, to: number | null): number | null {
  if (from === null || to === null || to < from) return null;
  return Math.round((to - from) / 1_000);
}
