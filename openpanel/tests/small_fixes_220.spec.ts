import { test, expect } from '@playwright/test';

test('domains: the number of shown rows follows the search', async ({ page }) => {
  await page.goto('/domains');
  const shown = page.locator('[x-text="count"]').first();
  const rows = page.locator('tr.user-row:visible');
  const all = await rows.count();
  await expect(shown).toHaveText(String(all));
  await page.locator('#domains-search').fill('no-such-domain-zzz');
  await expect(rows).toHaveCount(0);
  await expect(shown).toHaveText('0');
  await page.locator('#domains-search').fill('');
  await expect(shown).toHaveText(String(all));
});

test('ip blocker accepts short IPv6 and refuses what is not an address', async ({ page }) => {
  await page.goto('/security/ip-blocker');
  const valid = (ips: string[]) => page.evaluate(list => {
    const c = (window as any).ipBlocker();
    return list.map(ip => c.validateIP(ip));
  }, ips);
  const good = ['2001:db8::1', '::1', '2001:db8::/32', '::ffff:192.0.2.1', '2001:db8:0:0:0:0:0:1', '192.0.2.1', '192.0.2.0/24'];
  const bad = ['2001:db8::1::2', '2001:db8::/129', '2001:db8', 'example.com', '::1]/x[', '192.0.2.256', '192.0.2.0/33', '2001:db8::/32/1', ''];
  expect(await valid(good)).toEqual(good.map(() => true));
  expect(await valid(bad)).toEqual(bad.map(() => false));
});

test('process manager: the main process has no Terminate and is refused', async ({ page }) => {
  await page.goto('/process-manager');
  const main = page.locator('tbody tr[x-show]').filter({ has: page.locator('td[data-sort-col="pid"]', { hasText: /^\s*1\s*$/ }) }).first();
  await expect(main).toBeVisible();
  await expect(main.getByRole('button', { name: 'Terminate' })).toHaveCount(0);
  const container = (await main.locator('td[data-sort-col="container"]').innerText()).trim();
  const answer = await page.evaluate(async c => {
    const r = await fetch('/process-manager', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': (window as any).csrf_token ?? (0, eval)('csrf_token') }, body: JSON.stringify({ pid_to_kill: '1', container: c }) });
    return r.json();
  }, container);
  expect(answer.success).toBe(false);
  expect(answer.error_message).toContain('main process of ' + container);
});
