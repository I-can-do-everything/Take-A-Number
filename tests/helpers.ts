import { env } from 'cloudflare:test';
import migration from '../src/db/migrations/0000_oval_prodigy.sql?raw';
import { sha256Hex } from '../src/worker/lib/crypto';
import { sessionCookieName } from '../src/worker/lib/session';

let migrated = false;

export async function migrate(): Promise<void> {
  if (migrated) return;
  for (const statement of migration.split('--> statement-breakpoint')) {
    const sql = statement.trim();
    if (sql.length > 0) await env.DB.prepare(sql).run();
  }
  migrated = true;
}

export async function wipe(): Promise<void> {
  const tables = ['session', 'staff', 'location', 'service', 'business', 'ticket', 'audit_log'];
  for (const table of tables) await env.DB.prepare(`DELETE FROM ${table}`).run();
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

  // A second staff member, so a list route has something to leak if tenancy is wrong.
  await env.DB.prepare(
    `INSERT INTO staff (id, business_id, name, role, credential_version, created_at) VALUES (?, ?, ?, 'agent', 0, ?)`,
  )
    .bind(crypto.randomUUID(), businessId, `${name} second`, Date.now())
    .run();

  const token = `token-${businessId}-${role}`;
  const pepper = (env as unknown as { SESSION_PEPPER: string }).SESSION_PEPPER;
  const hash = await sha256Hex(`${pepper}:${token}`);
  const now = Date.now();

  await env.DB.prepare(
    `INSERT INTO session (id, business_id, staff_id, token_hash, credential_version, created_at, expires_at, last_seen_at)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?)`,
  )
    .bind(crypto.randomUUID(), businessId, staffId, hash, now, now + 3_600_000, now)
    .run();

  // The test origin is https, so the cookie carries the __Host- prefix.
  return {
    businessId,
    staffId,
    cookie: `${sessionCookieName('https://take-a-number.test')}=${token}`,
  };
}
