import { test, expect, type Page } from '@playwright/test';
import { openUserPanel, openUserPanelLoggedOut, userPanelOrigin, withAdminPage } from '../op-settings';

// Settings > Locales: the default changes the login page language, installed locales are offered
// to users on Account > Language and deleted ones disappear from it, everything goes back at the end

const rows = (page: Page) => page.locator('#tour-locales-table tbody tr:not([data-cluster-node])');
const row = (page: Page, locale: string) => rows(page).filter({ has: page.locator(`input[value="${locale}"]`) });
const base = (locale: string) => locale.split('-')[0];
let originalDefault = '';
let origin = '';

type Locale = { locale: string; installed: boolean; is_default: boolean; update_available: boolean };

async function localesJSON(page: Page): Promise<{ default_locale: string; translations: Locale[] }> {
  return (await page.request.get('/settings/locales?output=json')).json();
}

// the full code of the default row, setDefault needs it
async function defaultLocale(page: Page): Promise<string> {
  const d = await localesJSON(page);
  return d.translations.find(t => t.is_default)?.locale ?? '';
}

async function setDefault(page: Page, locale: string) {
  await page.goto('/settings/locales');
  await row(page, locale).getByRole('button', { name: 'Set as default' }).click();
  await expect(page.getByText(`Default locale set to '${base(locale)}'.`)).toBeVisible({ timeout: 30_000 });
}

async function install(page: Page, locale: string) {
  await row(page, locale).getByRole('button', { name: 'Install' }).click();
  await expect(page.getByText(`Locale '${locale}' installed successfully.`)).toBeVisible({ timeout: 300_000 });
}

async function remove(page: Page, locale: string) {
  await row(page, locale).getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText(`Locale '${locale}' deleted.`)).toBeVisible({ timeout: 60_000 });
}

async function userLanguages(browser: any, testInfo: any): Promise<string[]> {
  const user = await openUserPanel(browser, testInfo);
  origin = userPanelOrigin(user);
  await user.goto('/account/language');
  const codes = await user.locator('button[name="locale"]').evaluateAll(b => b.map(x => (x as HTMLButtonElement).value));
  await user.context().close();
  return codes;
}

test.beforeAll(async ({ browser }, testInfo) => {
  await withAdminPage(browser, testInfo, async page => { originalDefault = await defaultLocale(page); });
});

test.afterAll(async ({ browser }, testInfo) => {
  if (!originalDefault) return;
  await withAdminPage(browser, testInfo, async page => {
    if (await defaultLocale(page) !== originalDefault) await setDefault(page, originalDefault);
  });
});

test('the default locale is the login page language', async ({ page, browser }, testInfo) => {
  test.setTimeout(600_000);
  const german = (await localesJSON(page)).translations.find(t => t.locale.startsWith('de-'))!;
  test.skip(german.is_default, 'German is already the default');
  const de = german.locale;
  await page.goto('/settings/locales');
  // a new server only has English
  if (!german.installed) await install(page, de);

  await setDefault(page, de);
  if (!origin) await userLanguages(browser, testInfo);
  // the panel's cached default is dropped on save, no restart
  // a browser language with no translation, so the server default decides
  const login = await openUserPanelLoggedOut(browser, origin, 'xx-XX');
  await expect(async () => {
    await login.reload();
    await expect(login.getByText('Benutzername')).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });

  test.skip(!originalDefault, 'no default locale to go back to');
  await setDefault(page, originalDefault);
  await expect(async () => {
    await login.reload();
    await expect(login.getByText('Username')).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await login.context().close();
  if (!german.installed) await remove(page, de);
});

test('an installed locale is offered to users and gone after delete', async ({ page, browser }, testInfo) => {
  test.setTimeout(420_000);
  await page.goto('/settings/locales');
  const installable = rows(page).filter({ has: page.getByRole('button', { name: 'Install' }) });
  test.skip(await installable.count() === 0, 'every locale is already installed');
  const locale = (await installable.first().locator('input[name="locale"]').getAttribute('value'))!;

  await install(page, locale);
  await expect(row(page, locale).getByRole('button', { name: 'Delete' })).toBeVisible();
  // the panel starts again with the new list, that takes a few seconds
  await expect(async () => expect(await userLanguages(browser, testInfo)).toContain(base(locale))).toPass({ timeout: 90_000 });

  await remove(page, locale);
  await expect(row(page, locale).getByRole('button', { name: 'Install' })).toBeVisible();
  await expect(async () => expect(await userLanguages(browser, testInfo)).not.toContain(base(locale))).toPass({ timeout: 90_000 });
});

test('an outdated locale is updated', async ({ page }) => {
  test.setTimeout(300_000);
  await page.goto('/settings/locales');
  const outdated = rows(page).filter({ has: page.getByRole('button', { name: 'Update' }) });
  test.skip(await outdated.count() === 0, 'every installed locale is up to date');
  const locale = (await outdated.first().locator('input[name="update"]').getAttribute('value'))!;
  await outdated.first().getByRole('button', { name: 'Update' }).click();
  await expect(page.getByRole('alert').filter({ hasText: new RegExp(locale) }).first()).toBeVisible({ timeout: 240_000 });
  await expect(row(page, locale).getByRole('button', { name: 'Update' })).toHaveCount(0);
});

test('search filters the locales table', async ({ page }) => {
  await page.goto('/settings/locales');
  const first = rows(page).first();
  const name = (await first.locator('td').nth(1).innerText()).trim();
  await page.locator('input[x-model="searchQuery"]').fill(name);
  await expect(rows(page).filter({ hasText: name }).first()).toBeVisible();
});
