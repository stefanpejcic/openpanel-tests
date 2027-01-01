import { test, expect } from '@playwright/test';

// /domains/config: a user's main webserver config, saved back unchanged so the user's sites keep working

test('picking a domain opens its owner\'s main webserver config', async ({ page }) => {
  await page.goto('/domains/config');
  await expect(page.getByRole('heading', { name: 'Edit Main Webserver Configuration' })).toBeVisible();
  const select = page.locator('#domains');
  test.skip(await select.count() === 0, 'No domains on this server');

  const option = select.locator('option[data-username]').first();
  const username = (await option.getAttribute('data-username'))!;
  await select.selectOption((await option.getAttribute('value'))!);
  await expect(page).toHaveURL(new RegExp(`/domains/config/${username}$`));
  await expect(page.getByText(`Edit main configuration file for ${username}`)).toBeVisible();
  expect((await page.locator('#conf_content').inputValue()).trim()).not.toBe('');
});

test('an empty config is refused and the saved one is kept', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/domains/config');
  const option = page.locator('#domains option[data-username]').first();
  test.skip(await option.count() === 0, 'No domains on this server');
  const username = (await option.getAttribute('data-username'))!;

  await page.goto(`/domains/config/${username}`);
  const original = await page.locator('#conf_content').inputValue();

  await page.locator('#conf_content').fill('');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(`Main configuration file for ${username} can't be empty, nothing was saved.`)).toBeVisible();
  await page.goto(`/domains/config/${username}`);
  await expect(page.locator('#conf_content')).toHaveValue(original);

  // the same content saved again reloads the webserver with nothing changed, one that can't reload is restarted
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(new RegExp(`Main configuration file for ${username} saved successfully and \\w+ (reloaded|restarted)\\.`))).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('#conf_content')).toHaveValue(original);
});

test('the DNS zone list sorts by every column and keeps the search', async ({ page }) => {
  await page.goto('/domains/dns');
  const rows = page.locator('main tbody tr[data-row]');
  test.skip((await rows.count()) < 2, 'needs two domains');
  for (const [label, key] of [['Domain', 'domain'], ['Owner', 'owner'], ['Zone', 'zone'], ['Records', 'records'], ['Last changed', 'changed']]) {
    await page.locator('main thead').getByRole('link', { name: label }).click();
    await expect(page).toHaveURL(new RegExp(`sort=${key}&direction=asc`));
    await expect(page.locator('main thead').getByRole('link', { name: new RegExp(`^${label}\\s*, sorted ascending`) })).toBeVisible();
  }
  await page.goto('/domains/dns?sort=domain&direction=desc');
  const names = await rows.locator('a[href^="/domains/dns/"].punycode').allInnerTexts();
  expect(names).toEqual([...names].sort().reverse());
  await page.getByRole('searchbox', { name: 'Search domains' }).fill(names[0]);
  await expect(page).toHaveURL(/q=/);
  await page.locator('main thead').getByRole('link', { name: 'Records' }).click();
  await expect(page.getByRole('searchbox', { name: 'Search domains' })).toHaveValue(names[0]);
});

test('no row shows between the top bar and a table head that stays in view', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 500 });
  await page.goto('/domains/dns');
  await page.mouse.move(900, 300);
  await page.mouse.wheel(0, 450);
  await expect.poll(() => page.evaluate(() => {
    const cell = document.querySelector('main thead.op-head th');
    return cell ? document.getElementById('header')!.getBoundingClientRect().bottom - cell.getBoundingClientRect().top : -1;
  })).toBeGreaterThanOrEqual(2);
});
