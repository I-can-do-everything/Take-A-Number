import { SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { migrate } from './helpers';

beforeAll(async () => {
  await migrate();
});

const url = 'https://take-a-number.test/api/auth/sign-out';

describe('origin checks', () => {
  it('refuses a state-changing request from another origin', async () => {
    const response = await SELF.fetch(url, {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
    });
    expect(response.status).toBe(403);
  });

  it('refuses a state-changing request with no origin at all', async () => {
    const response = await SELF.fetch(url, { method: 'POST' });
    expect(response.status).toBe(403);
  });

  it('allows the configured origin', async () => {
    const response = await SELF.fetch(url, {
      method: 'POST',
      headers: { Origin: 'https://take-a-number.test' },
    });
    expect(response.status).toBe(200);
  });

  it('leaves reads alone', async () => {
    const response = await SELF.fetch('https://take-a-number.test/api/health', {
      headers: { Origin: 'https://evil.example' },
    });
    expect(response.status).toBe(200);
  });
});
