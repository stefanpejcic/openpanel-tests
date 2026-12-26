import { test, expect } from '@playwright/test';

// both reports are built from what visitors and senders put in the logs, code that gets in must not reach OpenAdmin

const sandboxed = (csp: string | undefined) => {
  expect(csp || '').toContain('sandbox');
  expect(csp || '').not.toContain('allow-same-origin');
};

test('a daily email report opens in a sandbox', async ({ page }) => {
  const now = new Date();
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  let link: string | undefined;
  for (let i = 0; i < 3 && !link; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const res = await page.request.get(`/emails/data/${months[d.getMonth()]}_rpt_${d.getFullYear()}.html`);
    if (res.ok()) link = (await res.text()).match(/href="(\/emails\/data\/[^"]+)"/)?.[1];
  }
  test.skip(!link, 'no email reports on this server');
  sandboxed((await page.request.get(link!)).headers()['content-security-policy']);
  await page.goto(link!);
  expect(await page.evaluate(() => self.origin)).toBe('null');
});

test('visitor statistics of a domain open in a sandbox', async ({ page }) => {
  await page.goto('/domains');
  const link = await page.locator('a[href^="/domains/stats/"]').first().getAttribute('href', { timeout: 5000 }).catch(() => null);
  test.skip(!link, 'no domain with statistics');
  const res = await page.request.get(link!, { maxRedirects: 0 });
  test.skip(res.status() !== 200, 'statistics are not generated yet');
  sandboxed(res.headers()['content-security-policy']);
});
