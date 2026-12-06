import type { Env } from '../env';
import { base64url } from '../lib/crypto';

/**
 * The object is reached only through this Worker. The URL is a placeholder the
 * object never reads: the body is the whole request.
 */
export async function askObject<T>(env: Env, locationId: string, payload: unknown): Promise<T> {
  const stub = env.LOCATION.get(env.LOCATION.idFromName(locationId));
  const response = await stub.fetch('https://queue.internal/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!response.ok) throw new Error(`queue object answered ${response.status}`);
  return (await response.json()) as T;
}

/**
 * An upgrade cannot carry a body, so the configuration and the scope ride in
 * headers as base64url JSON and the object validates both before accepting.
 */
export function encodeJson(value: unknown): string {
  return base64url(new TextEncoder().encode(JSON.stringify(value)));
}
