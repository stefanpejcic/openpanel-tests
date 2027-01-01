import { test, expect } from '@playwright/test';
import { loginAsUser } from '../op-settings';

// NOTE: the live shell is driven over a raw WebSocket with a custom init/resize
// protocol -- not something plain Playwright page actions can usefully drive. We only
// verify the page loads, is access-gated, and shows the expected xterm.js scaffold;
// we don't attempt to type commands into the terminal.
//
// Opening the terminal now needs a fresh password (it runs as root): the page shows a
// #term-auth overlay, and the websocket only connects after POST /terminal/authorize
// returns a token. The tests below cover that gate.

test('terminal page loads for an admin user with expected UI elements', async ({ page }) => {
  const response = await page.goto('/terminal');

  // route may 403 (disabled flag-file or non-admin) -- only assert scaffold when it succeeds
  test.skip(response?.status() === 403, 'Terminal disabled via /root/disable_openadmin_terminal_ui flag-file or current user lacks access');

  await expect(page).toHaveURL(/terminal/);
  await expect(page.locator('#shell')).toBeVisible();
  // the status shows once there is a connection
  await expect(page.locator('#term-status')).toBeHidden();
  await expect(page.locator('#terminal')).toBeVisible();

  console.log('terminal page loaded with shell selector and status scaffold');
});

test('reconnect button is present', async ({ page }) => {
  const response = await page.goto('/terminal');
  test.skip(response?.status() === 403, 'Terminal disabled or current user lacks access');

  await page.waitForLoadState('networkidle');
  await expect(page.locator('#reconnect-btn')).toBeAttached();
  console.log('reconnect button present');
});

test('shell selector offers bash/sh options', async ({ page }) => {
  const response = await page.goto('/terminal');
  test.skip(response?.status() === 403, 'Terminal disabled or current user lacks access');

  const options = page.locator('#shell option');
  const count = await options.count();
  expect(count).toBeGreaterThan(0);

  console.log(`shell selector offers ${count} options`);
});


test('web terminal asks for the password before connecting', async ({ page }) => {
  const response = await page.goto('/terminal');
  test.skip(response?.status() === 403, 'Terminal disabled or current user lacks access');

  // the password overlay is shown and the session is not connected yet
  await expect(page.locator('#term-auth')).toBeVisible();
  await expect(page.locator('#term-auth-pw')).toBeVisible();
  // ready to type, the search in the menu doesn't take the focus
  await page.waitForLoadState('networkidle');
  await expect(page.locator('#term-auth-pw')).toBeFocused();
  await expect(page.locator('#status-text')).not.toHaveText('Connected');
  console.log('terminal gated behind the password prompt');
});

test('wrong password is rejected and keeps the terminal closed', async ({ page }) => {
  const response = await page.goto('/terminal');
  test.skip(response?.status() === 403, 'Terminal disabled or current user lacks access');

  await page.locator('#term-auth-pw').fill('definitely-not-the-password');
  await page.getByRole('button', { name: 'Open terminal' }).click();

  await expect(page.locator('#term-auth-err')).toBeVisible();
  await expect(page.locator('#term-auth')).toBeVisible();
  await expect(page.locator('#status-text')).not.toHaveText('Connected');
  console.log('wrong terminal password rejected');
});

test('correct password opens the terminal', async ({ page }) => {
  const password = process.env.PANEL_PASSWORD;
  test.skip(!password, 'PANEL_PASSWORD not set');

  const response = await page.goto('/terminal');
  test.skip(response?.status() === 403, 'Terminal disabled or current user lacks access');

  await page.locator('#term-auth-pw').fill(password!);
  await page.getByRole('button', { name: 'Open terminal' }).click();

  // the overlay goes away and the websocket connects
  await expect(page.locator('#term-auth')).toBeHidden();
  await expect(page.locator('#status-text')).toHaveText('Connected', { timeout: 15000 });
  await expect(page.locator('#term-status')).toBeVisible();
  // starts under the header and its own bar, with the same space on both sides, and ends inside the window
  const box = (await page.locator('#terminal').boundingBox())!, head = (await page.locator('.op-page-header').boundingBox())!, view = page.viewportSize()!;
  expect(box.y).toBeGreaterThanOrEqual(head.y + head.height);
  expect(box.y - head.y - head.height).toBeLessThan(90);
  expect(Math.abs((box.x - head.x) - (head.x + head.width - box.x - box.width))).toBeLessThanOrEqual(2);
  expect(box.y + box.height).toBeLessThanOrEqual(view.height);
  console.log('terminal opened after the correct password');
});

// the card with load, CPU, RAM and disk opened behind the password form
test('the resource card in the header opens over the terminal', async ({ page }) => {
  const response = await page.goto('/terminal');
  test.skip(response?.status() === 403, 'Terminal disabled or current user lacks access');
  await expect(page.locator('#term-auth')).toBeVisible();
  // a mouse that only rests there when the page opens doesn't open the card
  await page.mouse.move(600, 400);
  await page.locator('[data-usage-link="cpu"]').hover();
  const card = page.locator('[data-usage-shell]');
  await expect(card).toBeVisible();
  // a click goes only to what is on top
  await card.getByRole('link', { name: 'History' }).click();
  await expect(page).toHaveURL(/resource-usage\/history/);
});

// last in this file: both web terminals are off for a while
test('a turned off terminal opens a page with the reason in both panels', async ({ page, browser }, testInfo) => {
  test.setTimeout(180_000);
  const response = await page.goto('/terminal');
  test.skip(response?.status() === 403, 'Terminal disabled or current user lacks access');

  const user = await loginAsUser(browser, testInfo, 'testinguser');
  const reason = `E2E <b>check</b> ${Date.now() % 100000}`;
  // the server deletes the files by itself, so the terminals come back also when this test dies
  const files = '/root/disable_openadmin_terminal_ui /etc/openpanel/disable_openpanel_terminal_ui';
  const cmd = `setsid sh -c 'echo "${reason}" | tee ${files}; sleep 45; rm -f ${files}' >/dev/null 2>&1 &`;
  // ?cmd= is typed by the page once the shell is up, from outside OpenAdmin it waits for Enter
  await page.goto(`/terminal?cmd=${encodeURIComponent(cmd)}`);
  await page.locator('#term-auth-pw').fill(process.env.PANEL_PASSWORD!);
  await page.locator('#term-auth-pw').press('Enter');
  await expect(page.locator('#terminal .xterm-rows')).toContainText('setsid', { timeout: 30_000 });
  await page.getByRole('textbox', { name: 'Terminal input' }).press('Enter');

  try {
    await expect.poll(async () => (await page.request.get('/terminal')).status(), { timeout: 15_000 }).toBe(403);
    const pages = [[page, '/terminal'], [page, '/terminal/testinguser/apache'], [user, '/containers/terminal'], [user, '/containers/terminal/apache']] as const;
    for (const [p, path] of pages) {
      expect((await p.goto(path))!.status(), path).toBe(403);
      await expect(p.getByRole('heading', { name: 'The terminal is turned off on this server' }), path).toBeVisible();
      // the reason is shown as text, with the menu around it
      await expect(p.getByText(reason), path).toBeVisible();
      await expect(p.locator('a[href^="/domains"]').first(), path).toBeAttached();
    }
    await user.setViewportSize({ width: 390, height: 800 });
    await user.goto('/containers/terminal');
    expect(await user.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  } finally {
    await expect.poll(async () => (await page.request.get('/terminal')).status(), { timeout: 70_000, intervals: [2000] }).toBe(200);
  }
  expect((await user.goto('/containers/terminal'))!.status()).toBe(200);
  await user.context().close();
});
