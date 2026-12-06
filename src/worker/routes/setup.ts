import {
  generateRegistrationOptions,
  type RegistrationResponseJSON,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { Hono } from 'hono';
import { z } from 'zod';
import { generateRecoveryCodes } from '../../core/recovery';
import { isTimeZone, servicePrefix, slugify, uniqueSlug } from '../../core/setup';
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
import { insertPasskey, webAuthnContext } from '../lib/passkeys';
import { createSession, sessionCookie } from '../lib/session';

const RP_NAME = 'Take a Number';

const setupBody = z.object({
  businessName: z.string().trim().min(2).max(80),
  timeZone: z.string().trim().min(1).max(60),
  locationName: z.string().trim().min(1).max(80),
  serviceName: z.string().trim().min(1).max(80),
  prefix: z.string().trim().max(2).default(''),
  name: z.string().trim().min(1).max(80),
});

const credentialShape = z.object({
  id: z.string().min(1).max(200),
  rawId: z.string().min(1).max(200),
  type: z.literal('public-key'),
  response: z.record(z.string(), z.unknown()),
});

async function businessCount(db: D1Database): Promise<number> {
  const row = await db.prepare('SELECT COUNT(*) AS count FROM business').first<{ count: number }>();
  return row?.count ?? 0;
}

export const setupRoutes = new Hono<AppBindings>();

/** Whether this deployment still has no owner. */
setupRoutes.get('/setup', async (c) => {
  return c.json({ open: (await businessCount(c.env.DB)) === 0 });
});

/**
 * Setup creates the first business, so it is refused the moment one exists.
 * Nothing is written here: the draft rides in the signed challenge cookie and
 * only becomes rows once the passkey has been verified.
 */
setupRoutes.post('/setup/begin', async (c) => {
  const parsed = setupBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: 'Check the fields and try again.' }, 400);
  }

  const body = parsed.data;
  if (!isTimeZone(body.timeZone)) {
    return c.json({ error: 'That time zone is not one we know.' }, 400);
  }

  if ((await businessCount(c.env.DB)) > 0) {
    return c.json({ error: 'This deployment already has a business.' }, 409);
  }

  const staffId = crypto.randomUUID();
  const { rpID } = webAuthnContext(c.env.APP_ORIGIN, c.req.url);

  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID,
    userName: staffId,
    userID: new TextEncoder().encode(staffId),
    userDisplayName: body.name,
    attestationType: 'none',
    excludeCredentials: [],
    authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
  });

  // The whole draft rides in the signed cookie: the finish call then creates
  // exactly what was shown, not whatever the browser sends back later.
  const cookie = await signChallenge(c.env.SESSION_PEPPER, {
    challenge: options.challenge,
    purpose: 'setup',
    staffId,
    name: body.name,
    draft: {
      businessName: body.businessName,
      timeZone: body.timeZone,
      locationName: body.locationName,
      serviceName: body.serviceName,
      prefix: servicePrefix(body.prefix, body.serviceName),
    },
  });

  c.header('Set-Cookie', challengeSetCookie(c.env.APP_ORIGIN, cookie), { append: true });
  return c.json({ options });
});

setupRoutes.post('/setup/finish', async (c) => {
  const parsed = credentialShape.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'That passkey could not be read.' }, 400);

  const pending = await readChallenge(
    c.env.SESSION_PEPPER,
    readChallengeCookie(c.req.raw, c.env.APP_ORIGIN),
  );
  if (pending?.purpose !== 'setup' || !pending.staffId || !pending.name) {
    return c.json({ error: 'That setup expired. Start again.' }, 400);
  }

  const draft = pending.draft;
  if (!draft) return c.json({ error: 'That setup expired. Start again.' }, 400);

  if ((await businessCount(c.env.DB)) > 0) {
    return c.json({ error: 'This deployment already has a business.' }, 409);
  }

  const { rpID, expectedOrigin } = webAuthnContext(c.env.APP_ORIGIN, c.req.url);

  let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
  try {
    verification = await verifyRegistrationResponse({
      response: parsed.data as unknown as RegistrationResponseJSON,
      expectedChallenge: pending.challenge,
      expectedOrigin,
      expectedRPID: rpID,
      requireUserVerification: false,
    });
  } catch (error) {
    console.error(
      'setup passkey verification failed',
      error instanceof Error ? error.name : 'unknown',
    );
    return c.json({ error: 'That passkey could not be verified.' }, 400);
  }

  if (!verification.verified || !verification.registrationInfo) {
    return c.json({ error: 'That passkey could not be verified.' }, 400);
  }

  const info = verification.registrationInfo;
  const now = Date.now();
  const businessId = crypto.randomUUID();
  const locationId = crypto.randomUUID();

  const { results: slugs } = await c.env.DB.prepare('SELECT slug FROM business').all<{
    slug: string;
  }>();
  const { results: codes } = await c.env.DB.prepare('SELECT join_code FROM location').all<{
    join_code: string;
  }>();

  const businessSlug = uniqueSlug(
    slugify(draft.businessName),
    slugs.map((row) => row.slug),
  );
  const joinCode = uniqueSlug(
    slugify(draft.locationName),
    codes.map((row) => row.join_code),
  );

  await c.env.DB.prepare(
    `INSERT INTO business (id, name, slug, time_zone, locale, created_at) VALUES (?, ?, ?, ?, 'en', ?)`,
  )
    .bind(businessId, draft.businessName, businessSlug, draft.timeZone, now)
    .run();

  await c.env.DB.prepare(
    `INSERT INTO location (id, business_id, name, time_zone, join_code, public_board, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
  )
    .bind(locationId, businessId, draft.locationName, draft.timeZone, joinCode, now)
    .run();

  await c.env.DB.prepare(
    `INSERT INTO service (id, business_id, location_id, name, slug, prefix, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      businessId,
      locationId,
      draft.serviceName,
      slugify(draft.serviceName),
      draft.prefix,
      now,
    )
    .run();

  await c.env.DB.prepare(
    `INSERT INTO staff (id, business_id, name, role, credential_version, created_at)
     VALUES (?, ?, ?, 'owner', 0, ?)`,
  )
    .bind(pending.staffId, businessId, pending.name, now)
    .run();

  await insertPasskey(c.env.DB, {
    businessId,
    staffId: pending.staffId,
    credentialId: info.credential.id,
    publicKey: base64url(info.credential.publicKey),
    counter: info.credential.counter,
    transports: info.credential.transports ? JSON.stringify(info.credential.transports) : null,
    backedUp: info.credentialBackedUp,
  });

  const recoveryCodes = generateRecoveryCodes();
  for (const code of recoveryCodes) {
    await c.env.DB.prepare(
      `INSERT INTO recovery_code (id, business_id, staff_id, code_hash, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(),
        businessId,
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
    businessId,
    0,
  );

  await recordAudit(c.env.DB, {
    businessId,
    actorStaffId: pending.staffId,
    action: 'business.created',
    targetType: 'business',
    targetId: businessId,
    metadata: { joinCode },
  });

  c.header('Set-Cookie', sessionCookie(c.env.APP_ORIGIN, session.token, session.maxAge), {
    append: true,
  });
  c.header('Set-Cookie', clearChallengeCookie(c.env.APP_ORIGIN), { append: true });

  return c.json({
    codes: recoveryCodes,
    joinCode,
    business: { id: businessId, name: draft.businessName, slug: businessSlug },
  });
});
