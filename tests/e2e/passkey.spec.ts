import AxeBuilder from '@axe-core/playwright';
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

/**
 * Axe reads the colours actually rendered, so the pointer is parked away from
 * any button and motion is reduced first: a hover caught halfway through a fade
 * is not a state the page rests in, and testing it would only make this flaky.
 */
async function scan(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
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
  // The journey visits every admin page and runs axe on each, so it needs more
  // than the default thirty seconds.
  test.setTimeout(180_000);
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
    await scan(customer);

    await customer.getByLabel('First name (optional)').fill('Ada');
    await customer.getByRole('button', { name: 'Join the line' }).click();

    await expect(customer.locator('.ticket-number')).toContainText('A-001');
    await expect(customer.getByText('You are next')).toBeVisible();
    await scan(customer);

    await customer.getByRole('button', { name: 'Tell the desk I am running late' }).click();
    await expect(customer.getByText('You told the desk you are running late.')).toBeVisible();
    await customer.getByRole('button', { name: 'Undo' }).click();
    await expect(customer.getByText('You told the desk you are running late.')).toBeHidden();

    // A reload reads the ticket back from its HttpOnly cookie.
    await customer.reload();
    await expect(customer.locator('.ticket-number')).toContainText('A-001');

    await customer.getByRole('button', { name: 'Leave the line' }).click();
    await expect(customer.getByText('You left the line.')).toBeVisible();

    // The pseudo locale is the right-to-left proof: it lengthens every string
    // and turns the page around, without a translation to check.
    await customer.goto('/ticket?lang=x-pseudo');
    await expect.poll(() => customer.evaluate(() => document.documentElement.dir)).toBe('rtl');
    await scan(customer);

    await phone.close();
  });

  await test.step('a kiosk in the doorway takes a number and keeps nothing', async () => {
    const tabletContext = await browser.newContext({ viewport: { width: 1024, height: 768 } });
    const tablet = await tabletContext.newPage();

    await tablet.goto(`/kiosk/${joinCode}`);
    await expect(tablet.getByRole('heading', { name: 'Take a number' })).toBeVisible();
    // A kiosk cannot be trusted with a name, and it is not a site to browse.
    await expect(tablet.getByLabel('First name (optional)')).toHaveCount(0);
    await expect(tablet.getByRole('navigation', { name: 'Main' })).toHaveCount(0);

    await tablet.getByRole('button', { name: 'Take a number' }).click();
    await expect(tablet.getByText('You are in line. Watch the screen.')).toBeVisible();
    await expect(tablet.locator('.ticket-number')).toContainText('A-002');

    // A kiosk never holds a ticket, so this tablet cannot show one later.
    await tablet.goto('/ticket');
    await expect(tablet.getByRole('heading', { name: 'Join a line first.' })).toBeVisible();

    await tabletContext.close();
  });

  await test.step('the owner opens the console', async () => {
    await page.goto('/console');
    await expect(page.getByRole('heading', { name: 'Console' })).toBeVisible();
    await expect(page.getByText('No counter is set up for this location.')).toBeVisible();
  });

  await test.step('the owner pauses and resumes the line', async () => {
    await page.getByRole('button', { name: 'Pause the line' }).click();
    await expect(page.getByText('Haircut is paused.')).toBeVisible();

    // The band is the only way back, so a paused console always shows it.
    await page.getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(page.getByText('Haircut is paused.')).toBeHidden();
    await scan(page);
  });

  await test.step('the owner adds a walk-in through the console dialog', async () => {
    await page.getByRole('button', { name: 'Add a walk-in' }).click();

    const dialog = page.getByRole('dialog', { name: 'Add a walk-in' });
    await expect(dialog).toBeVisible();
    await scan(page);

    await dialog.getByLabel('First name').fill('Rae');
    await dialog.getByRole('button', { name: 'Add to the line' }).click();

    // The kiosk holds A-002, so this is the next number, and the desk is the
    // only screen that can hand it over.
    await expect(dialog.getByText('Added as A-003. Give them this number.')).toBeVisible();
    await expect(dialog.getByText('A-003', { exact: true })).toBeVisible();
    await scan(page);

    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();

    // There is no counter here, so the console shows no waiting list; the
    // ticket is read back from the server instead.
    const places = (await (await page.request.get('/api/locations')).json()) as {
      locations: { id: string }[];
    };
    const queue = (await (
      await page.request.get(`/api/q/${places.locations[0]?.id ?? ''}`)
    ).json()) as { waiting: { number: string; firstName: string | null }[] };
    expect(queue.waiting.find((row) => row.number === 'A-003')?.firstName).toBe('Rae');
  });

  await test.step('the owner sets up the first counter in admin', async () => {
    await page.goto('/admin/locations');
    await expect(page.getByRole('heading', { name: 'Locations' })).toBeVisible();
    await expect(page.getByText('barrow-street')).toBeVisible();
    await scan(page);

    await page.goto('/admin/services');
    await expect(page.getByRole('heading', { name: 'Services' })).toBeVisible();
    await expect(page.getByLabel('Prefix').first()).toHaveValue('A');
    await scan(page);

    await page.goto('/admin/counters');
    await expect(page.getByRole('heading', { name: 'Counters' })).toBeVisible();
    await expect(page.getByText('No counter is set up yet.')).toBeVisible();
    await scan(page);

    await page.getByLabel('Name').fill('Chair 1');
    await page.getByLabel('Haircut').check();
    await page.getByRole('button', { name: 'Add the counter' }).click();
    await expect(page.getByText('Added Chair 1.')).toBeVisible();

    // It starts closed, and the console sees it on its next read.
    await page.goto('/console');
    await expect(page.getByRole('button', { name: 'Open Chair 1' })).toBeVisible();
    await scan(page);
  });

  await test.step('the owner reads the overview', async () => {
    await page.goto('/admin/overview');
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Barrow Street' })).toBeVisible();
    await expect(page.getByText('Served today')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open the console' })).toBeVisible();
    await scan(page);
  });

  await test.step('the owner opens the analytics screen', async () => {
    await page.goto('/admin/analytics');
    await expect(page.getByRole('heading', { name: 'Analytics' })).toBeVisible();
    await expect(page.getByLabel('Window')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Export CSV' })).toBeVisible();
    await scan(page);
  });

  await test.step('the owner sets the opening hours for the whole week', async () => {
    await page.goto('/admin/hours');
    await expect(page.getByRole('heading', { name: 'Hours' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Opening hours' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'The week' })).toBeVisible();

    // Every day is open all day, so this save cannot close the door for the
    // steps that follow, whatever hour the test runs at.
    const weekdays = [
      ['Monday', 1],
      ['Tuesday', 2],
      ['Wednesday', 3],
      ['Thursday', 4],
      ['Friday', 5],
      ['Saturday', 6],
      ['Sunday', 0],
    ] as const;
    for (const [name, weekday] of weekdays) {
      await page.getByLabel(name, { exact: true }).check();
      await page.locator(`#opens-${weekday}`).fill('00:00');
      await page.locator(`#closes-${weekday}`).fill('23:59');
    }

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
    await scan(page);
  });

  await test.step('the owner reads the staff page', async () => {
    await page.goto('/admin/staff');
    await expect(page.getByRole('heading', { name: 'Staff' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Murtaza Qureshi' })).toBeVisible();
    await expect(page.getByText('The last owner cannot step down.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Invite someone' })).toBeVisible();
    await scan(page);
  });

  await test.step('the owner asks for a display pairing code', async () => {
    await page.goto('/admin/displays');
    await expect(page.getByRole('heading', { name: 'Displays' })).toBeVisible();
    await expect(page.getByText('No screen is paired to this location.')).toBeVisible();

    await page.getByRole('button', { name: 'Get a code' }).click();
    const code = (await page.locator('.admin__code strong').textContent()) ?? '';
    expect(code).toMatch(/^[A-Z2-9]{6}$/);
    await scan(page);
  });

  await test.step('the owner makes and revokes an API key', async () => {
    await page.goto('/admin/api-keys');
    await expect(page.getByRole('heading', { name: 'API keys' })).toBeVisible();
    await expect(page.getByText('No key has been made yet.')).toBeVisible();

    await page.getByLabel('Name').fill('Booking system');
    await page.getByRole('button', { name: 'Make the key' }).click();
    await expect(page.getByText(/Copy this now/)).toBeVisible();

    // The key is shown once and the table keeps only the recognisable prefix.
    const prefix = (await page.locator('table code').first().textContent()) ?? '';
    expect(prefix).toMatch(/^tan_[A-Za-z0-9]+$/);
    await scan(page);

    await page.getByRole('button', { name: 'Revoke' }).click();
    await expect(
      page.getByText('Revoked. Anything using that key stops working now.'),
    ).toBeVisible();
  });

  await test.step('the owner adds and stops a webhook endpoint', async () => {
    await page.goto('/admin/webhooks');
    await expect(page.getByRole('heading', { name: 'Webhooks' })).toBeVisible();
    await expect(page.getByText('No endpoint is set up yet.')).toBeVisible();

    await page.getByLabel('Address').fill('https://example.com/tan');
    await page.getByRole('checkbox', { name: 'ticket.served' }).check();
    await page.getByRole('button', { name: 'Add the endpoint' }).click();

    await expect(page.getByText(/Copy this signing secret now/)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'https://example.com/tan' })).toBeVisible();
    await scan(page);

    await page.getByRole('button', { name: 'Stop sending' }).click();
    await expect(page.getByText('That endpoint stopped.')).toBeVisible();
  });

  await test.step('the owner filters the audit log', async () => {
    await page.goto('/admin/audit');
    await expect(page.getByRole('heading', { name: 'Audit log' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Action' })).toBeVisible();

    await page.getByLabel('Action').fill('api_key');
    await page.getByRole('button', { name: 'Show these' }).click();
    await expect(page.getByRole('cell', { name: 'api_key.created' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'api_key.revoked' })).toBeVisible();
    await scan(page);
  });

  await test.step('the poster for the door prints the join code', async () => {
    const posterContext = await browser.newContext({ viewport: { width: 900, height: 1200 } });
    const poster = await posterContext.newPage();
    await poster.goto(`/poster/${joinCode}`);

    await expect(poster.getByRole('heading', { name: 'Barrow Street' })).toBeVisible();
    await expect(poster.locator('.poster__code')).toHaveText(joinCode);
    await scan(poster);

    // On paper the page is the sheet: the site's navigation and the button go.
    await poster.emulateMedia({ media: 'print' });
    await expect(poster.getByRole('navigation', { name: 'Main' })).toBeHidden();
    await expect(poster.getByRole('button', { name: 'Print' })).toBeHidden();

    await posterContext.close();
  });

  await test.step('a wall display is paired and reads the board alone', async () => {
    // The admin steps above left this tab on another page.
    await page.goto('/console');
    await page.getByRole('button', { name: 'Pair a display' }).click();
    const code = (await page.locator('.console__pair strong').textContent()) ?? '';
    expect(code).toMatch(/^[A-Z2-9]{6}$/);

    const wallContext = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const wall = await wallContext.newPage();

    // An unpaired screen asks for a code and carries no staff chrome.
    await wall.goto('/display');
    await expect(wall.getByRole('heading', { name: 'Pair this display' })).toBeVisible();
    await expect(wall.getByRole('navigation', { name: 'Main' })).toHaveCount(0);

    await wall.getByLabel('Code').fill(code);
    await wall.getByRole('button', { name: 'Pair' }).click();

    await expect(wall.getByRole('heading', { name: 'Now serving' })).toBeVisible();
    await expect(wall.getByText('Ask the desk')).toBeVisible();
    await scan(wall);

    await wallContext.close();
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
