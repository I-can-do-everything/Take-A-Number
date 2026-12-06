import { type BrowserContext, expect, type Page, test } from '@playwright/test';

/**
 * These tests run the real ceremonies: the browser creates and asserts with a
 * CDP virtual authenticator, the Worker verifies real signature bytes against
 * the real origin and rp id. Nothing here stubs the passkey out.
 */

async function withVirtualAuthenticator(page: Page): Promise<void> {
  const session = await page.context().newCDPSession(page);
  await session.send('WebAuthn.enable');
  const { authenticatorId } = await session.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  expect(authenticatorId).toBeTruthy();
}

async function me(page: Page): Promise<{ status: number; role?: string; restricted?: boolean }> {
  return page.evaluate(async () => {
    const response = await fetch('/api/me');
    if (!response.ok) return { status: response.status };
    const body = (await response.json()) as { role: string; restricted: boolean };
    return { status: response.status, role: body.role, restricted: body.restricted };
  });
}

test('one person can set up the business, sign in, invite someone and recover', async ({
  page,
  browser,
}) => {
  await withVirtualAuthenticator(page);

  let recoveryCodes: string[] = [];
  let inviteLink = '';
  let joinCode = '';

  await test.step('the first person sets up the business', async () => {
    await page.goto('/setup');
    await page.getByLabel('Business name').fill('Barrow Street Barber');
    await page.getByLabel('Time zone').fill('Asia/Karachi');
    await page.getByLabel('First location').fill('Barrow Street');
    await page.getByLabel('First service').fill('Haircut');
    await page.getByLabel('Your name').fill('Murtaza Qureshi');
    await page.getByRole('button', { name: 'Create the line' }).click();

    await expect(page.getByRole('heading', { name: 'Save these nine codes' })).toBeVisible();
    recoveryCodes = await page.locator('.codes code').allTextContents();
    expect(recoveryCodes).toHaveLength(9);
    expect(recoveryCodes[0]).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);

    joinCode = (await page.locator('.sign-in strong').first().textContent()) ?? '';
    expect(joinCode).toBe('barrow-street');
    expect(await me(page)).toEqual({ status: 200, role: 'owner', restricted: false });
  });

  await test.step('a customer takes a number on their phone', async () => {
    const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const customer = await phone.newPage();

    await customer.goto(`/${joinCode}`);
    await expect(customer.getByRole('heading', { name: 'Join the line' })).toBeVisible();
    await expect(customer.getByText('Not enough data yet')).toBeVisible();

    await customer.getByLabel('First name (optional)').fill('Ada');
    await customer.getByRole('button', { name: 'Join the line' }).click();

    await expect(customer.locator('.ticket-number')).toContainText('A-001');
    await expect(customer.getByText('You are next')).toBeVisible();

    await customer.getByRole('button', { name: 'Tell the desk I am running late' }).click();
    await expect(customer.getByText('You told the desk you are running late.')).toBeVisible();
    await customer.getByRole('button', { name: 'Undo' }).click();
    await expect(customer.getByText('You told the desk you are running late.')).toBeHidden();

    // A reload reads the ticket back from its HttpOnly cookie.
    await customer.reload();
    await expect(customer.locator('.ticket-number')).toContainText('A-001');

    await customer.getByRole('button', { name: 'Leave the line' }).click();
    await expect(customer.getByText('You left the line.')).toBeVisible();

    await phone.close();
  });

  await test.step('the owner opens the console', async () => {
    await page.goto('/console');
    await expect(page.getByRole('heading', { name: 'Console' })).toBeVisible();
    await expect(page.getByText('No counter is set up for this location.')).toBeVisible();
  });

  await test.step('a second setup attempt is refused', async () => {
    const response = await page.request.get('/api/setup');
    expect(await response.json()).toEqual({ open: false });
  });

  await test.step('the owner signs out from the header and back in with the passkey', async () => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign out' }).click();

    await expect.poll(async () => (await me(page)).status).toBe(401);
    await expect(
      page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Staff sign-in' }),
    ).toBeVisible();

    await page.goto('/sign-in');
    await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
    await expect.poll(async () => (await me(page)).status).toBe(200);
    expect((await me(page)).role).toBe('owner');
  });

  await test.step('the owner invites an agent', async () => {
    const response = await page.request.post('/api/staff/invite', {
      headers: { Origin: 'http://localhost:5174' },
      data: { role: 'agent', services: [] },
    });
    expect(response.status()).toBe(201);
    const body = (await response.json()) as { link: string };
    inviteLink = body.link;
    expect(inviteLink).toMatch(/^\/invite\//);
  });

  await test.step('the agent joins on their own device', async () => {
    const context: BrowserContext = await browser.newContext();
    const agent = await context.newPage();
    await withVirtualAuthenticator(agent);

    await agent.goto(inviteLink);
    await expect(agent.getByRole('heading', { name: 'Join Barrow Street Barber' })).toBeVisible();
    await agent.getByLabel('Your name').fill('Sam Reed');
    await agent.getByRole('button', { name: 'Create a passkey and join' }).click();

    await expect(agent.getByRole('heading', { name: 'Save these nine codes' })).toBeVisible();
    const agentCodes = await agent.locator('.codes code').allTextContents();
    expect(agentCodes).toHaveLength(9);

    expect(await me(agent)).toEqual({ status: 200, role: 'agent', restricted: false });

    // An agent is not allowed to read the staff list, which is the tenancy
    // check the role matrix covers at the database level.
    const staff = await agent.request.get('/api/staff');
    expect(staff.status()).toBe(403);

    await context.close();
  });

  await test.step('a spent invite is refused', async () => {
    const fresh = await browser.newContext();
    const stranger = await fresh.newPage();
    await stranger.goto(inviteLink);
    await expect(stranger.getByRole('heading', { name: 'That link will not work' })).toBeVisible();
    await fresh.close();
  });

  await test.step('a recovery code signs in once and asks for a new passkey', async () => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect.poll(async () => (await me(page)).status).toBe(401);

    // A lost passkey means a lost device, so this runs in a fresh browser: its
    // authenticator holds no credential for this site yet.
    const replacement = await browser.newContext();
    const phone = await replacement.newPage();
    await withVirtualAuthenticator(phone);

    await phone.goto('/sign-in');
    await phone.getByRole('button', { name: 'Use a recovery code' }).click();
    await phone.getByLabel('Recovery code').fill(recoveryCodes[0] ?? '');
    await phone.getByRole('button', { name: 'Sign in with a code' }).click();

    await expect(phone.getByRole('heading', { name: 'Add a passkey' })).toBeVisible();
    expect(await me(phone)).toEqual({ status: 200, role: 'owner', restricted: true });

    await phone.getByRole('button', { name: 'Register a passkey' }).click();
    await expect.poll(async () => (await me(phone)).restricted).toBe(false);
    expect((await me(phone)).status).toBe(200);

    await replacement.close();
  });

  await test.step('that recovery code is now spent', async () => {
    await page.request.post('/api/auth/sign-out', {
      headers: { Origin: 'http://localhost:5174' },
    });
    const response = await page.request.post('/api/auth/recovery', {
      headers: { Origin: 'http://localhost:5174' },
      data: { code: recoveryCodes[0] },
    });
    expect(response.status()).toBe(400);
  });
});
