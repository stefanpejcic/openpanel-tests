import { test, expect } from '@playwright/test';
import { type Snapshot, snapshotOpenpanelSettings, restoreOpenpanelSettings, saveOpenpanelSettings, withAdminPage } from '../op-settings';

// Settings > OpenPanel > Branding: a logo is uploaded instead of linked, it's checked by its bytes
// and served sandboxed from /brand/, the original settings go back at the end

test.describe.configure({ mode: 'serial' });

// 1x1 transparent png
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
let original: Snapshot;

test.beforeAll(async ({ browser }, testInfo) => {
  await withAdminPage(browser, testInfo, async page => { original = await snapshotOpenpanelSettings(page); });
});

test.afterAll(async ({ browser }, testInfo) => {
  if (!original) return;
  await withAdminPage(browser, testInfo, page => restoreOpenpanelSettings(page, original));
});

test('a png logo is uploaded and served sandboxed', async ({ page }) => {
  await page.goto('/settings/open-panel');
  const card = page.locator('div[x-data]', { has: page.locator('input[name="logo_file"]') }).first();
  // with a logo url set the card starts on the url field
  const toUpload = card.getByRole('button', { name: 'Upload a new image' });
  if (await toUpload.isVisible()) await toUpload.click();
  await card.locator('input[name="logo_file"]').setInputFiles({ name: 'pw-logo.png', mimeType: 'image/png', buffer: PNG });
  await expect(card.getByText('pw-logo.png is uploaded when you save.')).toBeVisible();
  await saveOpenpanelSettings(page);

  await page.reload();
  const url = await page.locator('input[name="logo"]').inputValue();
  expect(url).toMatch(/^\/brand\/logo\.png\?v=[0-9a-f]{12}$/);
  const res = await page.request.get(url);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('image/png');
  expect(res.headers()['x-content-type-options']).toBe('nosniff');
  expect(res.headers()['content-security-policy']).toContain('sandbox');
  expect(Buffer.compare(await res.body(), PNG)).toBe(0);
});

test('a file that is not an image is refused whatever its name', async ({ page }) => {
  await page.goto('/settings/open-panel');
  const before = await page.locator('input[name="logo"]').inputValue();
  const card = page.locator('div[x-data]', { has: page.locator('input[name="logo_file"]') }).first();
  const toUpload = card.getByRole('button', { name: 'Upload a new image' });
  if (await toUpload.isVisible()) await toUpload.click();
  await card.locator('input[name="logo_file"]').setInputFiles({ name: 'evil.png', mimeType: 'image/png', buffer: Buffer.from('#!/bin/sh\necho pw\n') });
  await page.locator('#tour-save-openpanel-btn').click();
  await expect(page.getByText('Error: Logo not uploaded, only PNG, JPEG, WebP, GIF or SVG images can be uploaded.').first()).toBeVisible({ timeout: 30_000 });
  await page.goto('/settings/open-panel');
  await expect(page.locator('input[name="logo"]')).toHaveValue(before);
});

test('brand files outside logo and logo_dark are not served', async ({ page }) => {
  for (const f of ['favicon.png', 'logo.php', '..%2Fopenpanel.config', 'logo.png.bak']) {
    expect((await page.request.get(`/brand/${f}`)).status(), f).toBe(404);
  }
});
