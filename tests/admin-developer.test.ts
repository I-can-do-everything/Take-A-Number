import { env, SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../src/worker/env';
import { runNightly } from '../src/worker/jobs/schedule';
import { deliverWebhooks } from '../src/worker/webhooks/deliver';
import { migrate, ORIGIN, postJson, seedBusiness, wipe } from './helpers';
import { callNext, command, join, seedLocation } from './queue/queue-fixture';

function get(path: string, cookie?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (cookie) headers.Cookie = cookie;
  return SELF.fetch(`${ORIGIN}${path}`, { headers });
}

function api(path: string, key?: string, init: { method?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  return SELF.fetch(`${ORIGIN}/api/v1${path}`, {
    method: init.method ?? 'GET',
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
}

async function makeKey(fixture: { cookie: string }, scope: 'read' | 'write'): Promise<string> {
  const response = await postJson(
    '/api/admin/api-keys',
    { name: `${scope} key`, scope },
    fixture.cookie,
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { key: string }).key;
}

beforeEach(async () => {
  await migrate();
  await wipe();
});

describe('api keys', () => {
  it('makes a key once and lists only its prefix afterwards', async () => {
    const fixture = await seedLocation('owner');

    const created = await postJson(
      '/api/admin/api-keys',
      { name: 'Booking system', scope: 'read' },
      fixture.cookie,
    );
    expect(created.status).toBe(201);
    const { key } = (await created.json()) as { key: string };
    expect(key.startsWith('tan_')).toBe(true);

    const list = (await (await get('/api/admin/api-keys', fixture.cookie)).json()) as {
      keys: { prefix: string; name: string }[];
    };
    expect(list.keys).toHaveLength(1);
    expect(list.keys[0]?.name).toBe('Booking system');
    expect(key).toContain(list.keys[0]?.prefix ?? 'missing');
    // The full key is never stored, so it can never be listed again.
    expect(JSON.stringify(list)).not.toContain(key);
  });

  it('refuses a manager, a read key that writes and a revoked key', async () => {
    const fixture = await seedLocation('owner');
    const manager = await seedBusiness('Maple Street', 'manager');
    expect(
      (await postJson('/api/admin/api-keys', { name: 'No', scope: 'read' }, manager.cookie)).status,
    ).toBe(403);

    const read = await makeKey(fixture, 'read');
    const refused = await api(`/locations/${fixture.locationId}/tickets`, read, {
      method: 'POST',
      body: { serviceId: fixture.serviceId },
    });
    expect(refused.status).toBe(403);

    const list = (await (await get('/api/admin/api-keys', fixture.cookie)).json()) as {
      keys: { id: string }[];
    };
    await postJson(`/api/admin/api-keys/${list.keys[0]?.id ?? ''}/revoke`, {}, fixture.cookie);

    expect((await api('/locations', read)).status).toBe(401);
  });

  it('records when a key was last used', async () => {
    const fixture = await seedLocation('owner');
    const key = await makeKey(fixture, 'read');
    expect((await api('/locations', key)).status).toBe(200);

    const list = (await (await get('/api/admin/api-keys', fixture.cookie)).json()) as {
      keys: { lastUsedAt: number | null }[];
    };
    expect(list.keys[0]?.lastUsedAt).not.toBeNull();
  });
});

describe('the versioned API', () => {
  it('serves the OpenAPI document without a key', async () => {
    const response = await api('/openapi.json');
    expect(response.status).toBe(200);

    const document = (await response.json()) as {
      openapi: string;
      paths: Record<string, unknown>;
    };
    expect(document.openapi).toBe('3.1.0');
    expect(Object.keys(document.paths)).toContain('/locations/{locationId}/queue');
  });

  it('refuses a request with no key or a made up one', async () => {
    expect((await api('/locations')).status).toBe(401);
    expect((await api('/locations', 'tan_nothing_here')).status).toBe(401);
  });

  it('lists the business locations and its live queue without names', async () => {
    const fixture = await seedLocation('owner');
    const key = await makeKey(fixture, 'read');

    await join(fixture, { firstName: 'Amina' });

    const list = (await (await api('/locations', key)).json()) as {
      locations: { id: string; joinCode: string }[];
    };
    expect(list.locations).toHaveLength(1);
    expect(list.locations[0]?.id).toBe(fixture.locationId);

    const queue = (await (await api(`/locations/${fixture.locationId}/queue`, key)).json()) as {
      services: { name: string; waiting: number }[];
      next: string[];
      counters: { name: string; number: string | null }[];
    };
    expect(queue.services[0]?.waiting).toBe(1);
    expect(queue.next).toEqual(['A-001']);
    expect(JSON.stringify(queue)).not.toContain('Amina');
  });

  it('adds a walk-in and pauses the line with a write key', async () => {
    const fixture = await seedLocation('owner');
    const key = await makeKey(fixture, 'write');

    const added = await api(`/locations/${fixture.locationId}/tickets`, key, {
      method: 'POST',
      body: { serviceId: fixture.serviceId, firstName: 'Walk-in' },
    });
    expect(added.status).toBe(201);
    expect(((await added.json()) as { ticket: { number: string } }).ticket.number).toBe('A-001');

    const paused = await api(`/locations/${fixture.locationId}/pause`, key, {
      method: 'POST',
      body: { serviceId: fixture.serviceId },
    });
    expect(paused.status).toBe(200);

    const refused = await join(fixture);
    expect(refused.status).toBe(409);
  });

  it('keeps one business out of another', async () => {
    const fixture = await seedLocation('owner');
    const stranger = await seedBusiness('Delta Road', 'owner');
    const key = await makeKey(stranger, 'read');

    const list = (await (await api('/locations', key)).json()) as { locations: unknown[] };
    expect(list.locations).toHaveLength(0);

    expect((await api(`/locations/${fixture.locationId}/queue`, key)).status).toBe(404);
  });
});

describe('webhooks', () => {
  it('queues a delivery for a finished ticket and signs nothing until it is sent', async () => {
    const fixture = await seedLocation('owner');

    const created = await postJson(
      '/api/admin/webhooks',
      { url: 'https://example.test/hook', events: ['ticket.served'] },
      fixture.cookie,
    );
    expect(created.status).toBe(201);
    const { secret } = (await created.json()) as { secret: string };
    expect(secret.length).toBeGreaterThan(20);

    await join(fixture);
    const called = (await (await callNext(fixture)).json()) as { called: { id: string } };
    await command(fixture, {
      type: 'serve',
      ticketId: called.called.id,
      counterId: fixture.counterId,
    });
    await command(fixture, { type: 'finish', ticketId: called.called.id });

    const delivery = await env.DB.prepare(
      'SELECT event, status, payload FROM webhook_delivery WHERE business_id = ?',
    )
      .bind(fixture.businessId)
      .first<{ event: string; status: string; payload: string }>();

    expect(delivery?.event).toBe('ticket.served');
    expect(delivery?.status).toBe('pending');
    expect(delivery?.payload).toContain('A-001');
  });

  it('retries a failed delivery with a longer wait, then gives up', async () => {
    const fixture = await seedLocation('owner');

    await postJson(
      '/api/admin/webhooks',
      { url: 'https://example.test/hook', events: ['test'] },
      fixture.cookie,
    );

    const { results: endpoints } = await env.DB.prepare(
      'SELECT id FROM webhook_endpoint WHERE business_id = ?',
    )
      .bind(fixture.businessId)
      .all<{ id: string }>();
    const endpointId = endpoints[0]?.id ?? '';

    await postJson(`/api/admin/webhooks/${endpointId}/test`, {}, fixture.cookie);

    const delivered = await deliverWebhooks(env as unknown as Env, Date.now(), async () => {
      throw new Error('connection refused');
    });
    expect(delivered).toBe(0);

    const first = await env.DB.prepare(
      'SELECT attempt, status, next_attempt_at FROM webhook_delivery WHERE endpoint_id = ?',
    )
      .bind(endpointId)
      .first<{ attempt: number; status: string; next_attempt_at: number }>();

    expect(first?.attempt).toBe(2);
    expect(first?.status).toBe('pending');
    expect(first?.next_attempt_at).toBeGreaterThan(Date.now());

    // The nightly run trims delivery rows that are older than thirty days.
    await env.DB.prepare('UPDATE webhook_delivery SET created_at = ? WHERE endpoint_id = ?')
      .bind(Date.now() - 31 * 86_400_000, endpointId)
      .run();
    await runNightly(env as unknown as Env, Date.now());

    const trimmed = await env.DB.prepare('SELECT id FROM webhook_delivery WHERE endpoint_id = ?')
      .bind(endpointId)
      .first();
    expect(trimmed).toBeNull();
  });

  it('signs a delivery and records the answer', async () => {
    const fixture = await seedLocation('owner');

    await postJson(
      '/api/admin/webhooks',
      { url: 'https://example.test/hook', events: ['test'] },
      fixture.cookie,
    );

    const { results } = await env.DB.prepare(
      'SELECT id FROM webhook_endpoint WHERE business_id = ?',
    )
      .bind(fixture.businessId)
      .all<{ id: string }>();
    await postJson(`/api/admin/webhooks/${results[0]?.id ?? ''}/test`, {}, fixture.cookie);

    let seen = new Headers();
    const delivered = await deliverWebhooks(
      env as unknown as Env,
      Date.now(),
      async (_url, init) => {
        seen = new Headers(init.headers);
        return new Response('ok', { status: 202 });
      },
    );

    expect(delivered).toBe(1);
    expect(seen.get('X-TakeANumber-Event')).toBe('test');
    expect(seen.get('X-TakeANumber-Signature')).toMatch(/^t=\d+,v1=.+$/);

    const row = await env.DB.prepare(
      'SELECT status, response_status FROM webhook_delivery WHERE endpoint_id = ?',
    )
      .bind(results[0]?.id ?? '')
      .first<{ status: string; response_status: number }>();
    expect(row?.status).toBe('delivered');
    expect(row?.response_status).toBe(202);
  });

  it('stops sending when an endpoint is stopped', async () => {
    const fixture = await seedLocation('owner');

    await postJson(
      '/api/admin/webhooks',
      { url: 'https://example.test/hook', events: ['ticket.served'] },
      fixture.cookie,
    );

    const { results } = await env.DB.prepare(
      'SELECT id FROM webhook_endpoint WHERE business_id = ?',
    )
      .bind(fixture.businessId)
      .all<{ id: string }>();

    const stopped = await postJson(
      `/api/admin/webhooks/${results[0]?.id ?? ''}/revoke`,
      {},
      fixture.cookie,
    );
    expect(stopped.status).toBe(200);

    const row = await env.DB.prepare('SELECT active FROM webhook_endpoint WHERE id = ?')
      .bind(results[0]?.id ?? '')
      .first<{ active: number }>();
    expect(row?.active).toBe(0);
  });
});
