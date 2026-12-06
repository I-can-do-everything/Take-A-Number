import {
  buildPushPayload,
  type PushSubscription,
  type VapidKeys,
} from '@block65/webcrypto-web-push';
import type { Env } from '../env';

/**
 * A subscription is tied to a ticket, not to a person: the customer has no
 * account, and when the ticket ends the row goes with it.
 */
export interface Subscriber {
  id: string;
  ticketId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  nearSentAt: number | null;
  calledSentAt: number | null;
}

/** What the phone shows: near the front of the line, or it is your turn. */
export interface Notice {
  kind: 'near' | 'called';
  title: string;
  body: string;
  number: string;
}

interface Row {
  id: string;
  ticket_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  near_sent_at: number | null;
  called_sent_at: number | null;
}

/** One query per commit, however many people are waiting. */
export async function subscribersFor(env: Env, locationId: string): Promise<Subscriber[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, ticket_id, endpoint, p256dh, auth, near_sent_at, called_sent_at
       FROM push_subscription
      WHERE location_id = ?`,
  )
    .bind(locationId)
    .all<Row>();

  return results.map((row) => ({
    id: row.id,
    ticketId: row.ticket_id,
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    auth: row.auth,
    nearSentAt: row.near_sent_at,
    calledSentAt: row.called_sent_at,
  }));
}

export async function forgetSubscription(env: Env, id: string): Promise<void> {
  await env.DB.prepare('DELETE FROM push_subscription WHERE id = ?').bind(id).run();
}

/** A ticket that has ended has nothing left to tell. */
export async function forgetTicket(env: Env, ticketId: string): Promise<void> {
  await env.DB.prepare('DELETE FROM push_subscription WHERE ticket_id = ?').bind(ticketId).run();
}

/**
 * Each notice is sent once. A push service that answers 404 or 410 has thrown
 * the subscription away, which is the signal to stop trying; any other failure
 * only marks the row so a later send can try again.
 */
export async function deliver(env: Env, subscriber: Subscriber, notice: Notice): Promise<void> {
  if (env.VAPID_PUBLIC_KEY === '' || env.VAPID_PRIVATE_KEY === '') return;

  const sentColumn = notice.kind === 'near' ? 'near_sent_at' : 'called_sent_at';
  if (notice.kind === 'near' ? subscriber.nearSentAt !== null : subscriber.calledSentAt !== null) {
    return;
  }

  const vapid: VapidKeys = {
    subject: env.VAPID_SUBJECT,
    publicKey: env.VAPID_PUBLIC_KEY,
    privateKey: env.VAPID_PRIVATE_KEY,
  };
  const subscription: PushSubscription = {
    endpoint: subscriber.endpoint,
    expirationTime: null,
    keys: { p256dh: subscriber.p256dh, auth: subscriber.auth },
  };

  try {
    const payload = await buildPushPayload(
      { data: JSON.stringify(notice), options: { ttl: 900 } },
      subscription,
      vapid,
    );
    const response = await fetch(subscriber.endpoint, payload);

    if (response.status === 404 || response.status === 410) {
      await forgetSubscription(env, subscriber.id);
      return;
    }

    if (response.ok) {
      // The column name comes from the two literals above, never from input.
      await env.DB.prepare(
        `UPDATE push_subscription SET ${sentColumn} = ?, failed_at = NULL WHERE id = ?`,
      )
        .bind(Date.now(), subscriber.id)
        .run();
    } else {
      await env.DB.prepare('UPDATE push_subscription SET failed_at = ? WHERE id = ?')
        .bind(Date.now(), subscriber.id)
        .run();
    }
  } catch {
    await env.DB.prepare('UPDATE push_subscription SET failed_at = ? WHERE id = ?')
      .bind(Date.now(), subscriber.id)
      .run()
      .catch(() => undefined);
  }
}
