import { test, expect, type Page } from '@playwright/test';

// Security > Security center: waits for the first check, then the sections, statuses, filters, opened rows, the dashboard summary and Check again

const PAGE = '/security/center';
const LABELS = ['OK', 'Review', 'At risk', 'Disabled', 'Not installed', 'Optional', 'Unknown'];

const rows = (page: Page) => page.locator('main li[id^="sc-"]');
const pill = (row: ReturnType<Page['locator']>) => row.locator('.sc-pill');

// the first visit starts the check in the background and the page reloads itself until it's done
async function loaded(page: Page) {
  await page.goto(PAGE);
  await expect(page.getByRole('heading', { name: 'Checking security features' })).toHaveCount(0, { timeout: 180_000 });
  await expect(rows(page).first()).toBeAttached();
}

test('rows are grouped into sections with a known status each', async ({ page }) => {
  test.setTimeout(240_000);
  await loaded(page);
  await expect(page.getByRole('heading', { name: 'Security center', level: 1 })).toBeVisible();
  await expect(page.getByText(/Last checked /)).toBeVisible();
  const sections = (await page.locator('main section h2').allTextContents()).map(s => s.trim().toLowerCase());
  for (const s of ['network', 'websites', 'malware', 'server', 'users']) expect(sections, s).toContain(s);
  expect(sections.indexOf('server')).toBeLessThan(sections.indexOf('users'));
  for (const label of await rows(page).locator('.sc-pill').allTextContents()) expect(LABELS).toContain(label.trim());
  // server and users rows the page always has
  for (const id of ['os', 'kernel', 'os_updates', 'panel_updates', 'ssh', 'sudo', 'panel_logins']) await expect(page.locator(`#sc-${id}`), id).toBeAttached();
  await expect(page.locator('section[aria-labelledby="sc-users"] #sc-sudo')).toHaveCount(1);
  await expect(page.locator('section[aria-labelledby="sc-users"] #sc-panel_logins')).toHaveCount(1);
});

// mail service rows come and go with the mail server, SMTP restrictions is a firewall setting and always stays
test('mail service rows stay together and SMTP restrictions is always listed', async ({ page }) => {
  test.setTimeout(240_000);
  await loaded(page);
  await expect(page.locator('#sc-smtp_block')).toBeAttached();
  const mail = await page.locator('#sc-mail_filter, #sc-mail_fail2ban, #sc-mail_auth').count();
  expect([0, 3]).toContain(mail);
  if (mail) await expect(page.locator('section[aria-labelledby="sc-mail"] #sc-mail_auth')).toHaveCount(1);
});

test('filters show only the rows with that status', async ({ page }) => {
  test.setTimeout(240_000);
  await loaded(page);
  const total = await rows(page).count();
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: /^Needs attention/ }).click();
  for (const label of await rows(page).filter({ visible: true }).locator('.sc-pill').allTextContents())
    expect(['Review', 'At risk', 'Disabled', 'Not installed']).toContain(label.trim());
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: /^OK/ }).click();
  for (const label of await rows(page).filter({ visible: true }).locator('.sc-pill').allTextContents()) expect(label.trim()).toBe('OK');
  await page.getByRole('group', { name: 'Show' }).getByRole('button', { name: /^All/ }).click();
  await expect(rows(page).filter({ visible: true })).toHaveCount(total);
});

test('rows open on click, OK rows ask for nothing and attention rows link to a fix', async ({ page }) => {
  test.setTimeout(240_000);
  await loaded(page);
  const more = (row: ReturnType<Page['locator']>) => row.locator('.sc-more');
  // all closed by default
  await expect(page.locator('main .sc-more:visible')).toHaveCount(0);

  const ok = rows(page).filter({ has: page.locator('.sc-pill', { hasText: /^\s*OK\s*$/ }) }).first();
  if (await ok.count()) {
    await ok.locator('[role=button]').click();
    await expect(ok.locator('[role=button]')).toHaveAttribute('aria-expanded', 'true');
    await expect(more(ok).getByText('Why it matters')).toBeVisible();
    await expect(more(ok).getByText('What we recommend')).toBeVisible();
    await expect(more(ok)).toContainText('No action needed');
    // cards in one row are the same height
    const cards = more(ok).locator(':scope > div');
    const [a, b] = [await cards.nth(0).boundingBox(), await cards.nth(1).boundingBox()];
    if (a && b && Math.abs(a.y - b.y) < 2) expect(Math.abs(a.height - b.height)).toBeLessThan(2);
    await ok.locator('[role=button]').click();
    await expect(more(ok)).toBeHidden();
  }

  const todo = rows(page).filter({ has: page.locator('.sc-pill', { hasText: /^\s*(Review|At risk|Disabled|Not installed)\s*$/ }) }).first();
  if (await todo.count()) {
    await todo.locator('[role=button]').click();
    await expect(more(todo)).not.toContainText('No action needed');
    // attention rows have a colored bar on the left
    await expect(todo.locator('> div.w-1')).toHaveCount(1);
  }
});

test('a link with a row id opens that row', async ({ page }) => {
  test.setTimeout(240_000);
  await loaded(page);
  await page.goto(`${PAGE}#ssh`);
  await expect(page.locator('#sc-ssh [role=button]')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#sc-ssh .sc-more')).toBeVisible();
});

test('dashboard summary json has the os, kernel and update rows', async ({ page }) => {
  test.setTimeout(240_000);
  await loaded(page);
  const r = await page.request.get(`${PAGE}/system`);
  expect(r.ok()).toBeTruthy();
  const j = await r.json();
  for (const id of ['os', 'kernel', 'os_updates']) {
    expect(j[id], id).toBeTruthy();
    expect(['ok', 'todo', 'optional', 'unknown']).toContain(j[id].status);
    expect(LABELS).toContain(j[id].label);
  }
});

test('Check again runs a new check and keeps the last result on screen', async ({ page }) => {
  test.setTimeout(300_000);
  await loaded(page);
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(page).toHaveURL(new RegExp(PAGE));
  await expect(page.getByText('Checking all security features. The page reloads when the check is complete.').first()).toBeVisible();
  await expect(rows(page).first()).toBeAttached();
  await expect(page.getByRole('button', { name: 'Check again' })).toBeVisible({ timeout: 240_000 });
});
