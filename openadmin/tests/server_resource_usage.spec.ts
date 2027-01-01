import { test, expect } from '@playwright/test';

test('resource usage page shows drop-cache and clear-swap controls', async ({ page }) => {
  await page.goto('/server/resource-usage');
  await expect(page).toHaveURL(/server\/resource-usage/);

  // every section shows at once now, no tab to pick first
  await expect(page.locator('#human-readable-info')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('#swap-human-readable-info')).toBeVisible();
  await expect(page.locator('#clear-cache')).toBeVisible();
  await expect(page.locator('#clear-swap')).toBeVisible();

  // clear-swap isn't clicked, cycling swap on a busy server can run it out of memory
  console.log('resource usage page loaded with drop-cache/clear-swap controls present');
});

test('drop cache frees the page cache', async ({ page }) => {
  await page.goto('/server/resource-usage');
  const dropped = page.waitForResponse(r => r.url().endsWith('/server/memory_usage/drop'));
  await page.locator('#clear-cache').click();
  const res = await dropped;
  expect(res.ok()).toBeTruthy();
  expect((await res.json()).message).toBe('Cache dropped successfully.');
  await expect(page.getByText('Cache dropped successfully.')).toBeVisible();
});

test('resource usage history page loads with default line view', async ({ page }) => {
  await page.goto('/server/resource-usage/history');

  await expect(page).toHaveURL(/server\/resource-usage\/history/);

  await expect(page.getByRole('heading', { name: 'Resource Usage History' })).toBeVisible();

  await expect(page.locator('#chart-cpu')).toBeVisible();
  await expect(page.locator('#chart-mem')).toBeVisible();
  await expect(page.locator('#chart-disk')).toBeVisible();
  await expect(page.locator('#chart-conn')).toBeVisible();
});

test('time range selector changes period via query param', async ({ page }) => {
  await page.goto('/server/resource-usage/history');

  const select = page.locator('select').first();
  await select.selectOption('60');
  await expect(page).toHaveURL(/minutes=60/);
  await expect(page.locator('text=Last 1 hour').first()).toBeVisible();

  console.log('time range selector navigated to 1 hour period');
});

test('view toggle switches between line and grid views', async ({ page }) => {
  await page.goto('/server/resource-usage/history');

  await page.locator('a[title="Table"]').click();
  await expect(page).toHaveURL(/view=grid/);
  await expect(page.locator('#view-line')).toBeHidden();

  await page.locator('a[title="Lines"]').click();
  await expect(page).toHaveURL(/view=line/);
  await expect(page.locator('#view-line')).toBeVisible();

  console.log('view toggle switched grid <-> line');
});

test('live charts continue from the history', async ({ page }) => {
  await page.goto('/server/resource-usage');
  await expect(page.getByRole('link', { name: 'View history' })).toHaveAttribute('href', '/server/resource-usage/history');
  const saved = await page.evaluate(() => (window as any).recentUsage.length);
  const points = () => page.evaluate(() => (window as any).Chart.getChart('chart-cpu').data.labels.length);
  await expect.poll(points).toBeGreaterThan(Math.min(saved, 59));
  await expect(page.locator('[data-tile="cpu"] [data-usage-value]')).toHaveText(/^\d+%$/);
});

test('dragging over a history chart zooms all of them', async ({ page }) => {
  await page.goto('/server/resource-usage/history');
  const first = () => page.evaluate(() => ['chart-cpu', 'chart-load'].map(id => (window as any).Chart.getChart(id).data.labels[0]));
  await expect(page.locator('#usage-tiles')).toBeVisible();
  const before = await first();
  await page.locator('#chart-mem').hover();
  await expect(page.locator('#chart-tooltip')).toContainText(/RAM\d+%Swap\d+%/);
  // the hover scrolled down to that chart
  await page.evaluate(() => window.scrollTo(0, 0));
  const box = (await page.locator('#chart-cpu').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.4, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + 60, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('#usage-zoom')).toBeVisible();
  const zoomed = await first();
  expect(zoomed[0]).not.toBe(before[0]);
  expect(zoomed[1]).toBe(zoomed[0]);
  await page.getByRole('button', { name: 'Reset zoom' }).click();
  await expect(page.locator('#usage-zoom')).toBeHidden();
  expect(await first()).toEqual(before);
});

test('history charts have three styles, remembered in the browser', async ({ page }) => {
  await page.goto('/server/resource-usage/history');
  const types = () => page.evaluate(() => Object.values((window as any).Chart.instances).map((c: any) => c.config.type + (c.data.datasets[0].fill ? '+fill' : '')));
  await expect.poll(async () => (await types()).length).toBe(6);
  await page.getByRole('button', { name: 'Bars' }).click();
  expect(new Set(await types())).toEqual(new Set(['bar']));
  await page.reload();
  await expect(page.getByRole('button', { name: 'Bars' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => [...new Set(await types())]).toEqual(['bar']);
  await page.getByRole('button', { name: 'Lines' }).click();
  expect(new Set(await types())).toEqual(new Set(['line']));
  await page.getByRole('button', { name: 'Area' }).click();
  expect(await types()).toContain('line+fill');
});

test('disk drawing adds up, shows the part under the pointer and switches between SSD and HDD', async ({ page }) => {
  const saved: string[] = [];
  await page.route('**/ui/pref', r => { saved.push(r.request().postData()!); return r.fulfill({ status: 204 }); });
  await page.route('**/server/resource-usage/folders', r => r.fulfill({ json: { folders: [{ path: '/home', bytes: 3 * 1024 ** 3 }, { path: '/usr', bytes: 2 * 1024 ** 3 }], measured_at: '2026-12-29 10:00', measuring: false } }));
  await page.goto('/server/resource-usage');
  const disk = page.locator('#dk');
  await expect(disk.locator('#disk_folders .sub')).toHaveText([/\/home3\.0 GB/, /\/usr2\.0 GB/, /Everything else/]);
  await expect(page.locator('#disk_measured')).toContainText('2026-12-29 10:00');
  // same squares everywhere, the used ones are one color and start from the bottom
  const sectors = await disk.locator('#v-ssd .ssd-parts rect').evaluateAll(r => r.map(x => ({ on: x.classList.contains('on'), y: Number(x.getAttribute('y')) })));
  expect(sectors).toHaveLength(99);
  const used = sectors.filter(s => s.on), free = sectors.filter(s => !s.on);
  expect(used.length).toBeGreaterThan(0);
  expect(Math.min(...used.map(s => s.y))).toBeGreaterThanOrEqual(Math.max(...free.map(s => s.y)));

  const wasHDD = await disk.locator('#v-hdd').isVisible();
  const height = (await disk.boundingBox())!.height;
  await disk.locator('#dsw > button').click();
  await disk.locator(`[data-style=${wasHDD ? 'ssd' : 'hdd'}]`).click();
  await expect(disk.locator(wasHDD ? '#v-ssd' : '#v-hdd')).toBeVisible();
  expect((await disk.boundingBox())!.height, 'the page must not jump').toBe(height);
  expect(saved).toEqual([JSON.stringify({ key: 'disk_style', value: wasHDD ? '' : 'hdd' })]);

  await disk.locator('#disk_folders [data-p=f0]').hover();
  await expect(disk).toHaveClass(/dim/);
  await expect(disk.locator('#disk_folders [data-p=f0]')).toHaveClass(/hi/);
});

test('disk and network IO fill a square a second and change to rings together', async ({ page }) => {
  await page.route('**/ui/pref', r => r.fulfill({ status: 204 }));
  await page.goto('/server/resource-usage');
  if (await page.locator('.iq-a').first().isVisible()) {
    await page.locator('[data-iosw] > button').first().click();
    await page.locator('[data-iosw] [data-style=squares]').first().click();
  }
  await expect(page.locator('.iq-b').first().locator('.iq-g').first().locator('i')).toHaveCount(60);
  await expect(page.locator('.iq-b [data-k=nr] .iq-g i.on').first()).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.iq-b [data-k=dr] b')).toHaveText(/\d (B|KB|MB)\/s$/);
  await page.locator('[data-iosw] > button').last().click();
  await page.locator('[data-iosw] [data-style=rings]').last().click();
  await expect(page.locator('.iq-a')).toHaveCount(2);
  for (const strip of await page.locator('.iq-a').all()) await expect(strip).toBeVisible();
  await expect(page.locator('.iq-a [data-k=nt] small')).toHaveText(/^Peak .+ in total$/);
});

test('a server with several disks shows each one and its health', async ({ page }) => {
  const GB = 1024 ** 3;
  const disk = (name: string, type: string, root: boolean) => ({ name, type, size: 480103981056, raid: root ? 'raid1' : '', root, used: 60 * GB, total: 100 * GB });
  const health = (name: string, more = {}) => ({ name, model: 'TEST DISK', type: 'SSD', temp: 31, hours: 48000, wear: 19, bad_sectors: 0, unreadable: 0, problems: [], ...more });
  await page.route('**/server/resource-usage/disks', r => r.fulfill({ json: {
    disks: [disk('sda', 'SSD', true), disk('sdb', 'SSD', true), disk('sdc', 'HDD', false)],
    health: { checked_at: '2026-12-29 16:00', disks: [health('sda'), health('sdb'), health('sdc', { wear: null, bad_sectors: 24, problems: [{ severity: 'critical', text: "Disk sdc (TEST DISK, serial X1) reports that it's about to fail." }] })] },
  } }));
  await page.goto('/server/resource-usage#disk');
  await expect(page.locator('#dk figure')).toHaveCount(3);
  await expect(page.locator('#dk figure[data-disk=sdc] svg.hd')).toBeVisible();
  await expect(page.locator('#dk figure[data-disk=sda] svg.sd')).toBeVisible();
  await expect(page.locator('#dsw'), 'nothing to choose with several disks').toBeHidden();
  await expect(page.locator('#disk_count b')).toHaveText('2 × 480 GB SSD, 1 × 480 GB HDD, RAID 1');
  await expect(page.locator('#dk figure[data-disk=sdc]')).toHaveClass('bad');
  await expect(page.locator('#disk_health [data-disk-row=sda]')).toContainText('Good');
  await expect(page.locator('#disk_health [data-disk-row=sdc]')).toContainText('Failing');
  await expect(page.locator('#disk_health .dh-p')).toHaveText("Reports that it's about to fail.");
  await page.locator('#dk figure[data-disk=sdc] svg').hover();
  await expect(page.locator('#chart-tooltip')).toContainText('Disk sdc');
  await expect(page.locator('#chart-tooltip')).toContainText('2,000 days');
});

test('NVMe disks are drawn next to each other', async ({ page }) => {
  await page.route('**/server/resource-usage/disks', r => r.fulfill({ json: { disks: [0, 1].map(i => ({ name: `nvme${i}n1`, type: 'NVMe', size: 960197124096, raid: 'raid1', root: true, used: 1, total: 2 })), health: {} } }));
  await page.goto('/server/resource-usage#disk');
  await expect(page.locator('#disk_count b')).toHaveText('2 × 960 GB NVMe, RAID 1');
  const [a, b] = await Promise.all([0, 1].map(i => page.locator(`#dk figure[data-disk=nvme${i}n1] svg`).boundingBox()));
  expect(Math.abs(a!.y - b!.y)).toBeLessThan(1);
  expect(a!.height).toBeGreaterThan(90);
});

test('RAM shows used, cache and free, and each module of a dedicated server', async ({ page }) => {
  const module = (slot: string) => ({ slot, size: 8192, type: 'DDR3', speed: 1600, maker: 'Kingston', part: 'KVR16' });
  await page.route('**/server/resource-usage/memory', r => r.fulfill({ json: { modules: [module('A1'), module('B1')], slots: 4, ecc: true } }));
  await page.goto('/server/resource-usage#ram');
  await expect(page.locator('#ram_sticks svg.rs:not(.rs-e)')).toHaveCount(2);
  await expect(page.locator('#ram_sticks svg.rs-e')).toHaveCount(2);
  await expect(page.locator('#ram_modules b')).toHaveText('2 × 8 GB');
  await expect(page.locator('#ram_type b')).toHaveText('DDR3 ECC');
  await expect(page.locator('#ram_speed b')).toHaveText('1600 MT/s');
  await expect(page.locator('#ram_slots b')).toHaveText('2 of 4 used');
  const [used, cache, free, total] = await page.evaluate(() => ['used', 'cache', 'free', 'total'].map(k => parseFloat(document.getElementById('ram_' + k)!.textContent!)));
  expect(Math.abs(used + cache + free - total)).toBeLessThan(0.05);
  await page.locator('#ram_sticks [data-m="0"]').hover();
  await expect(page.locator('#chart-tooltip')).toContainText('Kingston');
});

test('a virtual server has one stick without module data', async ({ page }) => {
  await page.goto('/server/resource-usage#ram');
  await expect(page.locator('#ram_sticks svg.rs:not(.rs-e)')).toHaveCount(1);
  await expect(page.locator('#ram_modules')).toBeHidden();
  await expect(page.locator('#ram_slots')).toBeHidden();
});

test('one disk without health data keeps the big drawing', async ({ page }) => {
  await page.route('**/server/resource-usage/disks', r => r.fulfill({ json: { disks: [{ name: 'vda', type: '', size: 100 * 1024 ** 3, raid: '', root: true, used: 1, total: 2 }], health: {} } }));
  await page.goto('/server/resource-usage#disk');
  await expect(page.locator('#dk figure')).toHaveCount(0);
  await expect(page.locator('#dsw')).toBeVisible();
  await expect(page.locator('#disk_health')).toBeHidden();
  await page.locator('#dk svg[role=img]:visible').hover();
  await expect(page.locator('#chart-tooltip')).toContainText('100 GB');
});

test('the processor drawing has a square for every thread', async ({ page }) => {
  await page.goto('/server/resource-usage');
  const [info, load] = await Promise.all(['/server/resource-usage/cpu', '/json/cpu'].map(async u => (await page.request.get(u)).json()));
  const threads = Object.keys(load).length;
  expect(info.threads).toHaveLength(threads);
  await expect(page.locator('#cpu_chips [data-t]')).toHaveCount(threads);
  await expect(page.locator('#cpu_threads b')).toHaveText(String(threads));
  await expect(page.locator('#cpu_cores b')).toHaveText(String(new Set(info.threads.map((t: any) => t.core)).size));
  await expect(page.locator('#cpu_total')).toHaveText(/^\d+(\.\d)?%$/);
});
