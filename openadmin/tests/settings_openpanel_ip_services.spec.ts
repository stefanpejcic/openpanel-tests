import { test, expect, type Page } from '@playwright/test';
import {
  type Snapshot, snapshotOpenpanelSettings, restoreOpenpanelSettings, setOpenpanelFields,
  changeOpenpanelSettings, waitForPanelReload, withAdminPage,
} from '../op-settings';

// Settings > OpenPanel > Integrations: the services that tell the public IP of the server and the country of an IP

test.describe.configure({ mode: 'serial', timeout: 120_000 });
const OUR_IP = 'https://ip.openpanel.com';
const OUR_COUNTRY = 'https://ip.openpanel.com/countrycode/';
// .invalid never resolves, so the lookup has to go on to the next service
const DEAD = 'https://lookup.invalid/';
let original: Snapshot;

const value = async (page: Page, name: string) => {
  await page.goto('/settings/open-panel');
  return page.locator(`#${name}`).inputValue();
};
const serverCountry = async (page: Page) => {
  const r = await page.request.get('/settings/open-panel/country');
  expect(r.status()).toBe(200);
  return (await r.json()).country as string;
};

test.beforeAll(async ({ browser }, testInfo) => {
  await withAdminPage(browser, testInfo, async page => { original = await snapshotOpenpanelSettings(page); });
});

test.afterAll(async ({ browser }, testInfo) => {
  if (!original) return;
  await withAdminPage(browser, testInfo, async page => {
    await restoreOpenpanelSettings(page, original);
    await waitForPanelReload(page);
  });
});

test('our services answer in the format OpenPanel reads', async ({ request }) => {
  const ip = (await (await request.get(OUR_IP)).text()).trim();
  expect(ip).toMatch(/^[0-9a-f.:]+$/i);
  const own = await (await request.get(OUR_COUNTRY)).json();
  expect(own.ip).toBe(ip);
  expect(own.country).toMatch(/^[A-Z]{2}$/);
  for (const [address, country] of [['8.8.8.8', 'US'], ['2a01:4f8::1', 'DE']]) {
    expect(await (await request.get(OUR_COUNTRY + address)).json()).toEqual({ ip: address, country });
  }
  for (const bad of ['10.0.0.1', 'abc']) expect((await request.get(OUR_COUNTRY + bad)).status(), bad).toBe(404);
});

test('both fields show the default and link to the guide', async ({ page }) => {
  await page.goto('/settings/open-panel');
  for (const [name, placeholder] of [['public_ip_url', OUR_IP], ['country_url', OUR_COUNTRY]]) {
    const field = page.locator(`#${name}`);
    await expect(field).toBeVisible();
    await expect(field).toHaveAttribute('placeholder', placeholder);
    await expect(field.locator('xpath=ancestor::li[1]').getByRole('link', { name: 'How to' }))
      .toHaveAttribute('href', /selfhosted-ip-and-country-api/);
  }
});

test('an address without http is refused and the old value stays', async ({ page }) => {
  await changeOpenpanelSettings(page, { public_ip_url: 'https://ip.example.com/', country_url: 'https://geo.example.com/' });
  await page.goto('/settings/open-panel');
  await setOpenpanelFields(page, { public_ip_url: 'ip.example.com', country_url: 'ftp://example.com' });
  await page.locator('#tour-save-openpanel-btn').click();
  await expect(page.getByText(/must be a full address.*public_ip_url/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/must be a full address.*country_url/)).toBeVisible();
  expect(await value(page, 'public_ip_url')).toBe('https://ip.example.com/');
  expect(await value(page, 'country_url')).toBe('https://geo.example.com/');
});

test('own services are saved, and the country is still found when they do not answer', async ({ page }) => {
  await changeOpenpanelSettings(page, { public_ip_url: DEAD, country_url: `${DEAD}{ip}/country` });
  expect(await value(page, 'public_ip_url')).toBe(DEAD);
  expect(await value(page, 'country_url')).toBe(`${DEAD}{ip}/country`);
  await waitForPanelReload(page);
  expect(await serverCountry(page)).toMatch(/^[A-Z]{2}$/);
});

test('empty fields are allowed and mean our services', async ({ page }) => {
  await changeOpenpanelSettings(page, { public_ip_url: '', country_url: '' });
  expect(await value(page, 'public_ip_url')).toBe('');
  expect(await value(page, 'country_url')).toBe('');
  expect(await serverCountry(page)).toMatch(/^[A-Z]{2}$/);
});
