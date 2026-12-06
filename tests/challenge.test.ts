import { describe, expect, it } from 'vitest';
import { readChallenge, signChallenge } from '../src/worker/lib/challenge';

const SECRET = 'a-secret-only-the-worker-knows';
const NOW = 1_800_000_000_000;

describe('challenge cookie', () => {
  it('carries the payload it was signed with', async () => {
    const token = await signChallenge(SECRET, { challenge: 'abc', purpose: 'sign-in' }, NOW);
    const read = await readChallenge(SECRET, token, NOW + 1000);

    expect(read).toBeDefined();
    expect(read?.challenge).toBe('abc');
    expect(read?.purpose).toBe('sign-in');
  });

  it('expires five minutes after it was issued', async () => {
    const token = await signChallenge(SECRET, { challenge: 'abc', purpose: 'sign-in' }, NOW);
    expect(await readChallenge(SECRET, token, NOW + 5 * 60_000 + 1)).toBeNull();
  });

  it('rejects a payload edited after signing', async () => {
    const token = await signChallenge(SECRET, { challenge: 'abc', purpose: 'sign-in' }, NOW);
    const [body, signature] = token.split('.');
    const forged = `${btoa(
      JSON.stringify({ challenge: 'xyz', purpose: 'sign-in', exp: NOW + 60_000 }),
    )
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')}.${signature ?? ''}`;

    expect(body).toBeDefined();
    expect(await readChallenge(SECRET, forged, NOW)).toBeNull();
  });

  it('rejects a token signed with another secret', async () => {
    const token = await signChallenge(
      'some-other-secret',
      { challenge: 'abc', purpose: 'add' },
      NOW,
    );
    expect(await readChallenge(SECRET, token, NOW)).toBeNull();
  });

  it('rejects a missing or shapeless cookie', async () => {
    expect(await readChallenge(SECRET, null, NOW)).toBeNull();
    expect(await readChallenge(SECRET, 'not.a.token', NOW)).toBeNull();
    expect(await readChallenge(SECRET, '', NOW)).toBeNull();
  });
});
