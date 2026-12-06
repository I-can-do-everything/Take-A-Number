import { z } from 'zod';
import { readCookie } from './session';
import { signToken, verifyToken } from './tokens';

/**
 * A WebAuthn ceremony is two requests: the server issues a challenge, the
 * authenticator signs it, the server checks it came back untouched. The
 * challenge is kept in a signed cookie rather than a database row, which makes
 * it single-use by construction: the cookie is cleared when the ceremony ends,
 * and it expires on its own after five minutes.
 *
 * The context a ceremony needs — which invite, which staff, which name — rides
 * in the same signed payload, so none of it is taken from the request body.
 */
const TTL_MS = 5 * 60_000;

/** What setup would create, carried unsigned until the passkey is verified. */
export const draftSchema = z.object({
  businessName: z.string().min(1).max(80),
  timeZone: z.string().min(1).max(60),
  locationName: z.string().min(1).max(80),
  serviceName: z.string().min(1).max(80),
  prefix: z.string().length(1),
});

const challengeSchema = z.object({
  challenge: z.string().min(1).max(256),
  purpose: z.enum(['register', 'sign-in', 'add', 'setup']),
  exp: z.number().int(),
  inviteId: z.string().max(64).optional(),
  staffId: z.string().max(64).optional(),
  name: z.string().min(1).max(80).optional(),
  draft: draftSchema.optional(),
});

export type Challenge = z.infer<typeof challengeSchema>;

export function challengeCookieName(appOrigin: string): string {
  return appOrigin.startsWith('https://') ? '__Host-tan_challenge' : 'tan_challenge';
}

export async function signChallenge(
  secret: string,
  data: Omit<Challenge, 'exp'>,
  now = Date.now(),
): Promise<string> {
  return signToken(secret, { ...data, exp: now + TTL_MS });
}

export async function readChallenge(
  secret: string,
  raw: string | null,
  now = Date.now(),
): Promise<Challenge | null> {
  if (!raw) return null;
  const parsed = await verifyToken(secret, raw, challengeSchema);
  if (!parsed) return null;
  if (parsed.exp < now) return null;
  return parsed;
}

export function readChallengeCookie(request: Request, appOrigin: string): string | null {
  return readCookie(request, challengeCookieName(appOrigin));
}

export function setCookie(name: string, value: string, appOrigin: string, seconds: number): string {
  const secure = appOrigin.startsWith('https://') ? '; Secure' : '';
  return `${name}=${value}; HttpOnly${secure}; SameSite=Lax; Path=/api; Max-Age=${seconds}`;
}

export function challengeSetCookie(appOrigin: string, token: string): string {
  return setCookie(challengeCookieName(appOrigin), token, appOrigin, TTL_MS / 1000);
}

export function clearChallengeCookie(appOrigin: string): string {
  return setCookie(challengeCookieName(appOrigin), '', appOrigin, 0);
}
