import { z } from 'zod';
import { fromBase64url, hmacSign, hmacVerify } from './crypto';

/**
 * Signed tokens are `base64url(json).base64url(hmac)`. The signature is checked
 * before the payload is parsed, so a forged token never reaches a schema.
 */
export async function signToken(secret: string, payload: unknown): Promise<string> {
  const body = btoa(JSON.stringify(payload))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const signature = await hmacSign(secret, body);
  return `${body}.${signature}`;
}

export async function verifyToken<T extends z.ZodType>(
  secret: string,
  token: string,
  schema: T,
): Promise<z.infer<T> | null> {
  const [body, signature] = token.split('.');
  if (!body || !signature) return null;

  const valid = await hmacVerify(secret, body, signature);
  if (!valid) return null;

  let decoded: unknown;
  try {
    decoded = JSON.parse(new TextDecoder().decode(fromBase64url(body)));
  } catch {
    return null;
  }

  const parsed = schema.safeParse(decoded);
  return parsed.success ? parsed.data : null;
}

export const ticketTokenSchema = z.object({
  t: z.string(), // ticket id
  l: z.string(), // location id
  s: z.string(), // service id
  n: z.string(), // number as shown
  iat: z.number(),
  exp: z.number(),
});

export const inviteTokenSchema = z.object({
  i: z.string(), // invite id
  b: z.string(), // business id
  exp: z.number(),
});
