import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/worker/env';
import { deliver, subscribersFor } from '../src/worker/push/send';
import { migrate, ORIGIN, postJson, wipe } from './helpers';
import { type Fixture, join, seedLocation } from './queue/queue-fixture';

const ENDPOINT = 'https://push.example.test/send/abc';

function toBase64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** A browser subscription: a real ECDH key pair and an auth secret. */
async function phoneSubscription() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return {
    endpoint: ENDPOINT,
    keys: {
      p256dh: toBase64url(publicKey),
      auth: toBase64url(crypto.getRandomValues(new Uint8Array(16))),
    },
  };
}

interface Posted {
  url: string;
  headers: Headers;
  bytes: number;
}

let restoreFetch: (() => void) | null = null;

function bindings(): Env {
  return env as unknown as Env;
}

/** Stands in for the push service, which is the one thing these tests cannot reach. */
function intercept(status: number, sink: Posted[]): void {
  const real = globalThis.fetch;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input instanceof Request ? input : String(input), init);
    const body = await request.arrayBuffer();
    sink.push({ url: request.url, headers: request.headers, bytes: body.byteLength });
    return new Response('', { status });
  };
  restoreFetch = () => {
    globalThis.fetch = real;
  };
}

async function joined(fixture: Fixture) {
  const response = await join(fixture);
  const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const body = (await response.json()) as { ticket: { id: string; number: string } };
  return { cookie, ticketId: body.ticket.id, number: body.ticket.number };
}

/** A real P-256 pair, because the payload is encrypted to it. */
async function vapidKeys(): Promise<Pick<Env, 'VAPID_PUBLIC_KEY' | 'VAPID_PRIVATE_KEY'>> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ]);
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return {
    VAPID_PUBLIC_KEY: toBase64url(raw),
    VAPID_PRIVATE_KEY: jwk.d ?? '',
  };
}

async function stored(fixture: Fixture, cookie: string) {
  await postJson('/api/ticket/push', await phoneSubscription(), cookie);
  const rows = await subscribersFor(bindings(), fixture.locationId);
  const row = rows[0];
  if (!row) throw new Error('the subscription was not stored');
  return row;
}

async function sendEnv(): Promise<Env> {
  return { ...bindings(), ...(await vapidKeys()) } as Env;
}

beforeEach(async () => {
  await migrate();
  await wipe();
});

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
});

describe('subscribing a phone', () => {
  it('stores the phone against the ticket in the cookie', async () => {
    const fixture = await seedLocation();
    const { cookie, ticketId } = await joined(fixture);

    const response = await postJson('/api/ticket/push', await phoneSubscription(), cookie);
    expect(response.status).toBe(201);

    const row = await env.DB.prepare(
      'SELECT ticket_id, location_id FROM push_subscription WHERE endpoint = ?',
    )
      .bind(ENDPOINT)
      .first<{ ticket_id: string; location_id: string }>();

    expect(row?.ticket_id).toBe(ticketId);
    expect(row?.location_id).toBe(fixture.locationId);
  });

  it('replaces the row when the same phone subscribes again', async () => {
    const fixture = await seedLocation();
    const { cookie } = await joined(fixture);

    const phone = await phoneSubscription();
    expect((await postJson('/api/ticket/push', phone, cookie)).status).toBe(201);
    expect((await postJson('/api/ticket/push', phone, cookie)).status).toBe(201);

    const row = await env.DB.prepare(
      'SELECT COUNT(*) AS total FROM push_subscription WHERE endpoint = ?',
    )
      .bind(ENDPOINT)
      .first<{ total: number }>();
    expect(row?.total).toBe(1);
  });

  it('refuses a subscription without a ticket or over plain http', async () => {
    const fixture = await seedLocation();
    const { cookie } = await joined(fixture);

    expect((await postJson('/api/ticket/push', await phoneSubscription())).status).toBe(401);

    const plain = await postJson(
      '/api/ticket/push',
      { ...(await phoneSubscription()), endpoint: 'http://push.example.test/send/abc' },
      cookie,
    );
    expect(plain.status).toBe(400);
  });

  it('forgets a phone on request', async () => {
    const fixture = await seedLocation();
    const { cookie } = await joined(fixture);
    await postJson('/api/ticket/push', await phoneSubscription(), cookie);

    expect((await postJson('/api/ticket/push/remove', { endpoint: ENDPOINT }, cookie)).status).toBe(
      200,
    );

    const row = await env.DB.prepare('SELECT id FROM push_subscription WHERE endpoint = ?')
      .bind(ENDPOINT)
      .first();
    expect(row).toBeNull();
  });

  it('answers the public key the browser needs', async () => {
    const response = await SELF.fetch(`${ORIGIN}/api/ticket/push`);
    expect(await response.json()).toEqual({ key: 'test-vapid-public-key' });
  });
});

describe('sending a notice', () => {
  it('posts an encrypted message once and records that it went', async () => {
    const fixture = await seedLocation();
    const { cookie, number } = await joined(fixture);
    const row = await stored(fixture, cookie);

    const posted: Posted[] = [];
    intercept(201, posted);

    const notice = {
      kind: 'called' as const,
      title: 'It is your turn',
      body: 'Go to Chair 1.',
      number,
    };
    await deliver(await sendEnv(), row, notice);

    expect(posted).toHaveLength(1);
    expect(posted[0]?.url).toBe(ENDPOINT);
    expect(posted[0]?.headers.get('authorization')?.startsWith('vapid t=')).toBe(true);
    expect(posted[0]?.headers.get('authorization')).toContain(', k=');
    expect(posted[0]?.headers.get('content-encoding')).toBe('aes128gcm');
    // Padded to a constant size, so the ciphertext says nothing about the text.
    expect(posted[0]?.bytes ?? 0).toBeGreaterThan(64);

    const marked = await env.DB.prepare('SELECT called_sent_at FROM push_subscription WHERE id = ?')
      .bind(row.id)
      .first<{ called_sent_at: number | null }>();
    expect(marked?.called_sent_at).not.toBeNull();

    // The next commit of the same ticket must not ring the phone again.
    await deliver(
      await sendEnv(),
      { ...row, calledSentAt: marked?.called_sent_at ?? null },
      notice,
    );
    expect(posted).toHaveLength(1);
  });

  it('drops a subscription the push service has thrown away', async () => {
    const fixture = await seedLocation();
    const { cookie, number } = await joined(fixture);
    const row = await stored(fixture, cookie);

    const posted: Posted[] = [];
    intercept(410, posted);

    await deliver(await sendEnv(), row, {
      kind: 'near',
      title: 'You are nearly up',
      body: number,
      number,
    });

    expect(posted).toHaveLength(1);

    const left = await env.DB.prepare('SELECT id FROM push_subscription WHERE id = ?')
      .bind(row.id)
      .first();
    expect(left).toBeNull();
  });
});
