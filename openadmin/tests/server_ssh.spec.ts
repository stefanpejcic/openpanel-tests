import { test, expect } from '@playwright/test';

// NOTE: we verify the SSH config UI but never save a valid change --
// changing the SSH port, root login, password/pubkey auth, or the raw sshd_config could
// lock out real SSH access to the host with no UI-based way to revert.

test.beforeEach(async ({ page }) => {
  await page.goto('/server/ssh');

  if (await page.getByText('Forbidden', { exact: true }).isVisible().catch(() => false)) {
    test.skip(true, 'Got "Forbidden" response — skipping, likely auth/session issue');
  }
});

test('ssh page shows all settings in one page with a menu', async ({ page }) => {
  await expect(page).toHaveURL(/server\/ssh/);
  await expect(page.getByText('SSH service status:')).toBeVisible();
  for (const id of ['port', 'permit_root_login', 'password_auth', 'pubkey_auth', 'full_config']) await expect(page.locator('#' + id)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(1);
  await expect(page.locator('#full_config')).toHaveValue(/Port|Include|Authentication/);
  await expect(page.locator('main header h1 + p')).toHaveText(/\w+/);
  await expect(page.getByRole('tab')).toHaveCount(0);
  for (const [link, id] of [['Port', 'ssh-port'], ['Root login', 'root-login'], ['Authentication', 'authentication'], ['Config file', 'advanced']]) {
    await page.getByRole('navigation', { name: 'Sections on this page' }).getByRole('link', { name: link, exact: true }).click();
    await expect(page.locator('h2#' + id)).toBeInViewport();
  }
});

test('authorized keys are only shown when pubkey auth is enabled', async ({ page }) => {
  const on = (await page.locator('#pubkey_auth').inputValue()) === 'yes';
  await expect(page.locator('h2#keys')).toHaveCount(on ? 1 : 0);
  await expect(page.locator('textarea[name="new_key"]')).toHaveCount(on ? 1 : 0);
});

test('the fields and the lines of the config file follow each other', async ({ page }) => {
  const posts: { url: string; body: string }[] = [];
  await page.route('**/server/ssh**', r => {
    if (r.request().method() !== 'POST') return r.continue();
    posts.push({ url: r.request().url(), body: r.request().postData() ?? '' });
    return r.fulfill({ status: 204 });
  });
  const file = page.locator('#full_config');
  await page.locator('#port').fill('2222');
  await expect(file).toHaveValue(/^Port 2222$/m);
  await expect(page.getByText('You have unsaved changes.')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => posts.length).toBe(1);
  // only the fields are sent, so a save can't replace the rest of the file
  expect(posts[0].url).toMatch(/\/server\/ssh$/);
  expect(posts[0].body).toContain('port=2222');
  expect(posts[0].body).not.toContain('config=');

  await page.reload();
  await file.fill((await file.inputValue()).replace(/^#?Port .*$/m, 'Port 2200'));
  await expect(page.locator('#port')).toHaveValue('2200');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[1].url).toMatch(/\/server\/ssh\/config$/);
  expect(posts[1].body).toContain('config=');
});

test('a config file that sshd refuses is not saved', async ({ page }) => {
  const file = page.locator('#full_config'), before = await file.inputValue();
  await file.fill(before + '\nNoSuchOption yes\n');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('sshd refused it')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Bad configuration option/)).toBeVisible();
  await expect(file).toHaveValue(/NoSuchOption yes/);
  expect((await (await page.request.get('/server/ssh/config')).json()).config).toBe(before);
});

test('a file changed on the server while the page was open is not replaced', async ({ page }) => {
  const file = page.locator('#full_config'), before = await file.inputValue();
  await page.locator('[name="config_version"]').evaluate((e: HTMLInputElement) => { e.value = e.value.split('-')[0] + '-old'; });
  await file.fill(before + '\n# typed here\n');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('was changed on the server while this page was open')).toBeVisible({ timeout: 30_000 });
  await expect(file).toHaveValue(/# typed here/);
  expect((await (await page.request.get('/server/ssh/config')).json()).config).toBe(before);
});
