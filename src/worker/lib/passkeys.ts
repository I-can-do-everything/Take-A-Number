import type { VerifiedRegistrationResponse, WebAuthnCredential } from '@simplewebauthn/server';
import { base64url, fromBase64url } from './crypto';

/**
 * WebAuthn binds a credential to a host, not a port, which is why the rp id is
 * the hostname alone. The expected origin is the configured one, plus the origin
 * this request arrived on when it is the same host: local development serves on
 * a different port, and a proxy may too.
 */
export function webAuthnContext(
  appOrigin: string,
  requestUrl: string,
): { rpID: string; expectedOrigin: string[] } {
  const app = new URL(appOrigin);
  const self = new URL(requestUrl);

  const origins = [app.origin];
  if (self.hostname === app.hostname && self.origin !== app.origin) origins.push(self.origin);

  return { rpID: app.hostname, expectedOrigin: origins };
}

/**
 * A row of the `passkey` table as the rest of the Worker sees it. The public key
 * is base64url text so it survives a round trip through SQLite unchanged.
 */
export interface PasskeyRow {
  id: string;
  business_id: string;
  staff_id: string;
  credential_id: string;
  public_key: string;
  counter: number;
  transports: string | null;
  backed_up: number;
  created_at: number;
  last_used_at: number | null;
}

export interface NewPasskey {
  businessId: string;
  staffId: string;
  credentialId: string;
  publicKey: string;
  counter: number;
  transports: string | null;
  backedUp: boolean;
}

export async function findPasskey(
  db: D1Database,
  credentialId: string,
): Promise<PasskeyRow | null> {
  return db
    .prepare(
      `SELECT id, business_id, staff_id, credential_id, public_key, counter, transports,
              backed_up, created_at, last_used_at
         FROM passkey
        WHERE credential_id = ?`,
    )
    .bind(credentialId)
    .first<PasskeyRow>();
}

export async function listPasskeys(db: D1Database, staffId: string): Promise<PasskeyRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, business_id, staff_id, credential_id, public_key, counter, transports,
              backed_up, created_at, last_used_at
         FROM passkey
        WHERE staff_id = ?
        ORDER BY created_at`,
    )
    .bind(staffId)
    .all<PasskeyRow>();
  return results;
}

export async function insertPasskey(db: D1Database, key: NewPasskey): Promise<void> {
  await db
    .prepare(
      `INSERT INTO passkey (id, business_id, staff_id, credential_id, public_key, counter,
                            transports, backed_up, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      key.businessId,
      key.staffId,
      key.credentialId,
      key.publicKey,
      key.counter,
      key.transports,
      key.backedUp ? 1 : 0,
      Date.now(),
    )
    .run();
}

type RegistrationInfo = Extract<
  VerifiedRegistrationResponse,
  { verified: true }
>['registrationInfo'];

/**
 * Turns a verified registration into a row. Every path that adds a passkey goes
 * through here, so the public key is encoded the same way each time.
 */
export function passkeyFromRegistration(
  businessId: string,
  staffId: string,
  info: RegistrationInfo,
): NewPasskey {
  return {
    businessId,
    staffId,
    credentialId: info.credential.id,
    publicKey: base64url(info.credential.publicKey),
    counter: info.credential.counter,
    transports: info.credential.transports ? JSON.stringify(info.credential.transports) : null,
    backedUp: info.credentialBackedUp,
  };
}

/** Shape the verifier expects. Transports are not needed for verification. */
export function toWebAuthnCredential(row: PasskeyRow): WebAuthnCredential {
  return {
    id: row.credential_id,
    publicKey: fromBase64url(row.public_key),
    counter: row.counter,
  };
}
