import { test, expect } from '@playwright/test';
import { confirmDialog } from '../helpers';

// Covers modules/account/passkeys.py — /account/passkeys (list/register/delete) and the
// /login/passkey/* WebAuthn endpoints. Uses Chromium's CDP virtual authenticator so the
// browser can satisfy navigator.credentials calls without real hardware.

const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$/;

function isIpBased(BASE_URL: string | undefined): boolean {
  if (!BASE_URL) return true;
  const host = new URL(BASE_URL).hostname;
  return IP_RE.test(host) || host === 'localhost';
}

async function addVirtualAuthenticator(page: any) {
  const client = await page.context().newCDPSession(page);
  await client.send('WebAuthn.enable');
  const { authenticatorId } = await client.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return { client, authenticatorId };
}

test('passkeys settings page loads', async ({ page }) => {
  await page.goto('/account/passkeys');
  await expect(page).toHaveURL(/account\/passkeys/);
  await expect(page.getByRole('heading', { name: /Passkeys/i })).toBeVisible();
  await expect(page.locator('#add-passkey-btn')).toBeVisible();
  console.log('passkeys settings page accessible');
});

test('register a new passkey', async ({ page, baseURL }) => {
  test.skip(isIpBased(baseURL), 'passkeys require a domain-based URL, not an IP');
  test.setTimeout(60_000);
  await addVirtualAuthenticator(page);
  await page.goto('/account/passkeys');

  const passkeyName = `Test Passkey ${Date.now()}`;
  page.once('dialog', dialog => dialog.accept(passkeyName));

  await page.locator('#add-passkey-btn').click();
  await page.waitForURL(/account\/passkeys/, { timeout: 30000 });

  const row = page.locator('tr', { hasText: passkeyName });
  await expect(row).toBeVisible();
  console.log('passkey registered:', passkeyName);
});

test('remove a passkey', async ({ page, baseURL }) => {
  test.skip(isIpBased(baseURL), 'passkeys require a domain-based URL');

  test.setTimeout(60_000);

  await addVirtualAuthenticator(page);
  await page.goto('/account/passkeys');

  const passkeyName = `Removable Passkey ${Date.now()}`;
  page.once('dialog', dialog => dialog.accept(passkeyName));
  await page.locator('#add-passkey-btn').click();
  await page.waitForURL(/account\/passkeys/, { timeout: 30000 });

  const row = page.locator('tr', { hasText: passkeyName });
  await expect(row).toBeVisible();
  // registering ends in location.reload(), and confirm.js is a defer script: a click before it runs
  // submits the form with no confirm dialog (#1485), so wait until the reloaded page has loaded
  await page.waitForLoadState('load');

  // data-confirm opens the panel's own confirm dialog (static/js/confirm.js), not a browser one
  await row.getByRole('button', { name: 'Remove' }).click();
  await confirmDialog(page);

  await expect(page.locator('tr', { hasText: passkeyName })).toHaveCount(0);
  console.log('passkey removed:', passkeyName);
});

test('remove two passkeys with the bulk action', async ({ page, baseURL }) => {
  test.skip(isIpBased(baseURL), 'passkeys require a domain-based URL');
  test.setTimeout(90_000);
  const names = [`Bulk A ${Date.now()}`, `Bulk B ${Date.now()}`];
  for (const name of names) {
    // one key can't be registered twice, so each gets its own authenticator
    const { client, authenticatorId } = await addVirtualAuthenticator(page);
    await page.goto('/account/passkeys');
    page.once('dialog', dialog => dialog.accept(name));
    await page.locator('#add-passkey-btn').click();
    await expect(page.locator('tr', { hasText: name })).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState('load');
    await client.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
  }
  for (const name of names) await page.locator('tr', { hasText: name }).locator('input.bulk-select-box').check();
  const bar = page.locator('#bulk-actions-bar');
  await bar.locator('[data-bulk-action="remove"]').click();
  await Promise.all([page.waitForEvent('load'), bar.getByRole('button', { name: 'Confirm' }).click()]);
  await expect(page.getByText(/completed successfully for all 2 selected/)).toBeVisible();
  for (const name of names) await expect(page.locator('#passkeys-list tr', { hasText: name })).toHaveCount(0);
});

// the login page has its own scripts, so a passkey that registers fine can still fail to log in
test('log in with a passkey', async ({ page, browser, baseURL }) => {
  test.skip(isIpBased(baseURL), 'passkeys require a domain-based URL');
  test.setTimeout(90_000);

  const { client, authenticatorId } = await addVirtualAuthenticator(page);
  await page.goto('/account/passkeys');
  const passkeyName = `Login Passkey ${Date.now()}`;
  page.once('dialog', dialog => dialog.accept(passkeyName));
  await page.locator('#add-passkey-btn').click();
  const row = page.locator('tr', { hasText: passkeyName });
  await expect(row).toBeVisible({ timeout: 30_000 });
  const { credentials } = await client.send('WebAuthn.getCredentials', { authenticatorId });
  expect(credentials.length).toBeGreaterThan(0);

  // a browser that isn't logged in, with the same key
  const context = await browser.newContext({ baseURL, ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
  try {
    const login = await context.newPage();
    const errors: string[] = [];
    login.on('pageerror', e => errors.push(e.message));
    login.on('dialog', d => { errors.push(d.message()); d.dismiss(); });
    const key = await addVirtualAuthenticator(login);
    // the key answers only after the click
    await key.client.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: key.authenticatorId, enabled: false });
    for (const credential of credentials) {
      await key.client.send('WebAuthn.addCredential', { authenticatorId: key.authenticatorId, credential });
    }
    await login.goto('/login');
    await login.locator('#passkey-login-btn').click();
    await key.client.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId: key.authenticatorId, enabled: true });
    await expect(login, errors.join('; ')).toHaveURL(/dashboard/, { timeout: 30_000 });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
    await page.waitForLoadState('load');
    await row.getByRole('button', { name: 'Remove' }).click();
    await confirmDialog(page);
    await expect(row).toHaveCount(0);
  }
});

// no key in this browser: the message is on the page and says something, it's not a script error in a browser dialog
test('a failed passkey login shows a message on the page', async ({ browser, baseURL }) => {
  test.skip(isIpBased(baseURL), 'passkeys require a domain-based URL');
  const context = await browser.newContext({ baseURL, ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    const dialogs: string[] = [];
    page.on('dialog', d => { dialogs.push(d.message()); d.dismiss(); });
    await page.route('**/login/passkey/begin', route => route.fulfill({ status: 500, body: '' }));
    await page.goto('/login');
    await page.locator('#passkey-login-btn').click();
    await expect(page.locator('#passkey-error')).toContainText(/passkey/i);
    expect(dialogs).toEqual([]);
  } finally {
    await context.close();
  }
});
