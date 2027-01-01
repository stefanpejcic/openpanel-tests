import { test, expect } from '@playwright/test';

const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$/;
function isIpBased(BASE_URL: string | undefined): boolean {
  if (!BASE_URL) return true;
  const host = new URL(BASE_URL).hostname;
  return IP_RE.test(host) || host === 'localhost';
}

test('table, clipboard, activity link, search filter and dashboard IP', async ({ page, context, baseURL }) => {

  await context.grantPermissions(['clipboard-read', 'clipboard-write']);

  // Get current public IP
  const ipResponse = await page.request.get('https://ip.openpanel.com/');
  const expectedIp = (await ipResponse.text()).trim();
  expect(expectedIp).toBeTruthy();

  await page.goto('/account/login-history');

  // Graphite has one entry for each address instead of a table
  const places = page.locator('ul#login-log-table > li');
  if (await page.locator('ul#login-log-table').count()) {
    const mine = places.filter({ has: page.getByText(expectedIp, { exact: true }) });
    await expect(mine).toBeVisible();
    await page.evaluate(() => {
      (window as any).__copied = '';
      document.addEventListener('copy', () => { (window as any).__copied = (document.activeElement as HTMLTextAreaElement)?.value ?? ''; });
    });
    await mine.locator('.lh-copy').click();
    expect(await page.evaluate(() => (window as any).__copied)).toBe(expectedIp);
    await expect(mine.getByRole('link', { name: 'View activity log' })).toHaveAttribute('href', `/account/activity?search=${encodeURIComponent(expectedIp)}`);
    await page.goto('/dashboard');
    await expect(page.locator('#last-ip')).toContainText(/\b\d{1,3}(\.\d{1,3}){3}\b/);
    return;
  }

  const rows = page.locator('#login-log-table tbody tr');
  // newest login from this runner, not the first row: someone else can log in to the shared test account during a run
  const firstRow = rows.filter({ has: page.getByText(expectedIp, { exact: true }) }).first();
  await expect(firstRow).toBeVisible();

  const ipText = (await firstRow
    .locator('td')
    .first()
    .locator('.text-base.font-semibold')
    .textContent())?.trim();
  expect(ipText).toContain(expectedIp);

  // panel copies via execCommand on a temp textarea, and navigator.clipboard doesn't exist on plain http, so grab it from the copy event
  await page.evaluate(() => {
    (window as any).__copied = '';
    document.addEventListener('copy', () => {
      const el = document.activeElement as HTMLTextAreaElement;
      (window as any).__copied = el?.value?.slice(el.selectionStart, el.selectionEnd) || String(document.getSelection());
    });
  });
  await firstRow.locator('.copy-ip-icon').click();
  await expect(firstRow.locator('.bi-clipboard-check-fill')).toBeVisible();
  expect(await page.evaluate(() => (window as any).__copied)).toBe(expectedIp);

  const activityLink = firstRow.locator('a', { hasText: 'View activity log' });
  await expect(activityLink).toHaveAttribute('href', `/account/activity?search=${expectedIp}`);

  const searchInput = page.locator('[x-model="searchQuery"]');
  await searchInput.fill(expectedIp);
  const visibleRows = rows.filter({ visible: true });
  await expect(visibleRows.first()).toBeVisible();
  await expect(visibleRows.first()).toContainText(expectedIp);

  await searchInput.fill('lazar');
  await expect(firstRow).toBeHidden();

  // Go to dashboard and verify last IP element contains any IP address
  await page.goto('/dashboard');
  const lastIp = page.locator('#last-ip');
  await expect(lastIp).toBeVisible();
  await expect(lastIp).toContainText(/\b\d{1,3}(\.\d{1,3}){3}\b/);
});
