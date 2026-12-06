import type { Role } from '../env';
import { constantTimeEqual, randomToken, sha256Hex } from './crypto';

const SESSION_HOURS = 12;
const IDLE_DAYS = 7;
/** A recovery session is a foothold to register a passkey, nothing more. */
export const RECOVERY_SESSION_MINUTES = 15;

/**
 * The cookie is `__Host-` prefixed in production, which browsers only accept
 * with Secure, Path=/ and no Domain. Local development runs over http, where
 * that prefix is rejected, so the name falls back to the plain one.
 */
export function sessionCookieName(appOrigin: string): string {
  return appOrigin.startsWith('https://') ? '__Host-tan_session' : 'tan_session';
}

export function sessionCookie(appOrigin: string, token: string, maxAgeSeconds: number): string {
  const name = sessionCookieName(appOrigin);
  const secure = appOrigin.startsWith('https://') ? '; Secure' : '';
  return `${name}=${token}; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
}

export function clearSessionCookie(appOrigin: string): string {
  const name = sessionCookieName(appOrigin);
  const secure = appOrigin.startsWith('https://') ? '; Secure' : '';
  return `${name}=; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=0`;
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return null;
}

export interface SessionRow {
  id: string;
  business_id: string;
  staff_id: string;
  role: Role;
  credential_version: number;
  created_at: number;
  expires_at: number;
  last_seen_at: number;
  revoked_at: number | null;
  restricted: number;
}

export interface NewSessionOptions {
  minutes?: number;
  restricted?: boolean;
}

export async function createSession(
  db: D1Database,
  pepper: string,
  staffId: string,
  businessId: string,
  credentialVersion: number,
  options: NewSessionOptions = {},
): Promise<{ token: string; maxAge: number }> {
  const token = randomToken(32);
  const hash = await sha256Hex(`${pepper}:${token}`);
  const now = Date.now();
  const maxAge = (options.minutes ?? SESSION_HOURS * 60) * 60;

  await db
    .prepare(
      `INSERT INTO session (id, business_id, staff_id, token_hash, credential_version, created_at, expires_at, last_seen_at, restricted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      businessId,
      staffId,
      hash,
      credentialVersion,
      now,
      now + maxAge * 1000,
      now,
      options.restricted ? 1 : 0,
    )
    .run();

  return { token, maxAge };
}

/** Lifts the restriction once the person has registered the new passkey. */
export async function unrestrictSession(db: D1Database, sessionId: string): Promise<number> {
  const now = Date.now();
  const maxAge = SESSION_HOURS * 60 * 60 * 1000;
  await db
    .prepare('UPDATE session SET restricted = 0, expires_at = ? WHERE id = ?')
    .bind(now + maxAge, sessionId)
    .run();
  return SESSION_HOURS * 60 * 60;
}

export async function resolveSession(
  db: D1Database,
  pepper: string,
  token: string,
): Promise<SessionRow | null> {
  const hash = await sha256Hex(`${pepper}:${token}`);
  const row = await db
    .prepare(
      `SELECT s.id, s.business_id, s.staff_id, s.credential_version, s.created_at, s.expires_at,
              s.last_seen_at, s.revoked_at, s.restricted, st.role
         FROM session s
         JOIN staff st ON st.id = s.staff_id
        WHERE s.token_hash = ? AND s.revoked_at IS NULL`,
    )
    .bind(hash)
    .first<SessionRow>();

  if (!row) return null;

  const now = Date.now();
  if (row.expires_at < now) return null;
  if (row.last_seen_at + IDLE_DAYS * 86_400_000 < now) return null;

  // A disabled staff member loses every session, wherever it was created.
  const staff = await db
    .prepare('SELECT disabled_at, credential_version FROM staff WHERE id = ?')
    .bind(row.staff_id)
    .first<{ disabled_at: number | null; credential_version: number }>();

  if (!staff || staff.disabled_at !== null) return null;
  if (staff.credential_version !== row.credential_version) return null;

  return row;
}

/** Session ids are opaque; this only exists so a test can compare tokens. */
export function sameToken(a: string, b: string): boolean {
  return constantTimeEqual(a, b);
}
