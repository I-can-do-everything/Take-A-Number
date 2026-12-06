import {
  type AuthenticationResponseJSON,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { Hono } from 'hono';
import { z } from 'zod';
import { inviteRefusal, inviteState } from '../../core/invite';
import { generateRecoveryCodes, normalizeRecoveryCode } from '../../core/recovery';
import type { AppBindings } from '../env';
import { recordAudit } from '../lib/audit';
import {
  challengeSetCookie,
  clearChallengeCookie,
  readChallenge,
  readChallengeCookie,
  signChallenge,
} from '../lib/challenge';
import { base64url, sha256Hex } from '../lib/crypto';
import { findPasskey, insertPasskey, listPasskeys, toWebAuthnCredential } from '../lib/passkeys';
import {
  createSession,
  RECOVERY_SESSION_MINUTES,
  readCookie,
  sessionCookie,
  sessionCookieName,
  unrestrictSession,
} from '../lib/session';

const RP_NAME = 'Take a Number';

interface InviteRow {
  id: string;
  business_id: string;
  business_name: string;
  role: 'owner' | 'manager' | 'agent';
  services: string;
  token_hash: string;
  expires_at: number;
  accepted_at: number | null;
}

function relyingParty(origin: string): { rpID: string; rpOrigin: string } {
  const url = new URL(origin);
  return { rpID: url.hostname, rpOrigin: url.origin };
}

function clientKey(header: string | undefined): string {
  return header ?? 'local';
}

async function withinLimit(limiter: RateLimit | undefined, key: string): Promise<boolean> {
  if (!limiter) return true;
  const { success } = await limiter.limit({ key });
  return success;
}

const TOO_MANY = 'Too many attempts. Try again in a minute.';

/** Reads a JSON array out of a text column without trusting its contents. */
function readStringArray(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string').slice(0, 20);
  } catch {
    return [];
  }
}

async function inviteByToken(db: D1Database, token: string): Promise<InviteRow | null> {
  const hash = await sha256Hex(token);
  return db
    .prepare(
      `SELECT i.id, i.business_id, b.name AS business_name, i.role, i.services, i.token_hash,
              i.expires_at, i.accepted_at
         FROM invite i
         JOIN business b ON b.id = i.business_id
        WHERE i.token_hash = ?`,
    )
    .bind(hash)
    .first<InviteRow>();
}

async function inviteById(db: D1Database, id: string): Promise<InviteRow | null> {
  return db
    .prepare(
      `SELECT i.id, i.business_id, b.name AS business_name, i.role, i.services, i.token_hash,
              i.expires_at, i.accepted_at
         FROM invite i
         JOIN business b ON b.id = i.business_id
        WHERE i.id = ?`,
    )
    .bind(id)
    .first<InviteRow>();
}

/**
 * The verifier reads more of these than the schema names, so the shape check
 * covers what is needed to route the request and the verifier then does the
 * cryptography: signature, challenge, origin, rp id and user verification.
 */
const credentialShape = z.object({
  id: z.string().min(1).max(200),
  rawId: z.string().min(1).max(200),
  type: z.literal('public-key'),
  response: z.record(z.string(), z.unknown()),
});

const registerBeginBody = z.object({
  token: z.string().min(16).max(200),
  name: z.string().trim().min(1).max(80),
});

const recoveryBody = z.object({ code: z.string().min(1).max(40) });

export const authRoutes = new Hono<AppBindings>();

/** Public preview of an invite, so the page can show the business and role. */
authRoutes.get('/invite/:token', async (c) => {
  const token = c.req.param('token');
  if (token.length < 16 || token.length > 200) {
    return c.json({ error: 'This invite link is not valid.' }, 404);
  }

  const invite = await inviteByToken(c.env.DB, token);
  if (!invite) return c.json({ error: 'This invite link is not valid.' }, 404);

  const state = inviteState(
    { acceptedAt: invite.accepted_at, expiresAt: invite.expires_at },
    Date.now(),
  );
  if (state !== 'open') return c.json({ error: inviteRefusal(state) }, 410);

  return c.json({
    businessName: invite.business_name,
    role: invite.role,
    services: readStringArray(invite.services),
  });
});

/**
 * Invite acceptance is a registration ceremony: the link alone is not enough,
 * the person has to make a passkey on a device. Someone already signed in to
 * another business is refused, because a session carries one business.
 */
authRoutes.post('/auth/register/begin', async (c) => {
  const parsed = registerBeginBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Enter your name to continue.' }, 400);

  const invite = await inviteByToken(c.env.DB, parsed.data.token);
  if (!invite) return c.json({ error: 'This invite link is not valid.' }, 404);

  const state = inviteState(
    { acceptedAt: invite.accepted_at, expiresAt: invite.expires_at },
    Date.now(),
  );
  if (state !== 'open') return c.json({ error: inviteRefusal(state) }, 410);

  const principal = c.get('principal');
  if (principal && principal.businessId !== invite.business_id) {
    return c.json({ error: 'You are signed in to another business. Sign out first.' }, 409);
  }

  const staffId = crypto.randomUUID();
  const { rpID } = relyingParty(c.env.APP_ORIGIN);

  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID,
    userName: staffId,
    userID: new TextEncoder().encode(staffId),
    userDisplayName: parsed.data.name,
    attestationType: 'none',
    excludeCredentials: [],
    // A discoverable credential is what makes sign-in work without an email.
    authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
  });

  const cookie = await signChallenge(c.env.SESSION_PEPPER, {
    challenge: options.challenge,
    purpose: 'register',
    inviteId: invite.id,
    staffId,
    name: parsed.data.name,
  });

  c.header('Set-Cookie', challengeSetCookie(c.env.APP_ORIGIN, cookie), { append: true });
  return c.json({ options });
});

authRoutes.post('/auth/register/finish', async (c) => {
  const parsed = credentialShape.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'That passkey could not be read.' }, 400);

  const pending = await readChallenge(
    c.env.SESSION_PEPPER,
    readChallengeCookie(c.req.raw, c.env.APP_ORIGIN),
  );
  if (pending?.purpose !== 'register' || !pending.inviteId || !pending.staffId || !pending.name) {
    return c.json({ error: 'That registration expired. Start again.' }, 400);
  }

  const invite = await inviteById(c.env.DB, pending.inviteId);
  if (!invite) return c.json({ error: 'This invite link is not valid.' }, 404);

  const state = inviteState(
    { acceptedAt: invite.accepted_at, expiresAt: invite.expires_at },
    Date.now(),
  );
  if (state !== 'open') return c.json({ error: inviteRefusal(state) }, 410);

  const { rpID, rpOrigin } = relyingParty(c.env.APP_ORIGIN);

  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verification = await verifyRegistrationResponse({
      response: parsed.data as unknown as RegistrationResponseJSON,
      expectedChallenge: pending.challenge,
      expectedOrigin: rpOrigin,
      expectedRPID: rpID,
      requireUserVerification: false,
    });
  } catch {
    return c.json({ error: 'That passkey could not be verified.' }, 400);
  }

  if (!verification.verified || !verification.registrationInfo) {
    return c.json({ error: 'That passkey could not be verified.' }, 400);
  }

  const info = verification.registrationInfo;
  const now = Date.now();

  // Claiming the invite first means two finishes racing cannot both win.
  const claimed = await c.env.DB.prepare(
    'UPDATE invite SET accepted_at = ?, accepted_by = ? WHERE id = ? AND accepted_at IS NULL',
  )
    .bind(now, pending.staffId, invite.id)
    .run();

  if (claimed.meta.changes !== 1) {
    return c.json({ error: inviteRefusal('accepted') }, 410);
  }

  await c.env.DB.prepare(
    `INSERT INTO staff (id, business_id, name, role, credential_version, created_at)
     VALUES (?, ?, ?, ?, 0, ?)`,
  )
    .bind(pending.staffId, invite.business_id, pending.name, invite.role, now)
    .run();

  await insertPasskey(c.env.DB, {
    businessId: invite.business_id,
    staffId: pending.staffId,
    credentialId: info.credential.id,
    publicKey: base64url(info.credential.publicKey),
    counter: info.credential.counter,
    transports: info.credential.transports ? JSON.stringify(info.credential.transports) : null,
    backedUp: info.credentialBackedUp,
  });

  for (const serviceId of readStringArray(invite.services)) {
    await c.env.DB.prepare(
      'INSERT OR IGNORE INTO staff_service (staff_id, service_id) VALUES (?, ?)',
    )
      .bind(pending.staffId, serviceId)
      .run();
  }

  // Issued exactly once, hashed on the way in, never readable again.
  const codes = generateRecoveryCodes();
  for (const code of codes) {
    await c.env.DB.prepare(
      'INSERT INTO recovery_code (id, business_id, staff_id, code_hash, created_at) VALUES (?, ?, ?, ?, ?)',
    )
      .bind(
        crypto.randomUUID(),
        invite.business_id,
        pending.staffId,
        await sha256Hex(`${c.env.SESSION_PEPPER}:${code}`),
        now,
      )
      .run();
  }

  const session = await createSession(
    c.env.DB,
    c.env.SESSION_PEPPER,
    pending.staffId,
    invite.business_id,
    0,
  );

  await recordAudit(c.env.DB, {
    businessId: invite.business_id,
    actorStaffId: pending.staffId,
    action: 'staff.joined',
    targetType: 'invite',
    targetId: invite.id,
    metadata: { role: invite.role },
  });

  c.header('Set-Cookie', sessionCookie(c.env.APP_ORIGIN, session.token, session.maxAge), {
    append: true,
  });
  c.header('Set-Cookie', clearChallengeCookie(c.env.APP_ORIGIN), { append: true });
  return c.json({ codes, role: invite.role });
});

authRoutes.post('/auth/sign-in/begin', async (c) => {
  if (!(await withinLimit(c.env.SIGN_IN_LIMIT, clientKey(c.req.header('CF-Connecting-IP'))))) {
    return c.json({ error: TOO_MANY }, 429);
  }

  const { rpID } = relyingParty(c.env.APP_ORIGIN);
  // No allowCredentials: the browser offers whichever passkey it holds for us.
  const options = await generateAuthenticationOptions({ rpID, userVerification: 'preferred' });
  const cookie = await signChallenge(c.env.SESSION_PEPPER, {
    challenge: options.challenge,
    purpose: 'sign-in',
  });

  c.header('Set-Cookie', challengeSetCookie(c.env.APP_ORIGIN, cookie), { append: true });
  return c.json({ options });
});

authRoutes.post('/auth/sign-in/finish', async (c) => {
  const parsed = credentialShape.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'That sign-in could not be read.' }, 400);

  const pending = await readChallenge(
    c.env.SESSION_PEPPER,
    readChallengeCookie(c.req.raw, c.env.APP_ORIGIN),
  );
  if (pending?.purpose !== 'sign-in') {
    return c.json({ error: 'That sign-in expired. Try again.' }, 400);
  }

  const row = await findPasskey(c.env.DB, parsed.data.id);
  if (!row) return c.json({ error: 'That did not work. Try again.' }, 400);

  const staff = await c.env.DB.prepare(
    'SELECT id, business_id, role, disabled_at, credential_version FROM staff WHERE id = ?',
  )
    .bind(row.staff_id)
    .first<{
      id: string;
      business_id: string;
      role: 'owner' | 'manager' | 'agent';
      disabled_at: number | null;
      credential_version: number;
    }>();

  if (!staff || staff.disabled_at !== null) {
    return c.json({ error: 'That account is not active.' }, 403);
  }

  const { rpID, rpOrigin } = relyingParty(c.env.APP_ORIGIN);

  let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
  try {
    verification = await verifyAuthenticationResponse({
      response: parsed.data as unknown as AuthenticationResponseJSON,
      expectedChallenge: pending.challenge,
      expectedOrigin: rpOrigin,
      expectedRPID: rpID,
      credential: toWebAuthnCredential(row),
      requireUserVerification: false,
    });
  } catch {
    return c.json({ error: 'That did not work. Try again.' }, 400);
  }

  if (!verification.verified) return c.json({ error: 'That did not work. Try again.' }, 400);

  await c.env.DB.prepare('UPDATE passkey SET counter = ?, last_used_at = ? WHERE credential_id = ?')
    .bind(verification.authenticationInfo.newCounter, Date.now(), row.credential_id)
    .run();

  const session = await createSession(
    c.env.DB,
    c.env.SESSION_PEPPER,
    staff.id,
    staff.business_id,
    staff.credential_version,
  );

  await recordAudit(c.env.DB, {
    businessId: staff.business_id,
    actorStaffId: staff.id,
    action: 'auth.signed_in',
    targetType: 'session',
    targetId: staff.id,
  });

  c.header('Set-Cookie', sessionCookie(c.env.APP_ORIGIN, session.token, session.maxAge), {
    append: true,
  });
  c.header('Set-Cookie', clearChallengeCookie(c.env.APP_ORIGIN), { append: true });
  return c.json({ role: staff.role });
});

/**
 * A recovery code buys fifteen minutes and the right to register a passkey.
 * The code is spent before the session exists, so a replay finds nothing.
 */
authRoutes.post('/auth/recovery', async (c) => {
  if (!(await withinLimit(c.env.SIGN_IN_LIMIT, clientKey(c.req.header('CF-Connecting-IP'))))) {
    return c.json({ error: TOO_MANY }, 429);
  }

  const parsed = recoveryBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'That recovery code is not valid.' }, 400);

  const code = normalizeRecoveryCode(parsed.data.code);
  if (!code) return c.json({ error: 'That recovery code is not valid.' }, 400);

  const hash = await sha256Hex(`${c.env.SESSION_PEPPER}:${code}`);
  const match = await c.env.DB.prepare(
    'SELECT id, business_id, staff_id FROM recovery_code WHERE code_hash = ? AND used_at IS NULL',
  )
    .bind(hash)
    .first<{ id: string; business_id: string; staff_id: string }>();

  if (!match) return c.json({ error: 'That recovery code is not valid.' }, 400);

  const claimed = await c.env.DB.prepare(
    'UPDATE recovery_code SET used_at = ? WHERE id = ? AND used_at IS NULL',
  )
    .bind(Date.now(), match.id)
    .run();

  if (claimed.meta.changes !== 1) {
    return c.json({ error: 'That recovery code is not valid.' }, 400);
  }

  const staff = await c.env.DB.prepare(
    'SELECT role, disabled_at, credential_version FROM staff WHERE id = ?',
  )
    .bind(match.staff_id)
    .first<{
      role: 'owner' | 'manager' | 'agent';
      disabled_at: number | null;
      credential_version: number;
    }>();

  if (!staff || staff.disabled_at !== null) {
    return c.json({ error: 'That account is not active.' }, 403);
  }

  const session = await createSession(
    c.env.DB,
    c.env.SESSION_PEPPER,
    match.staff_id,
    match.business_id,
    staff.credential_version,
    { minutes: RECOVERY_SESSION_MINUTES, restricted: true },
  );

  await recordAudit(c.env.DB, {
    businessId: match.business_id,
    actorStaffId: match.staff_id,
    action: 'auth.recovery_used',
    targetType: 'recovery_code',
    targetId: match.id,
  });

  c.header('Set-Cookie', sessionCookie(c.env.APP_ORIGIN, session.token, session.maxAge), {
    append: true,
  });
  return c.json({ restricted: true });
});

/**
 * Adding a passkey to an account that is already signed in, which is also the
 * only thing a recovery session may do.
 */
authRoutes.post('/auth/passkey/begin', async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const staff = await c.env.DB.prepare('SELECT name FROM staff WHERE id = ?')
    .bind(principal.staffId)
    .first<{ name: string }>();
  if (!staff) return c.json({ error: 'Sign in to continue.' }, 401);

  const existing = await listPasskeys(c.env.DB, principal.staffId);
  const { rpID } = relyingParty(c.env.APP_ORIGIN);

  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID,
    userName: principal.staffId,
    userID: new TextEncoder().encode(principal.staffId),
    userDisplayName: staff.name,
    attestationType: 'none',
    excludeCredentials: existing.map((row) => ({ id: row.credential_id })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
  });

  const cookie = await signChallenge(c.env.SESSION_PEPPER, {
    challenge: options.challenge,
    purpose: 'add',
    staffId: principal.staffId,
  });

  c.header('Set-Cookie', challengeSetCookie(c.env.APP_ORIGIN, cookie), { append: true });
  return c.json({ options });
});

authRoutes.post('/auth/passkey/finish', async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const parsed = credentialShape.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'That passkey could not be read.' }, 400);

  const pending = await readChallenge(
    c.env.SESSION_PEPPER,
    readChallengeCookie(c.req.raw, c.env.APP_ORIGIN),
  );
  if (pending?.purpose !== 'add' || pending.staffId !== principal.staffId) {
    return c.json({ error: 'That registration expired. Start again.' }, 400);
  }

  const { rpID, rpOrigin } = relyingParty(c.env.APP_ORIGIN);

  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verification = await verifyRegistrationResponse({
      response: parsed.data as unknown as RegistrationResponseJSON,
      expectedChallenge: pending.challenge,
      expectedOrigin: rpOrigin,
      expectedRPID: rpID,
      requireUserVerification: false,
    });
  } catch {
    return c.json({ error: 'That passkey could not be verified.' }, 400);
  }

  if (!verification.verified || !verification.registrationInfo) {
    return c.json({ error: 'That passkey could not be verified.' }, 400);
  }

  const info = verification.registrationInfo;

  await insertPasskey(c.env.DB, {
    businessId: principal.businessId,
    staffId: principal.staffId,
    credentialId: info.credential.id,
    publicKey: base64url(info.credential.publicKey),
    counter: info.credential.counter,
    transports: info.credential.transports ? JSON.stringify(info.credential.transports) : null,
    backedUp: info.credentialBackedUp,
  });

  let maxAge: number | null = null;
  if (principal.restricted) maxAge = await unrestrictSession(c.env.DB, principal.sessionId);

  await recordAudit(c.env.DB, {
    businessId: principal.businessId,
    actorStaffId: principal.staffId,
    action: 'passkey.added',
    targetType: 'staff',
    targetId: principal.staffId,
  });

  c.header('Set-Cookie', clearChallengeCookie(c.env.APP_ORIGIN), { append: true });

  // The recovery session was fifteen minutes; the passkey just lifted that, so
  // the cookie is reissued with a normal lifetime.
  if (maxAge !== null) {
    const token = readCookie(c.req.raw, sessionCookieName(c.env.APP_ORIGIN));
    if (token)
      c.header('Set-Cookie', sessionCookie(c.env.APP_ORIGIN, token, maxAge), { append: true });
  }

  return c.json({ ok: true, passkeys: (await listPasskeys(c.env.DB, principal.staffId)).length });
});
