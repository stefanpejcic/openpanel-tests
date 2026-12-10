import { test, expect, type Page } from '@playwright/test';

// Settings > OpenPanel > Databases: the database client users get, phpMyAdmin or Gavran,
// switched with its own button, sentinel's watch follows it, the original goes back at the end

const NAMES: Record<string, string> = { phpmyadmin: 'phpMyAdmin', gavran: 'Gavran' };

async function current(page: Page) {
  await page.goto('/settings/open-panel#databases');
  return page.locator('select#db_client').inputValue();
}

async function monitored(page: Page): Promise<string[]> {
  return (await (await page.request.get('/services/monitored')).json()).monitored_services ?? [];
}

async function switchTo(page: Page, client: string) {
  await page.goto('/settings/open-panel#databases');
  await page.locator('select#db_client').selectOption(client);
  await page.locator('button[formaction="/settings/open-panel/db-client"]').click();
  await expect(page.getByText(`Users now open their databases with ${NAMES[client]}.`).first()).toBeVisible({ timeout: 300_000 });
}

test('the option has both clients and a tooltip', async ({ page }) => {
  await page.goto('/settings/open-panel#databases');
  await expect(page.locator('select#db_client option')).toHaveText(['phpMyAdmin', 'Gavran']);
  await expect(page.locator('#tip-op-db-client')).toHaveText(/phpMyAdmin or Gavran/);
});

test('an unknown client is refused', async ({ page }) => {
  await page.goto('/settings/open-panel');
  const csrf = await page.locator('input[name="csrf_token"]').first().inputValue();
  await page.request.post('/settings/open-panel/db-client', { form: { csrf_token: csrf, db_client: 'adminer' }, headers: { Referer: page.url() } });
  await page.goto('/settings/open-panel');
  await expect(page.getByText('Invalid database client selected.').first()).toBeVisible();
});

test('switching the client moves sentinel\'s watch and switching back restores it', async ({ page }) => {
  test.setTimeout(720_000);
  const from = await current(page);
  const to = from === 'gavran' ? 'phpmyadmin' : 'gavran';
  const watched = (await monitored(page)).includes(from);
  try {
    await switchTo(page, to);
    expect(await current(page)).toBe(to);
    if (watched) {
      const now = await monitored(page);
      expect(now).toContain(to);
      expect(now).not.toContain(from);
    }
  } finally {
    if (await current(page) !== from) await switchTo(page, from);
  }
  expect(await current(page)).toBe(from);
  if (watched) expect(await monitored(page)).toContain(from);
});
