import { test, expect } from '@playwright/test';

// pages and json endpoints no other spec opens, all read only: nothing here changes the server

const PANEL_USER = 'testinguser';

test('monitored services are listed from notifications.ini', async ({ page }) => {
  const res = await page.request.get('/services/monitored');
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(Array.isArray(body.monitored_services)).toBeTruthy();
  for (const s of body.monitored_services) expect(typeof s).toBe('string');

  // the same list the Settings > Notifications service switches show as on
  await page.goto('/settings/notifications');
  for (const s of body.monitored_services.filter((x: string) => x)) {
    const sw = page.locator(`#service_${s}`);
    if (await sw.count()) await expect(sw, s).toBeChecked();
  }
});

test('the full SSH config is served as json', async ({ page }) => {
  const res = await page.request.get('/server/ssh/config');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('application/json');
  const { config } = await res.json();
  expect(typeof config).toBe('string');
  expect(config).toMatch(/^\s*#?\s*Port\s+\d+/m);
});

test('page search returns the page list with links', async ({ page }) => {
  const res = await page.request.get('/search/pages');
  expect(res.status()).toBe(200);
  const pages = await res.json();
  expect(pages.length).toBeGreaterThan(10);
  expect(pages.length).toBeLessThanOrEqual(100);
  for (const p of pages) {
    expect(typeof p.name).toBe('string');
    expect(p.link).toMatch(/^\//);
  }
  expect(pages.some((p: any) => p.link === '/dashboard')).toBeTruthy();
});

test('user search finds a user by part of the name and caps the list at 10', async ({ page }) => {
  const all = await (await page.request.get('/search/users')).json();
  expect(Array.isArray(all)).toBeTruthy();
  expect(all.length).toBeLessThanOrEqual(10);
  const some = await (await page.request.get(`/search/users/${PANEL_USER.slice(0, 5)}`)).json();
  test.skip(!all.includes(PANEL_USER) && !some.includes(PANEL_USER), `${PANEL_USER} doesn't exist here`);
  expect(some).toContain(PANEL_USER);
  expect(await (await page.request.get('/search/users/pwnobodyhasthisname')).json()).toEqual([]);
});

test('license info answers with the license details', async ({ page }) => {
  const res = await page.request.get('/license/info');
  expect([200, 500]).toContain(res.status());
  const body = await res.json();
  if (res.status() === 200) expect(typeof body.info).toBe('string');
  else expect(body.error).toBeTruthy();
});

test('the daily summary page loads and ignores a bad date', async ({ page }) => {
  await page.goto('/dashboard/summary');
  await expect(page.getByRole('heading', { name: 'Daily summary', level: 1 })).toBeVisible();
  const res = await page.goto('/dashboard/summary?date=../../etc');
  expect(res?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Daily summary', level: 1 })).toBeVisible();
});

test('WAF domains are listed as json and on the page', async ({ page }) => {
  const res = await page.request.get('/security/waf/domains?output=json');
  expect(res.status()).toBe(200);
  expect(Array.isArray(await res.json())).toBeTruthy();
  const page200 = await page.goto('/security/waf/domains');
  expect(page200?.status()).toBe(200);
});

test('WAF logs load, an unknown target is refused', async ({ page }) => {
  expect((await page.goto('/security/waf/logs'))?.status()).toBe(200);
  await page.goto('/security/waf/logs/pw-no-such-user');
  await expect(page).toHaveURL(/\/security\/waf\/logs$/);
  await expect(page.getByText('Error: no domain or user with WAF logs found for pw-no-such-user').first()).toBeVisible();
});

test('WAF rule viewer refuses paths outside the rules and odd files', async ({ page }) => {
  const cases: [string, RegExp][] = [
    ['/security/waf/view-rules', /No filename provided/],
    ['/security/waf/view-rules?edit=../../../etc/passwd', /Invalid file path/],
    ['/security/waf/view-rules?edit=pw-missing-rule.conf', /rule file pw-missing-rule\.conf not found|Invalid file path/],
  ];
  for (const [url, msg] of cases) {
    await page.goto(url);
    await expect(page, url).toHaveURL(/\/security\/waf\/rules/);
    await expect(page.getByText(msg).first(), url).toBeVisible();
  }
});

test('the Disable OpenAdmin page is only for the Super Admin, opening it changes nothing', async ({ page }) => {
  await page.goto('/dashboard');
  // the menu and search hide it from everyone else
  const listed = (await (await page.request.get('/search/pages')).json()).some((p: any) => p.link === '/security/disable-admin');
  const res = await page.goto('/security/disable-admin');
  expect(res?.status()).toBe(listed ? 200 : 403);
  if (!listed) return;
  await expect(page.getByRole('heading', { name: 'Disable OpenAdmin', level: 1 })).toBeVisible();
});

test('the mail report index is served or missing, never an error', async ({ page }) => {
  const res = await page.request.get('/emails/reports/view');
  expect([200, 404]).toContain(res.status());
  if (res.status() === 200) expect(res.headers()['content-type']).toContain('text/html');
});

test('domain limit hits need a domain', async ({ page }) => {
  const res = await page.request.get('/emails/domain-limits/hits');
  expect(res.status()).toBe(400);
  expect(res.headers()['content-type']).toContain('application/json');
  const body = await res.json();
  expect(body.ok).toBe(false);
  expect(body.lines).toEqual([]);
});
