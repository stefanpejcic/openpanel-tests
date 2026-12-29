import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

// the login page itself: Keep me signed in, the remembered name, the theme button, Switch to OpenPanel and passkeys
// every test logs in on its own, the session the other specs share stays as it is

const USERNAME = process.env.PANEL_USERNAME!;
const PASSWORD = process.env.PANEL_PASSWORD!;
const EMPTY = { cookies: [], origins: [] };

const newContext = (browser: Browser) => browser.newContext({ baseURL: process.env.BASE_URL, ignoreHTTPSErrors: true, storageState: EMPTY });
const sessionCookie = async (context: BrowserContext) => (await context.cookies()).find(c => c.name === 'OPENADMIN');

async function submit(page: Page) {
  await page.getByRole('textbox', { name: 'Password' }).fill(PASSWORD);
  await page.locator('button[type="submit"]', { hasText: 'Sign in' }).first().click();
  await expect(page).toHaveURL(/dashboard|onboarding/);
}

test('the login lasts as long as Keep me signed in says and the name is remembered', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await newContext(browser);
  try {
    const page = await context.newPage();
    await page.goto('/login');
    await expect(page.getByLabel('Keep me signed in')).not.toBeChecked();
    await page.getByRole('textbox', { name: 'Username' }).fill(USERNAME);
    await submit(page);
    // -1 is a cookie that ends with the browser
    expect((await sessionCookie(context))!.expires).toBe(-1);
    await page.goto('/notifications');
    expect((await sessionCookie(context))!.expires, 'other pages must not make it longer').toBe(-1);

    // the next login has the name already and asks only for the password
    await page.goto('/logout');
    await expect(page).toHaveURL(/\/login/);
    const name = page.getByRole('textbox', { name: 'Username' });
    await expect(name).toHaveValue(USERNAME);
    await expect(name).not.toBeEditable();
    await expect(page.getByRole('textbox', { name: 'Password' })).toBeFocused();
    await page.getByLabel('Keep me signed in').check();
    await submit(page);
    const days = ((await sessionCookie(context))!.expires - Date.now() / 1000) / 86400;
    expect(days).toBeGreaterThan(29);

    // the tick stays, Not you? forgets both
    await page.goto('/logout');
    await expect(page.getByLabel('Keep me signed in')).toBeChecked();
    await page.getByRole('link', { name: 'Not you?' }).click();
    await expect(name).toHaveValue('');
    await expect(name).toBeEditable();
    await expect(page.getByLabel('Keep me signed in')).not.toBeChecked();
    await page.goto('/login');
    await expect(name).toHaveValue('');
  } finally {
    await context.close();
  }
});

test('the theme button changes the page and is remembered', async ({ browser }) => {
  const context = await newContext(browser);
  try {
    const page = await context.newPage();
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/login');
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    await page.locator('#theme-btn').click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/dark/);
  } finally {
    await context.close();
  }
});

test('Switch to OpenPanel opens its login and Back brings the form back', async ({ browser }) => {
  const context = await newContext(browser);
  try {
    const page = await context.newPage();
    await page.goto('/login');
    const admin = new URL(page.url());
    await page.locator('#switch-panel').click();
    await page.waitForURL(url => url.port !== admin.port);
    await expect(page.locator('#password')).toBeVisible();
    await expect(page).not.toHaveURL(/#from-admin/);
    // every part of the form ends up fully visible
    await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.login-box h1, .login-box form > *, #theme-btn')].every(e => getComputedStyle(e).opacity === '1'))).toBe(true);

    await page.goBack();
    await expect(page.locator('#switch-panel')).toBeVisible();
    expect(await page.locator('h1').evaluate(e => getComputedStyle(e).opacity)).toBe('1');
  } finally {
    await context.close();
  }
});

async function virtualKey(page: Page, answers: boolean) {
  const client = await page.context().newCDPSession(page);
  await client.send('WebAuthn.enable');
  const { authenticatorId } = await client.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: answers },
  });
  return { client, authenticatorId };
}

test('log in with a passkey', async ({ page, browser, baseURL }) => {
  test.skip(/^[\d.]+$|^localhost$/.test(new URL(baseURL!).hostname), 'passkeys require a domain-based URL');
  test.setTimeout(90_000);
  const { client, authenticatorId } = await virtualKey(page, true);
  await page.goto('/security/passkeys');
  const keyName = `Login Passkey ${Date.now()}`;
  await page.locator('#passkey-name').fill(keyName);
  await page.locator('#add-passkey-btn').click();
  const remove = page.locator('form[action="/security/passkeys/delete"]');
  // the name is in a rename field
  const saved = page.locator(`input[value="${keyName}"]`);
  await expect(saved).toHaveCount(1, { timeout: 30_000 });
  const { credentials } = await client.send('WebAuthn.getCredentials', { authenticatorId });

  const context = await newContext(browser);
  try {
    const login = await context.newPage();
    // the key answers only after the click
    const key = await virtualKey(login, false);
    for (const credential of credentials) await key.client.send('WebAuthn.addCredential', { authenticatorId: key.authenticatorId, credential });
    await login.goto('/login');
    await login.locator('#passkey-login-btn').click();
    await key.client.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: key.authenticatorId, enabled: true });
    await expect(login).toHaveURL(/dashboard|onboarding/, { timeout: 30_000 });
    expect((await sessionCookie(context))!.expires).toBe(-1);
  } finally {
    await context.close();
    const row = page.locator('tr, li, div').filter({ has: saved }).filter({ has: remove }).last();
    const fields = await row.locator('form[action="/security/passkeys/delete"]').first().evaluate((f: HTMLFormElement) => Object.fromEntries(new FormData(f) as any));
    await page.request.post('/security/passkeys/delete', { form: fields as Record<string, string>, headers: { Referer: page.url() } });
    await page.goto('/security/passkeys');
    await expect(saved).toHaveCount(0);
  }
});

// a visitor without a passkey must not be bothered with a prompt
test('the login page asks for a passkey only after the button', async ({ browser }) => {
  const context = await newContext(browser);
  const page = await context.newPage();
  const asked: string[] = [];
  page.on('request', r => { if (r.url().includes('/login/passkey/')) asked.push(r.url()); });
  await page.addInitScript(() => {
    (window as any).prompts = 0;
    if (navigator.credentials) navigator.credentials.get = () => { (window as any).prompts++; return Promise.reject(new Error('no passkey')); };
  });
  await page.goto('/login');
  await page.locator('#username').click();
  await page.locator('#password').click();
  await page.waitForTimeout(1000);
  expect(asked).toEqual([]);
  expect(await page.evaluate(() => (window as any).prompts)).toBe(0);
  await page.locator('#passkey-login-btn').click();
  await expect.poll(() => page.evaluate(() => (window as any).prompts)).toBe(1);
  await context.close();
});
