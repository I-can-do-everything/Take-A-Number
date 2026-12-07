import { Hono } from 'hono';
import { z } from 'zod';
import type { AppBindings, Env } from '../env';
import { recordAudit } from '../lib/audit';
import { randomToken, sha256Hex } from '../lib/crypto';
import { displayCookie, readDisplayToken } from '../lib/display-cookie';
import { requireRole } from '../middleware/auth';
import { isSameOrigin } from '../middleware/origin';
import { askObject, encodeJson } from '../queue/client';
import { loadLocationConfig } from '../queue/config';
import type { QueueSnapshot } from '../queue/protocol';
import { boardView } from '../queue/view';

/**
 * Six characters from an alphabet without I, O, 0 or 1: a code is read off a
 * staff screen and typed on a wall, so an ambiguous glyph is a support call.
 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
const CODE_LIFETIME = 2 * 60_000;

const idSchema = z.string().min(1).max(64);
const codeBody = z.object({ code: z.string().min(1).max(20) });
const createBody = z.object({ locationId: idSchema });

interface DisplayRow {
  id: string;
  business_id: string;
  location_id: string;
}

interface CodeRow {
  id: string;
  business_id: string;
  location_id: string;
  location_name: string;
  join_code: string;
}

function pairingCode(): string {
  // 32 characters in the alphabet and 32 values in a byte, so the modulo is exact.
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  return [...bytes].map((byte) => ALPHABET[byte % ALPHABET.length]).join('');
}

/** The code is compared by its hash, the same way every other token is stored. */
function normalise(code: string): string {
  return code
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/** A display is one row, found by the hash of its token and never by an id. */
async function resolveDisplay(env: Env, request: Request): Promise<DisplayRow | null> {
  const token = readDisplayToken(request);
  if (!token) return null;

  const row = await env.DB.prepare(
    'SELECT id, business_id, location_id FROM display WHERE token_hash = ? AND revoked_at IS NULL',
  )
    .bind(await sha256Hex(token))
    .first<DisplayRow>();

  return row ?? null;
}

export const displayRoutes = new Hono<AppBindings>();

/**
 * A pairing code is made by a manager at the location, lasts two minutes, and
 * replaces any earlier code so an old one cannot be used later.
 */
displayRoutes.post('/displays', requireRole('owner', 'manager'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const { success } = await c.env.WRITE_LIMIT.limit({ key: principal.staffId });
  if (!success) return c.json({ error: 'That was a lot of actions. Wait a minute.' }, 429);

  const parsed = createBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Pick a location.' }, 400);

  const location = await c.env.DB.prepare(
    'SELECT id FROM location WHERE id = ? AND business_id = ? AND archived_at IS NULL',
  )
    .bind(parsed.data.locationId, principal.businessId)
    .first<{ id: string }>();
  if (!location) return c.json({ error: 'No such location.' }, 404);

  const code = pairingCode();
  const now = Date.now();
  const expiresAt = now + CODE_LIFETIME;

  await c.env.DB.prepare(
    'DELETE FROM display_pairing_code WHERE location_id = ? AND (used_at IS NOT NULL OR expires_at <= ?)',
  )
    .bind(location.id, now)
    .run();

  const id = crypto.randomUUID();
  await c.env.DB.prepare(
    `INSERT INTO display_pairing_code (id, business_id, location_id, code_hash, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(id, principal.businessId, location.id, await sha256Hex(code), expiresAt)
    .run();

  await recordAudit(c.env.DB, {
    businessId: principal.businessId,
    actorStaffId: principal.staffId,
    action: 'display.pairing_code_created',
    targetType: 'location',
    targetId: location.id,
  });

  return c.json({ code, expiresAt }, 201);
});

/**
 * The exchange happens once. The update is guarded by `used_at IS NULL`, so two
 * devices racing the same code cannot both end up paired to the wall.
 */
displayRoutes.post('/display/pair', async (c) => {
  const parsed = codeBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Enter the code from the staff screen.' }, 400);

  const address = c.req.header('CF-Connecting-IP') ?? 'local';
  const { success } = await c.env.JOIN_LIMIT.limit({ key: `pair:${address}` });
  if (!success) return c.json({ error: 'That was a lot of tries. Wait a minute.' }, 429);

  const code = normalise(parsed.data.code);
  if (code.length !== CODE_LENGTH) {
    return c.json({ error: 'That code is not valid. Ask for a new one.' }, 404);
  }

  const now = Date.now();
  const row = await c.env.DB.prepare(
    `SELECT p.id, p.business_id, p.location_id, l.name AS location_name, l.join_code
       FROM display_pairing_code p
       JOIN location l ON l.id = p.location_id
      WHERE p.code_hash = ? AND p.used_at IS NULL AND p.expires_at > ?`,
  )
    .bind(await sha256Hex(code), now)
    .first<CodeRow>();

  if (!row) return c.json({ error: 'That code is not valid. Ask for a new one.' }, 404);

  const used = await c.env.DB.prepare(
    'UPDATE display_pairing_code SET used_at = ? WHERE id = ? AND used_at IS NULL',
  )
    .bind(now, row.id)
    .run();

  if (used.meta.changes !== 1) {
    return c.json({ error: 'That code has already been used. Ask for a new one.' }, 409);
  }

  const token = randomToken(32);
  await c.env.DB.prepare(
    `INSERT INTO display (id, business_id, location_id, name, token_hash, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      row.business_id,
      row.location_id,
      'Wall display',
      await sha256Hex(token),
      now,
    )
    .run();

  c.header('Set-Cookie', displayCookie(c.env.APP_ORIGIN, token));
  return c.json({ location: { name: row.location_name, joinCode: row.join_code } }, 201);
});

/** What the board polls: the whole display payload, plus the deployment version. */
displayRoutes.get('/display', async (c) => {
  const shown = await resolveDisplay(c.env, c.req.raw);
  if (!shown) return c.json({ error: 'This display is not paired.' }, 401);

  const location = await loadLocationConfig(c.env.DB, shown.location_id);
  if (!location) return c.json({ error: 'No such location.' }, 404);

  const snapshot = await askObject<QueueSnapshot>(c.env, shown.location_id, {
    type: 'snapshot',
    config: location.config,
  });

  const business = await c.env.DB.prepare('SELECT name FROM business WHERE id = ?')
    .bind(shown.business_id)
    .first<{ name: string }>();

  await c.env.DB.prepare('UPDATE display SET last_seen_at = ? WHERE id = ?')
    .bind(Date.now(), shown.id)
    .run();

  // A rebuild is a new version id, which is all the display needs to reload.
  c.header('X-Board-Version', c.env.CF_VERSION_METADATA?.id ?? 'local');
  c.header('Cache-Control', 'no-store');

  return c.json({
    business: { name: business?.name ?? '' },
    location: { name: location.name, joinCode: location.joinCode },
    board: boardView(snapshot),
  });
});

/** The board socket. It carries the display shape, never the staff one. */
displayRoutes.get('/display/socket', async (c) => {
  const shown = await resolveDisplay(c.env, c.req.raw);
  if (!shown) return c.json({ error: 'This display is not paired.' }, 401);

  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
    return c.json({ error: 'This route needs a websocket.' }, 426);
  }

  if (!isSameOrigin(c.req.raw, c.env.APP_ORIGIN)) {
    return c.json({ error: 'Request refused: wrong origin.' }, 403);
  }

  const location = await loadLocationConfig(c.env.DB, shown.location_id);
  if (!location) return c.json({ error: 'No such location.' }, 404);

  const stub = c.env.LOCATION.get(c.env.LOCATION.idFromName(shown.location_id));

  return stub.fetch('https://queue.internal/socket', {
    headers: {
      Upgrade: 'websocket',
      'X-Queue-Config': encodeJson(location.config),
      'X-Queue-Scope': encodeJson({ services: null, board: true }),
    },
  });
});
