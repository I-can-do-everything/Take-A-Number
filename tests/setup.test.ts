import { SELF } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { isTimeZone, servicePrefix, slugify, uniqueSlug } from '../src/core/setup';
import { migrate, postJson, seedBusiness, wipe } from './helpers';

beforeEach(async () => {
  await migrate();
  await wipe();
});

const validSetup = {
  businessName: 'Barrow Street Barber',
  timeZone: 'Asia/Karachi',
  locationName: 'Barrow Street',
  serviceName: 'Haircut',
  prefix: 'A',
  name: 'Murtaza Qureshi',
};

describe('setup rules', () => {
  it('turns a name into a join code a person can type', () => {
    expect(slugify('Barrow Street')).toBe('barrow-street');
    expect(slugify('  Ça Va  Barbers  ')).toBe('ca-va-barbers');
    expect(slugify('***')).toBe('line');
    expect(slugify('A'.repeat(60))).toHaveLength(40);
  });

  it('never hands out a slug that is taken', () => {
    expect(uniqueSlug('barrow-street', [])).toBe('barrow-street');
    expect(uniqueSlug('barrow-street', ['barrow-street'])).toBe('barrow-street-2');
    expect(uniqueSlug('barrow-street', ['barrow-street', 'barrow-street-2'])).toBe(
      'barrow-street-3',
    );
  });

  it('keeps a prefix to one letter and falls back to the service name', () => {
    expect(servicePrefix('b', 'Haircut')).toBe('B');
    expect(servicePrefix('', 'Haircut')).toBe('H');
    expect(servicePrefix('12', 'Wash')).toBe('W');
    expect(servicePrefix('', '   ')).toBe('A');
    expect(servicePrefix('AB', 'Haircut')).toBe('A');
  });

  it('knows which time zones exist', () => {
    expect(isTimeZone('Asia/Karachi')).toBe(true);
    expect(isTimeZone('Europe/London')).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
  });
});

describe('setup endpoints', () => {
  it('reports the installation as open before anything exists', async () => {
    const response = await SELF.fetch('https://take-a-number.test/api/setup');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ open: true });
  });

  it('issues registration options and a signed cookie for a valid draft', async () => {
    const response = await postJson('/api/setup/begin', validSetup);
    expect(response.status).toBe(200);

    const body = (await response.json()) as {
      options: { challenge: string; authenticatorSelection: { residentKey: string } };
    };
    expect(typeof body.options.challenge).toBe('string');
    expect(body.options.authenticatorSelection.residentKey).toBe('required');

    const cookie = response.headers.get('Set-Cookie') ?? '';
    expect(cookie).toContain('tan_challenge=');
    expect(cookie).toContain('HttpOnly');
  });

  it('refuses a time zone that does not exist', async () => {
    const response = await postJson('/api/setup/begin', {
      ...validSetup,
      timeZone: 'Mars/Olympus',
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'That time zone is not one we know.' });
  });

  it('refuses setup once a business exists', async () => {
    await seedBusiness('Alpha', 'owner');

    const status = await SELF.fetch('https://take-a-number.test/api/setup');
    expect(await status.json()).toEqual({ open: false });

    const response = await postJson('/api/setup/begin', validSetup);
    expect(response.status).toBe(409);
  });

  it('refuses to finish without a ceremony in progress', async () => {
    const response = await postJson('/api/setup/finish', {
      id: 'x',
      rawId: 'x',
      type: 'public-key',
      response: {},
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'That setup expired. Start again.' });
  });
});
