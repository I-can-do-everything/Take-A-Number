import { env, SELF } from 'cloudflare:test';
import { sha256Hex } from '../src/worker/lib/crypto';
import { sessionCookieName } from '../src/worker/lib/session';

export const ORIGIN = 'https://take-a-number.test';

const migrations = import.meta.glob('../src/db/migrations/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

let migrated = false;

export async function migrate(): Promise<void> {
  if (migrated) return;
  for (const path of Object.keys(migrations).sort()) {
    for (const statement of (migrations[path] ?? '').split('--> statement-breakpoint')) {
      const sql = statement.trim();
      if (sql.length > 0) await env.DB.prepare(sql).run();
    }
  }
  migrated = true;
}

export async function wipe(): Promise<void> {
  const tables = [
    'session',
    'passkey',
    'recovery_code',
    'invite',
    'staff_service',
    'staff',
    'counter_service',
    'counter',
    'opening_hours',
    'hours_exception',
    'location',
    'service',
    'business',
    'ticket',
    'push_subscription',
    'display_pairing_code',
    'display',
    'api_key',
    'webhook_delivery',
    'webhook_endpoint',
    'analytics_daily',
    'audit_log',
  ];
  for (const table of tables) await env.DB.prepare(`DELETE FROM ${table}`).run();
}

export function pepper(): string {
  return (env as unknown as { SESSION_PEPPER: string }).SESSION_PEPPER;
}

export interface Seeded {
  businessId: string;
  staffId: string;
  cookie: string;
}

/**
 * Creates a business with one staff member and a live session, and returns the
 * cookie a browser would hold. The token is random per call so two seeded
 * businesses can never share one.
 */
export async function seedBusiness(
  name: string,
  role: 'owner' | 'manager' | 'agent',
  restricted = false,
): Promise<Seeded> {
  const businessId = crypto.randomUUID();
  const staffId = crypto.randomUUID();

  await env.DB.prepare(
    `INSERT INTO business (id, name, slug, time_zone, locale, created_at) VALUES (?, ?, ?, 'UTC', 'en', ?)`,
  )
    .bind(businessId, name, name.toLowerCase().replace(/\s+/g, '-'), Date.now())
    .run();

  await env.DB.prepare(
    `INSERT INTO staff (id, business_id, name, role, credential_version, created_at) VALUES (?, ?, ?, ?, 0, ?)`,
  )
    .bind(staffId, businessId, `${name} ${role}`, role, Date.now())
    .run();

  // A second staff member, so a list route has something to leak if tenancy is
  // wrong. Their row is a millisecond later, because two rows made in the same
  // millisecond come back from an ORDER BY created_at in either order.
  await env.DB.prepare(
    `INSERT INTO staff (id, business_id, name, role, credential_version, created_at) VALUES (?, ?, ?, 'agent', 0, ?)`,
  )
    .bind(crypto.randomUUID(), businessId, `${name} second`, Date.now() + 1)
    .run();

  const token = `token-${businessId}-${role}`;
  const hash = await sha256Hex(`${pepper()}:${token}`);
  const now = Date.now();

  await env.DB.prepare(
    `INSERT INTO session (id, business_id, staff_id, token_hash, credential_version, created_at, expires_at, last_seen_at, restricted)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      businessId,
      staffId,
      hash,
      now,
      now + 3_600_000,
      now,
      restricted ? 1 : 0,
    )
    .run();

  // The test origin is https, so the cookie carries the __Host- prefix.
  return {
    businessId,
    staffId,
    cookie: `${sessionCookieName(ORIGIN)}=${token}`,
  };
}

export interface InviteOptions {
  token?: string;
  role?: 'owner' | 'manager' | 'agent';
  expiresAt?: number;
  acceptedAt?: number | null;
}

/** Inserts an invite row directly, so a test can set the state it needs. */
export async function seedInvite(
  businessId: string,
  options: InviteOptions = {},
): Promise<{ id: string; token: string }> {
  const id = crypto.randomUUID();
  const token = options.token ?? `invite-token-${crypto.randomUUID()}`;
  const now = Date.now();

  await env.DB.prepare(
    `INSERT INTO invite (id, business_id, role, services, token_hash, expires_at, created_by, accepted_at, accepted_by)
     VALUES (?, ?, ?, '[]', ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      businessId,
      options.role ?? 'agent',
      await sha256Hex(token),
      options.expiresAt ?? now + 7 * 86_400_000,
      'seed',
      options.acceptedAt ?? null,
      options.acceptedAt === undefined || options.acceptedAt === null ? null : 'seed',
    )
    .run();

  return { id, token };
}

export async function seedRecoveryCode(
  businessId: string,
  staffId: string,
  code: string,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO recovery_code (id, business_id, staff_id, code_hash, created_at) VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      businessId,
      staffId,
      await sha256Hex(`${pepper()}:${code}`),
      Date.now(),
    )
    .run();
}

/** A JSON POST that carries the origin the Worker expects. */
export function postJson(path: string, body: unknown, cookie?: string): Promise<Response> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Origin: ORIGIN,
  };
  if (cookie) headers.Cookie = cookie;
  return SELF.fetch(`https://take-a-number.test${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}
