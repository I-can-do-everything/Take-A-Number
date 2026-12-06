import { SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { migrate } from './helpers';

beforeAll(async () => {
  await migrate();
});

describe('security headers', () => {
  it('sets every required header on an API response', async () => {
    const response = await SELF.fetch('https://take-a-number.test/api/health');
    expect(response.status).toBe(200);

    const csp = response.headers.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");

    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(response.headers.get('Permissions-Policy')).toContain('camera=()');
    expect(response.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(response.headers.get('Strict-Transport-Security')).toContain('max-age=31536000');
  });

  it('marks API responses as uncacheable', async () => {
    const response = await SELF.fetch('https://take-a-number.test/api/health');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('sets the headers on a 404 as well', async () => {
    const response = await SELF.fetch('https://take-a-number.test/api/does-not-exist');
    expect(response.status).toBe(404);
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Content-Security-Policy')).toContain("default-src 'self'");
  });
});
