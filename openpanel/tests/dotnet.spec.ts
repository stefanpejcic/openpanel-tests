import { test, expect, type Page } from '@playwright/test';
import { appBackupTests } from './lib/apps';
import { openSiteTab } from '../site-tabs';
import { ensureDomains, expectInstallSuccess } from '../helpers';
import { panelFetch, waitForSite, writeFile } from './lib/panel';

const DOMAIN = 'dotnet.tests.openpanel.org';
const APP_NAME = 'dotnetaplikacija';
const EXPECTED = /Hello World from \.NET/;

const PROGRAM = `var app = WebApplication.CreateBuilder(args).Build();
app.MapGet("/", () => "Hello World from .NET " + Environment.Version);
app.Run("http://0.0.0.0:8080");
`;

// the editor doesn't create .cs and .csproj files, so write a txt and rename it
async function writeSource(page: Page, name: string, content: string) {
  const tmp = `${name}.txt`;
  await writeFile(page, `${DOMAIN}/${tmp}`, content);
  // left over from an earlier run
  const q = new URLSearchParams({ path_param: DOMAIN, mode: 'permanent', filename: name, item_type: 'file' });
  await panelFetch(page, 'DELETE', `/file-manager/delete?${q}`);
  const r = await panelFetch(page, 'POST', '/file-manager/rename', { old_name: tmp, new_name: name, path_param: DOMAIN }, { form: true });
  expect(r.status, r.text).toBe(200);
  await page.goto(`/files/${DOMAIN}`);
  await expect(page.locator(`#filemanager_table tbody tr[data-file="${name}"]`)).toBeVisible();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
});

test.describe('.NET autoinstaller', () => {

  test('1. install app', async ({ page }) => {
    test.setTimeout(12 * 60_000);
    const res = await page.goto('/dotnet/install');
    test.skip(!res?.ok() || !page.url().includes('/dotnet/install'), '.NET is not on this plan');

    // the project has to target the sdk version that's offered
    await expect.poll(() => page.locator('#version option').count(), { timeout: 30_000 }).toBeGreaterThan(0);
    const version = await page.locator('#version').inputValue();
    const channel = version.match(/^\d+\.0/)?.[0];
    expect(channel, `version ${version}`).toBeTruthy();
    await writeSource(page, 'App.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net${channel}</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
</Project>
`);
    await writeSource(page, 'Program.cs', PROGRAM);

    await page.goto('/dotnet/install');
    await expect.poll(() => page.locator('#version option').count(), { timeout: 30_000 }).toBeGreaterThan(0);
    await page.locator('#version').selectOption(version);
    await page.locator('#service_name').fill(APP_NAME);
    await page.locator('#port').fill('8080');
    await page.locator('#domain_id').selectOption({ label: DOMAIN });
    // dotnet publish writes the dll here
    await page.locator('#startup_file').fill(`/var/www/html/${DOMAIN}/out/App.dll`);
    await page.locator('#requirements').check();
    await page.locator('#installButton').click();

    await expect(page.getByText(/setup completed/i).and(page.locator(':not(pre)'))).toBeVisible({ timeout: 10 * 60_000 });
    await expectInstallSuccess(page);
  });

  test('2. verify app appears on /sites', async ({ page }) => {
    await page.goto('/sites');
    const row = page.getByRole('row').filter({ hasText: DOMAIN });
    await expect(row).toBeVisible();
    await row.getByRole('link', { name: 'Manage', exact: true }).click();
    await expect(page).toHaveURL(`/website?domain=${DOMAIN}`);
  });

  test('3. verify app is responding', async ({ page }) => {
    test.setTimeout(6 * 60_000);
    await waitForSite(page, `https://${DOMAIN}/`, EXPECTED, 5 * 60_000);
  });

  test('4. app logs', async ({ page }) => {
    const res = await page.request.get(`/pm2/logs/${APP_NAME}`);
    expect(res.status()).toBe(200);
    expect((await res.text()).trim().length).toBeGreaterThan(0);
  });

  appBackupTests({ service: APP_NAME, domain: DOMAIN, responds: EXPECTED, file: 'Program.cs' });

  test('5. remove app', async ({ page }) => {
    // stopping and removing the app's containers takes longer than 30s on a busy box
    test.setTimeout(90_000);
    await page.goto(`/website?domain=${DOMAIN}`);
    await openSiteTab(page, 'remove');
    await page.getByRole('button', { name: 'Delete Application' }).click();
    await page.getByRole('button', { name: 'Confirm delete' }).click();
    await page.waitForURL('/sites', { timeout: 60_000 });
    await expect(page.getByRole('row').filter({ hasText: DOMAIN })).toHaveCount(0);
  });

});
