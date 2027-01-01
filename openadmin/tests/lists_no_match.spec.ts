import { test, expect } from '@playwright/test';

// one shared line in lists.js says that a search found nothing
for (const [path, things] of [['/users', 'users'], ['/plans', 'plans'], ['/administrators', 'administrators']]) {
  test(`${path} says when a search finds nothing`, async ({ page }) => {
    await page.goto(path);
    const rows = page.locator('main table tbody tr:visible');
    const all = await rows.count();
    test.skip(all === 0, `No ${things} on this server`);
    await page.locator('main input[type=search]:visible').first().fill('zzznomatch');
    const note = page.locator('.op-nomatch');
    await expect(note).toHaveText(`No ${things} match "zzznomatch". Show all`);
    if (path !== '/administrators') await expect(page.locator('main')).toContainText(/Showing\s+0\s+of\s+\d+/);
    await note.getByRole('button', { name: 'Show all' }).click();
    await expect(note).toBeHidden();
    await expect(rows).toHaveCount(all);
  });
}
