import { test, expect, type Page } from '@playwright/test';
import { gotoPastIntro } from '../op-settings';

// account backups of several servers on the master, only when a slave is set in .env
// nothing is recovered here, that needs a server that is really gone
const SLAVE_URL = process.env.SLAVE_URL;
test.skip(!SLAVE_URL, 'SLAVE_URL not set');

const SECRETS = /"(password|key|folder|destination|AWS_SECRET_ACCESS_KEY)"\s*:/;

const json = async (page: Page, url: string) => {
  const r = await page.request.get(url);
  expect(r.status(), url).toBe(200);
  return r.json();
};

async function slave(page: Page): Promise<{ id: string; name: string }> {
  const state = await json(page, '/_cluster/state');
  const s = state.servers.find((x: any) => x.address === new URL(SLAVE_URL!).hostname);
  expect(s, 'the slave is in the cluster').toBeTruthy();
  return s;
}

// sends JSON the way the pages do
async function send(page: Page, url: string, body: unknown) {
  return page.evaluate(async ([u, b]) => {
    const csrf = (document.querySelector('meta[name="csrf-token"]') as HTMLMetaElement).content;
    const r = await fetch(u as string, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch', 'X-CSRFToken': csrf }, body: JSON.stringify(b) });
    return { status: r.status, text: await r.text() };
  }, [url, body] as const);
}

test('accounts of every server are in one list, or the server says why not', async ({ page }) => {
  const s = await slave(page);
  await page.goto('/backups/accounts');
  await expect(page.getByRole('columnheader', { name: 'Server' })).toBeVisible();
  const filter = page.getByLabel('Filter by server');
  await expect(filter.locator('option', { hasText: s.name })).toHaveCount(1);
  await filter.selectOption(s.id);
  await expect(page).toHaveURL(new RegExp(`server=${s.id}`));
  const notice = page.locator('.bk-notice', { hasText: s.name });
  if (await notice.count()) {
    await expect(notice).toContainText(/doesn't answer|older version|is paused|could not list/);
    return;
  }
  for (const row of await page.locator('#backup_accounts tbody tr').all()) await expect(row).toContainText(s.name);
});

test('failed backups come first', async ({ page }) => {
  await page.goto('/backups/accounts');
  const states = await page.locator('#backup_accounts tbody .bk-state').allInnerTexts();
  const firstGood = states.findIndex((t) => t.includes('Backed up'));
  const lastFailed = states.map((t) => t.includes('Failed')).lastIndexOf(true);
  if (firstGood >= 0 && lastFailed >= 0) expect(lastFailed).toBeLessThan(firstGood);
});

test('a paused server is named, its accounts are not shown as fine', async ({ page }) => {
  const s = await slave(page);
  const row = () => page.locator('tr', { hasText: s.name }).first();
  await gotoPastIntro(page, '/server/cluster');
  await row().getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(row()).toContainText('paused');
  try {
    await page.goto('/backups/accounts');
    await expect(page.locator('.bk-notice', { hasText: s.name })).toContainText('is paused');
    await expect(page.locator('#backup_accounts tbody tr', { hasText: s.name })).toHaveCount(0);
  } finally {
    await page.goto('/server/cluster');
    await row().getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(row()).not.toContainText('paused');
  }
});

test('a server that answers can not be recovered, whatever is sent', async ({ page }) => {
  const s = await slave(page);
  await page.goto('/backups/recover');
  const r = await send(page, '/backups/recover', { server: s.id, to: 'local', accounts: ['nobody'], confirm: s.name });
  expect(r.status, r.text).toBe(400);
  const wrong = await send(page, '/backups/recover', { server: s.id, to: 'local', accounts: ['nobody'], confirm: 'yes' });
  expect(wrong.status, wrong.text).toBe(400);
});

test('keys and destination logins are not in any answer', async ({ page }) => {
  const s = await slave(page);
  const res = await page.request.get('/backups/recover?output=json');
  expect(res.status()).toBe(200);
  expect(await res.text()).not.toMatch(SECRETS);
  const html = await (await page.request.get(`/backups/recover?server=${s.id}`)).text();
  expect(html).not.toMatch(SECRETS);
});

test('backup settings are a group of their own in the sync', async ({ page }) => {
  await gotoPastIntro(page, '/server/cluster');
  await expect(page.locator('#group_backups')).not.toBeChecked();
});
