import { test, expect, type Page } from '@playwright/test';

// Settings > Modules: user panel plugins from plugins.yml are installed, show up as modules and in feature sets,
// and are uninstalled again, bad or unknown names are refused without touching anything

test.describe.configure({ mode: 'serial' });

async function post(page: Page, path: string, plugin: string) {
  await page.goto('/settings/modules');
  const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
  const r = await page.request.post(path, { form: { csrf_token: csrf, plugin }, headers: { Referer: page.url() }, maxRedirects: 0 });
  expect(r.status()).toBeLessThan(400);
  // the redirect isn't followed, it would show the flash before the page does
  await page.goto('/settings/modules?type=plugin');
}

type Feature = { name: string; type?: string; title?: string };

async function moduleFeatures(page: Page): Promise<Feature[]> {
  return (await (await page.request.get('/settings/modules?output=json')).json()).features ?? [];
}

test('the plugin store opens from Add plugin and from ?type=plugin', async ({ page }) => {
  await page.goto('/settings/modules');
  const store = page.locator('#plugin-store');
  await expect(store).toBeHidden();
  await page.getByRole('button', { name: /^Add plugin/ }).click();
  await expect(store).toBeVisible();
  await expect(store.getByRole('heading', { name: 'Available plugins' })).toBeVisible();
  await expect(store.getByRole('link', { name: 'Build your own plugin' })).toHaveAttribute('href', /bootstrap-openpanel-plugin/);

  await page.goto('/settings/modules?type=plugin');
  await expect(store).toBeVisible();
  await expect(page.locator('input[type="radio"][value="plugin"]')).toBeChecked();
  // only plugin rows are shown under that filter
  for (const row of await page.locator('li[data-row]:visible').all()) await expect(row).toHaveAttribute('data-type', 'plugin');
});

test('the installed plugins are listed without opening Add plugin', async ({ page }) => {
  // install, update and uninstall come back to this address
  await page.goto('/settings/modules?edition=plugin');
  await expect(page.locator('input[type="radio"][value="plugin"]')).toBeChecked();
  await expect(page.locator('#plugin-store')).toBeHidden();
});

test('unknown or unsafe plugin names are refused', async ({ page }) => {
  await post(page, '/settings/modules/plugins/install', 'pw-not-a-plugin');
  await expect(page.getByText('Error: plugin not found in the plugin list.').first()).toBeVisible();
  for (const bad of ['pw-not-a-plugin', '../themes', '..', 'a/b']) {
    await post(page, '/settings/modules/plugins/uninstall', bad);
    await expect(page.getByText('Error: plugin not found.').first(), bad).toBeVisible();
    await post(page, '/settings/modules/plugins/update', bad);
    await expect(page.getByText('Error: plugin not found.').first(), bad).toBeVisible();
  }
});

test('a plugin is installed, offered in feature sets and uninstalled', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto('/settings/modules?type=plugin');
  const install = page.locator('#plugin-store button[formaction="/settings/modules/plugins/install"]').first();
  test.skip(await install.count() === 0, 'every listed plugin is already installed or the list is empty');
  const folder = (await install.getAttribute('value'))!;

  let installed = false;
  try {
    await post(page, '/settings/modules/plugins/install', folder);
    await expect(page.getByText(/^Plugin .+ installed, turn it on and save to use it\.$/).first()).toBeVisible({ timeout: 120_000 });
    installed = true;

    // it's a module now, with its own Uninstall button and no longer in the store
    const row = page.locator(`li[data-row][data-type="plugin"]`, { has: page.locator(`button[formaction="/settings/modules/plugins/uninstall"][value="${folder}"]`) });
    await expect(row).toHaveCount(1);
    await expect(page.locator(`#plugin-store button[formaction="/settings/modules/plugins/install"][value="${folder}"]`)).toHaveCount(0);
    expect((await moduleFeatures(page)).some(f => f.name === folder && f.type === 'plugin')).toBeTruthy();

    // the default feature set lists it with a switch like any other feature
    const set = await (await page.request.get('/features/default?output=json')).json();
    expect(set.features.some((f: Feature) => f.name === folder && f.type === 'plugin')).toBeTruthy();

    // installing it twice is refused
    await post(page, '/settings/modules/plugins/install', folder);
    await expect(page.getByText(/is already installed\.$/).first()).toBeVisible();
  } finally {
    if (installed) {
      await post(page, '/settings/modules/plugins/uninstall', folder);
      await expect(page.getByText(/^Plugin .+ uninstalled\.$/).first()).toBeVisible({ timeout: 60_000 });
    }
  }
  expect((await moduleFeatures(page)).some(f => f.name === folder)).toBeFalsy();
  const set = await (await page.request.get('/features/default?output=json')).json();
  expect(set.features.some((f: Feature) => f.name === folder)).toBeFalsy();
});
