import { test, expect, type Page } from '@playwright/test';
import { withLock } from '../helpers';

// bulk actions on /emails/default/, the catch-all addresses are put back at the end

async function current(page: Page): Promise<Record<string, string>> {
  await page.goto('/emails/default/');
  return page.locator('#domain-list-table tbody tr').evaluateAll(trs => Object.fromEntries(trs
    .filter(tr => (tr.querySelector('input.bulk-select-box') as HTMLInputElement)?.dataset.bulkSkip !== '*')
    .map(tr => [(tr.querySelector('input.bulk-select-box') as HTMLInputElement).value, (tr.children[2].textContent || '').trim()])));
}

async function bulk(page: Page, domains: string[], action: string, value?: string) {
  await page.goto('/emails/default/');
  for (const d of domains) await page.locator(`#domain-list-table input.bulk-select-box[value="${d}"]`).check();
  const bar = page.locator('#bulk-actions-bar');
  await bar.locator(`[data-bulk-action="${action}"]`).click();
  if (value) await bar.locator(`[data-bulk-input="${action}"]`).fill(value);
  await Promise.all([page.waitForEvent('load', { timeout: 60_000 }), bar.getByRole('button', { name: 'Confirm' }).click()]);
  await expect(page.getByText(new RegExp(`completed successfully for all ${domains.length} selected`))).toBeVisible();
}

test('set and remove the default address of several domains', async ({ page }) => {
  test.setTimeout(180_000);
  await withLock('emails-default', async () => {
    const before = await current(page);
    const domains = Object.keys(before).filter(d => !before[d].includes('@')).slice(0, 2);
    test.skip(domains.length < 2, 'Needs two domains without a catch-all');
    try {
      await bulk(page, domains, 'catchall', 'catchall-pw@example.com');
      const set = await current(page);
      for (const d of domains) expect(set[d]).toBe('catchall-pw@example.com');
    } finally {
      await bulk(page, domains, 'remove');
    }
    const after = await current(page);
    for (const d of domains) expect(after[d]).toBe('Not set');
  });
});
