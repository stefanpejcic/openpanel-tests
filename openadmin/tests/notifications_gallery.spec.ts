import { test, expect, type Page } from '@playwright/test';
import catalog from '../notifications.json';

// every notification OpenAdmin's code can show, on the page it comes from, with light and dark screenshots in the html report
// they are only drawn with the panel's own showToast, no action runs and nothing on the server changes
// a new or reworded message goes into ../notifications.json

type Item = { type: string; text: string; from: string; details?: string };
const BATCH = 5;

test.describe.configure({ mode: 'parallel' });

test.use({ viewport: { width: 1440, height: 1000 } });

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => (route.request().method() === 'GET' ? route.fallback() : route.abort()));
});

const toasts = (page: Page) => page.locator('#toast-container > *');

async function show(page: Page, items: Item[]) {
  await page.evaluate(list => {
    document.getElementById('toast-container')!.replaceChildren();
    for (const i of list) (window as any).showToast(i.text, i.type, true, false, i.details || '');
  }, items);
}

// {user} and {domain} are the first ones this server has
async function realPath(page: Page, path: string) {
  const kind = path.includes('{user}') ? 'users' : path.includes('{domain}') ? 'domains' : '';
  if (!kind) return path;
  await page.goto(`/${kind}`);
  const prefix = kind === 'users' ? '/users/' : '/domains/log/';
  const links = await page.locator(`main a[href^="${prefix}"]`).evaluateAll(l => l.map(a => a.getAttribute('href')!));
  const name = links[0]?.slice(prefix.length).split(/[/?#]/)[0];
  return name ? path.replace(/\{\w+\}/, name) : '/dashboard';
}

for (const [path, all] of Object.entries(catalog as Record<string, Item[]>)) {
  test(`notifications of ${path}`, async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const target = await realPath(page, path);
    const res = await page.goto(target);
    if (!res?.ok() || !(await page.locator('#toast-container').count())) {
      testInfo.annotations.push({ type: 'shown on /dashboard', description: `${target} is not available on this server` });
      await page.goto('/dashboard');
    }

    const spinners = all.filter(i => i.type === 'loading');
    const results = all.filter(i => i.type !== 'loading');
    const batches: Item[][] = [];
    for (const list of [spinners, results]) for (let n = 0; n < list.length; n += BATCH) batches.push(list.slice(n, n + BATCH));

    for (const [n, items] of batches.entries()) {
      await show(page, items);
      await expect(toasts(page)).toHaveCount(items.length);
      // they lie on top of each other until the mouse is over them, then each has its own place
      await toasts(page).last().hover();
      await page.waitForTimeout(600);
      const widths = new Set<number>();
      for (const [k, item] of items.entries()) {
        const toast = toasts(page).nth(k);
        await expect.soft(toast, item.from).toContainText(item.text);
        await expect.soft(toast.getByRole('button', { name: 'Close' }), item.from).toBeVisible();
        if (item.details) {
          const pre = toast.locator('pre');
          await expect.soft(pre, item.from).toBeHidden();
          await toast.getByText(/details/i).first().click();
          await expect.soft(pre, item.from).toBeVisible();
          await expect.soft(pre, item.from).toHaveText(item.details);
        }
        const box = await toast.evaluate(el => {
          const r = el.getBoundingClientRect();
          return { width: Math.round(r.width), left: r.left, right: r.right, bottom: r.bottom, cut: el.scrollWidth > el.clientWidth + 1 };
        });
        widths.add(box.width);
        expect.soft(box.cut, `text is cut off: ${item.text}`).toBe(false);
        expect.soft(box.left >= 0 && box.right <= 1440 && box.bottom <= 1000, `off the screen: ${item.text}`).toBe(true);
      }
      expect.soft(Math.max(...widths) - Math.min(...widths), 'all have the same width').toBeLessThan(2);

      for (const theme of ['light', 'dark']) {
        await page.evaluate(dark => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
        await testInfo.attach(`${n + 1} ${theme}`, { body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png' });
      }
    }
  });
}

test('a success goes away on its own, an error stays until closed', async ({ page }) => {
  await page.goto('/dashboard');
  await page.evaluate(() => {
    document.getElementById('toast-container')!.replaceChildren();
    (window as any).showToast('Saved.', 'success');
    (window as any).showToast('Failed.', 'error');
  });
  await expect(toasts(page)).toHaveCount(2);
  await expect(toasts(page).filter({ hasText: 'Saved.' })).toHaveCount(0, { timeout: 8000 });
  const error = toasts(page).filter({ hasText: 'Failed.' });
  await expect(error).toBeVisible();
  await error.getByRole('button', { name: 'Close' }).click();
  await expect(error).toHaveCount(0);
});

test('Recent messages keeps what happened, after what and where', async ({ page }) => {
  await page.goto('/domains');
  // an answer to a form comes on the next page, here it's a link with a bad domain
  await page.evaluate(() => {
    const a = Object.assign(document.createElement('a'), { href: '/domains/dns/not_a_domain', textContent: 'Edit DNS' });
    document.querySelector('main')!.prepend(a);
    a.click();
  });
  await expect(toasts(page)).toContainText('Invalid domain name format.');
  const button = page.locator('#op-messages-btn');
  await expect(button.locator('[data-unseen]')).toBeVisible();
  await page.evaluate(() => {
    (window as any).showToast('Failed to restart.', 'error', false, false, 'exit status 125');
    (window as any).showToast('The new password is: abcd1234efgh', 'success');
  });

  await page.goto('/dashboard');
  await button.click();
  const items = page.locator('#op-messages li');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('Failed to restart.');
  await items.nth(0).getByRole('button', { name: 'Details' }).click();
  await expect(items.nth(0).locator('pre')).toHaveText('exit status 125');
  await expect(items.nth(1)).toContainText('Edit DNS · Domains');
  await expect(items.nth(1).getByRole('link', { name: 'Domains' })).toHaveAttribute('href', '/domains');
  await expect(button.locator('[data-unseen]')).toBeHidden();

  await page.getByRole('button', { name: 'Clear all' }).click();
  await expect(page.locator('#op-messages')).toContainText('No messages yet.');
  await page.keyboard.press('Escape');
  await expect(page.locator('#op-messages')).toBeHidden();
});
