import { test, expect, type Page } from '@playwright/test';

// Security > Security center: waits for the first check, then the areas list, picking an area, filters, opened checks, links, the dashboard summary and Check again

const PAGE = '/security/center';
const LABELS = ['OK', 'Review', 'At risk', 'Disabled', 'Not installed', 'Optional', 'Unknown'];
const BAD = ['Review', 'At risk', 'Disabled', 'Not installed'];

const areas = (page: Page) => page.getByRole('listbox', { name: 'Security areas' }).getByRole('option');
const area = (page: Page, id: string) => page.locator(`[role=option][data-g="${id}"]`);
const panel = (page: Page, id: string) => page.locator(`#sc-p-${id}`);
const checks = (page: Page) => page.locator('main details[id^="sc-c-"]');
const selected = (page: Page) => page.locator('[role=option][aria-selected="true"]');

// the first visit starts the check in the background and the page reloads itself until it's done
async function loaded(page: Page) {
  await page.goto(PAGE);
  await expect(page.getByRole('heading', { name: 'Checking security features' })).toHaveCount(0, { timeout: 180_000 });
  await expect(areas(page).first()).toBeAttached();
}

test('areas are listed under their sections and every check sits in its area', async ({ page }) => {
  test.setTimeout(240_000);
  await loaded(page);
  await expect(page.getByRole('heading', { name: 'Security center', level: 1 })).toBeVisible();
  await expect(page.getByText(/Last checked /)).toBeVisible();
  const sections = (await page.locator('main .sc-sh').allTextContents()).map(s => s.trim());
  expect(sections).toEqual(expect.arrayContaining(['Security tools', 'Hardening']));
  expect(sections.indexOf('Security tools')).toBeLessThan(sections.indexOf('Hardening'));

  // every area has a panel with at least one check, and each check points back at its area
  const ids = await areas(page).evaluateAll(l => l.map(b => (b as HTMLElement).dataset.g!));
  expect(ids.length).toBeGreaterThan(5);
  for (const id of ids) {
    await expect(panel(page, id), id).toHaveCount(1);
    const n = await panel(page, id).locator('details').count();
    expect(n, id).toBeGreaterThan(0);
    for (const g of await panel(page, id).locator('details').evaluateAll(l => l.map(d => (d as HTMLElement).dataset.g))) expect(g).toBe(id);
  }

  // a problem area shows its label in the list, a quiet one shows how many checks it has
  for (const b of await areas(page).all()) {
    const tone = await b.getAttribute('data-tone');
    const right = (await b.locator(':scope > span').last().textContent())!.trim();
    if (tone === 'risk') expect(right).toBe('At risk');
    else if (tone === 'todo') expect(right).toBe('Review');
    else expect(right).toMatch(/^\d+$/);
  }
  for (const label of await checks(page).locator('summary .sc-lab').allTextContents()) expect(LABELS).toContain(label.trim());

  // checks the page always has
  for (const [id, g] of [['os', 'updates'], ['kernel', 'updates'], ['os_updates', 'updates'], ['panel_updates', 'updates'], ['ssh', 'logins'], ['sudo', 'logins'], ['panel_logins', 'logins']])
    await expect(panel(page, g).locator(`#sc-c-${id}`), id).toHaveCount(1);
});

// mail service checks come and go with the mail server, SMTP restrictions is a firewall setting and always stays
test('mail service checks stay together in Email and SMTP restrictions is always listed', async ({ page }) => {
  test.setTimeout(240_000);
  await loaded(page);
  await expect(panel(page, 'email').locator('#sc-c-smtp_block')).toHaveCount(1);
  const mail = await page.locator('#sc-c-mail_filter, #sc-c-mail_fail2ban, #sc-c-mail_auth').count();
  expect([0, 3]).toContain(mail);
  if (mail) await expect(panel(page, 'email').locator('#sc-c-mail_filter, #sc-c-mail_fail2ban, #sc-c-mail_auth')).toHaveCount(3);
});

test('picking an area shows only its checks and the arrow keys move through the list', async ({ page }) => {
  test.setTimeout(240_000);
  await loaded(page);
  await expect(selected(page)).toHaveCount(1);
  await expect(page.locator('section[id^="sc-p-"]:visible')).toHaveCount(1);

  const ids = await areas(page).evaluateAll(l => l.map(b => (b as HTMLElement).dataset.g!));
  for (const id of ids) {
    await area(page, id).click();
    await expect(selected(page)).toHaveAttribute('data-g', id);
    await expect(panel(page, id)).toBeVisible();
    await expect(page.locator('section[id^="sc-p-"]:visible')).toHaveCount(1);
    await expect(page).toHaveURL(new RegExp(`#${id}$`));
  }

  await area(page, ids[0]).click();
  await page.keyboard.press('ArrowDown');
  await expect(selected(page)).toHaveAttribute('data-g', ids[1]);
  await expect(panel(page, ids[1])).toBeVisible();
  await page.keyboard.press('ArrowUp');
  await expect(selected(page)).toHaveAttribute('data-g', ids[0]);
});

test('Needs attention lists only the areas with problems', async ({ page }) => {
  test.setTimeout(240_000);
  await loaded(page);
  const show = page.getByRole('group', { name: 'Show' });
  const total = await areas(page).count();
  const bad = await page.locator('[role=option][data-tone="risk"], [role=option][data-tone="todo"]').count();
  await expect(show.getByRole('button', { name: /^All/ })).toContainText(String(total));
  await expect(show.getByRole('button', { name: /^Needs attention/ })).toContainText(String(bad));

  await show.getByRole('button', { name: /^Needs attention/ }).click();
  await expect(areas(page).filter({ visible: true })).toHaveCount(bad);
  for (const tone of await areas(page).filter({ visible: true }).evaluateAll(l => l.map(b => (b as HTMLElement).dataset.tone))) expect(['risk', 'todo']).toContain(tone);
  // the shown area moves to one that's still in the list
  if (bad) expect(['risk', 'todo']).toContain(await selected(page).getAttribute('data-tone'));

  await show.getByRole('button', { name: /^All/ }).click();
  await expect(areas(page).filter({ visible: true })).toHaveCount(total);
});

test('checks open on click, OK checks ask for nothing and a problem area opens its worst check', async ({ page }) => {
  test.setTimeout(240_000);
  await loaded(page);

  const ok = checks(page).filter({ has: page.locator('summary .sc-lab', { hasText: /^\s*OK\s*$/ }) }).first();
  if (await ok.count()) {
    await area(page, (await ok.getAttribute('data-g'))!).click();
    if (!(await ok.evaluate(d => (d as HTMLDetailsElement).open))) await ok.locator('summary').click();
    await expect(ok.getByText('Why it matters')).toBeVisible();
    await expect(ok.getByText('What we recommend')).toBeVisible();
    await expect(ok).toContainText('No action needed');
    await ok.locator('summary').click();
    expect(await ok.evaluate(d => (d as HTMLDetailsElement).open)).toBe(false);
  }

  const badArea = page.locator('[role=option][data-tone="risk"], [role=option][data-tone="todo"]').first();
  if (await badArea.count()) {
    const id = (await badArea.getAttribute('data-g'))!;
    await badArea.click();
    // problems are listed first and the first one is already open
    const first = panel(page, id).locator('details').first();
    expect(await first.evaluate(d => (d as HTMLDetailsElement).open)).toBe(true);
    expect(BAD).toContain((await first.locator('summary .sc-lab').textContent())!.trim());
    await expect(first).not.toContainText('No action needed');
  }
});

test('a link with an area id picks that area, an old link with a check id opens the check', async ({ page }) => {
  test.setTimeout(240_000);
  await loaded(page);
  await page.goto(`${PAGE}#logins`);
  await expect(selected(page)).toHaveAttribute('data-g', 'logins');
  await expect(panel(page, 'logins')).toBeVisible();

  await page.goto('about:blank');
  await page.goto(`${PAGE}#kernel`);
  await expect(selected(page)).toHaveAttribute('data-g', 'updates');
  await expect(page.locator('#sc-c-kernel')).toBeVisible();
  expect(await page.locator('#sc-c-kernel').evaluate(d => (d as HTMLDetailsElement).open)).toBe(true);
});

test('each area links to the pages that fix it', async ({ page }) => {
  test.setTimeout(240_000);
  await loaded(page);
  await expect(panel(page, 'email').locator('a.sc-btn[href="/security/smtp-restrictions"]')).toHaveCount(1);
  await expect(panel(page, 'logins').locator('a.sc-btn[href="/services/ftp"]')).toHaveCount(1);
  const hrefs = [...new Set(await page.locator('section[id^="sc-p-"] a.sc-btn').evaluateAll(l => l.map(a => a.getAttribute('href')!)))];
  expect(hrefs.length).toBeGreaterThan(5);
  for (const h of hrefs) {
    const r = await page.request.get(h);
    expect(r.status(), h).toBe(200);
  }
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
  await expect(areas(page).first()).toBeAttached();
  await expect(page.getByRole('button', { name: 'Check again' })).toBeVisible({ timeout: 240_000 });
});
