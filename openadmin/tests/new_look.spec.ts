import { test, expect, type Page } from '@playwright/test';

// parts of the 2.2.0 look that are more than styling: what the headers and drawings say has to be what the server says

const USER = process.env.TEST_USER || 'testinguser';

test('the dashboard opens with what the server needs most and a way to do it', async ({ page }) => {
  await page.goto('/dashboard');
  const hero = page.locator('.op-hero');
  await expect(hero.locator('.op-hero-say')).not.toBeEmpty();
  const go = hero.locator('.op-hero-do a');
  if (await go.count()) {
    const href = (await go.first().getAttribute('href'))!;
    if (href.startsWith('/')) expect((await page.request.get(href)).status(), href).toBe(200);
  }
  // no more than three other things, each with its own page
  for (const a of await hero.locator('.op-hero-also a').all()) {
    const href = (await a.getAttribute('href'))!;
    if (href.startsWith('/')) expect((await page.request.get(href)).status(), href).toBe(200);
  }
  await expect(hero.locator('.op-hero-now li').first()).toBeVisible();
});

test('the server drawing shows the numbers of the top bar', async ({ page }) => {
  await page.goto('/dashboard');
  const disk = await (await page.request.get('/json/disk')).json();
  const text = JSON.stringify(disk);
  expect(text).toMatch(/\d/);
  const row = page.locator('.op-hero-now li', { hasText: 'Disk' }).first();
  await expect(row).toContainText(/\d+\s*%/);
  const shown = parseFloat((await row.innerText()).match(/(\d+(?:\.\d+)?)\s*%/)![1]);
  const top = parseFloat((await page.locator('#header').innerText()).match(/Disk[^\d]*(\d+)/i)?.[1] ?? `${shown}`);
  expect(Math.abs(shown - top)).toBeLessThanOrEqual(2);
});

test('the daily summary draws the day hour by hour', async ({ page }) => {
  const res = await page.goto('/dashboard/summary');
  test.skip(res!.status() === 404, 'the summary module is off');
  const hero = page.locator('.op-hero.op-day');
  test.skip(!(await hero.count()), 'no summary is saved yet');
  await expect(hero.locator('.op-hero-say')).not.toBeEmpty();
  const art = hero.locator('.op-hero-art');
  test.skip(!(await art.count()), 'no traffic that day');
  expect(await art.locator('a, g').count()).toBeGreaterThanOrEqual(24);
  await expect(hero.locator('.op-hero-now li').first()).toBeVisible();
});

test('the daily summary compares the day with the others and opens another one from the chart', async ({ page }) => {
  await page.goto('/dashboard/summary');
  const tabs = page.locator('.ds').getByRole('tab');
  test.skip(!(await tabs.count()), 'no summary is saved yet');
  for (const tab of await tabs.all()) {
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    const chart = page.locator('.ds').getByRole('tabpanel');
    await expect(chart).toHaveCount(1);
    await expect(chart.locator('.d30 > a, .d30 > .no')).toHaveCount(30);
  }
  const other = page.locator('.ds .mc:visible .d30 a:not([aria-current])').first();
  test.skip(!(await other.count()), 'only one day is saved');
  const href = (await other.getAttribute('href'))!;
  await other.click();
  await expect(page).toHaveURL(new RegExp(href.replace('?', '\\?') + '$'));
  await expect(page.locator('.ds .mc:visible .d30 a[aria-current="date"]')).toHaveCount(1);
});

test('the daily summary lists as many things to fix as its header says, each with a page that opens', async ({ page }) => {
  await page.goto('/dashboard/summary');
  const say = page.locator('.op-day .op-hero-say');
  test.skip(!(await say.count()), 'no summary is saved yet');
  const count = parseInt((await say.innerText()).match(/^\d+/)?.[0] ?? '0', 10);
  const jobs = page.locator('#to-fix .td > li');
  await expect(jobs).toHaveCount(count);
  const links = await page.locator('#to-fix .td a.go, .ds .qu a').evaluateAll(list => list.map(a => a.getAttribute('href')!.split('#')[0]));
  for (const href of new Set(links.filter(h => h && !h.startsWith('/_cluster/')))) {
    // an account, log or report can be gone by now, the page itself has to answer
    expect((await page.request.get(href)).status(), href).toBeLessThan(500);
  }
});

async function withStates(page: Page, change: (json: any) => void) {
  await page.route(`**/containers/stats/${USER}*`, async route => {
    const response = await route.fetch();
    const json = await response.json();
    change(json);
    await route.fulfill({ response, json });
  });
}

test('the account drawing is green for what runs and red for what broke', async ({ page }) => {
  const r = await page.request.get(`/users/${USER}`);
  test.skip(!r.ok(), `${USER} does not exist on this server`);
  let broken = '';
  await withStates(page, json => {
    broken = (json.container_stats ?? []).map((c: any) => c.Name).find((n: string) => /nginx|apache|openresty|openlitespeed|mysql|mariadb/.test(n)) || '';
    json.container_states = { ...(json.container_states ?? {}), ...(broken ? { [broken]: 'unhealthy' } : {}) };
  });
  const loaded = page.waitForResponse(x => x.url().includes(`/containers/stats/${USER}`), { timeout: 20_000 }).catch(() => null);
  await page.goto(`/users/${USER}`);
  await loaded;
  const map = page.locator('.op-map');
  test.skip(!(await map.count()), 'the account has no services');
  test.skip(!broken, 'no web or database container runs');
  const box = map.locator(`a[data-svc-name="${broken}"]`);
  await expect(box).toHaveClass(/is-bad/, { timeout: 20_000 });
  await expect(box).toHaveAttribute('aria-label', /fails its health check/);
  await expect(map.locator('a.is-on').first()).toBeAttached();
  await box.dispatchEvent('click');
  await expect(page.locator(`tr[data-svc="${broken}"]`)).toBeVisible();
});

test('text in the dark header of a page can be read in light mode', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('theme', 'light'));
  for (const url of ['/dashboard', '/server/resource-usage', '/services/limits', '/security/center', '/notifications']) {
    await page.goto(url);
    const bad = await page.evaluate(() => {
      const nums = (c: string) => { const d = document.createElement('canvas').getContext('2d')!; d.fillStyle = c; d.fillRect(0, 0, 1, 1); return [...d.getImageData(0, 0, 1, 1).data]; };
      const light = ([r, g, b]: number[]) => [r, g, b].map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
      const out: string[] = [];
      for (const el of document.querySelectorAll<HTMLElement>('main .op-page-header.dark :is(h1,p,span,a,li,div)')) {
        const own = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent!.trim()).join('');
        if (!own || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true } as any) || el.getBoundingClientRect().width < 2) continue;
        // only on plain dark, a part with its own background is judged by its own colours
        let p: HTMLElement | null = el, own_bg = false;
        for (; p && !p.matches('.op-page-header'); p = p.parentElement) if (nums(getComputedStyle(p).backgroundColor)[3] > 200) own_bg = true;
        if (own_bg) continue;
        const ratio = (light(nums(getComputedStyle(el).color)) + .05) / (.01 + .05);
        if (ratio < 3) out.push(`${own.slice(0, 40)} ${getComputedStyle(el).color}`);
      }
      return out;
    });
    expect.soft(bad, url).toEqual([]);
  }
});

test('the file editor colours the code, finds text and opens fast with a big file', async ({ page }) => {
  await page.goto('/settings/defaults/files');
  const editor = page.locator('[data-file-editor]').first();
  const t = Date.now();
  await expect(editor.locator('.fe-area')).toBeVisible({ timeout: 10_000 });
  expect(Date.now() - t, 'it used to freeze for 10 seconds and more').toBeLessThan(5_000);
  await expect(editor.locator('.fe-under .fe-ln b').first()).toBeAttached();
  await editor.getByRole('button', { name: 'Find in file' }).click();
  const find = editor.locator('[data-fe-findbar]');
  await expect(find).toBeVisible();
  await find.locator('input').first().fill('image');
  await expect(find.locator('[data-fe-count]')).toHaveText(/\d/);
});

test('no page is wider than a phone', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const url of ['/dashboard', '/dashboard/summary', '/users', `/users/${USER}`, '/domains', '/notifications', '/settings/notifications', '/security/center', '/services/podman', '/backups/user', '/server/timezone', '/settings/defaults/files']) {
    const r = await page.goto(url);
    if (!r || r.status() >= 400) continue;
    expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), url).toBeLessThanOrEqual(1);
  }
});
