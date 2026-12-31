import { test, expect, type Browser, type Page, type TestInfo } from '@playwright/test';
import {
  changeOpenpanelSettings, createUser, deleteUser, loginAsUser, restoreOpenpanelSettings, snapshotOpenpanelSettings,
  waitForPanelReload, withAdminPage, type Snapshot,
} from '../op-settings';

// the setup a new account sees over its dashboard in the user panel. Only a new account gets it, so one is made here
// and deleted after. The choices are really saved: PHP, webserver, firewall, IP blocker and the theme.

test.describe.configure({ mode: 'serial', timeout: 300_000 });
test.use({ actionTimeout: 20_000 });

const ID = Date.now() % 100000;
const ACCOUNT = `pwwiz${ID}`;
const BRAND = `Example Hosting ${ID}`;
let before: Snapshot | null = null;
let made = false;
let user: Page;
let errors: string[] = [];
let sent: string[] = [];

const box = () => user.getByRole('dialog', { name: "Let's set up your account" });
const title = () => box().locator('.ob-title');
const steps = () => box().locator('.ob-steps button');
const step = (name: string) => box().locator('.ob-steps').getByRole('button', { name: new RegExp(`^${name}`) });
const done = (name: string) => expect(step(name)).toHaveClass(/is-done/);
const next = async () => {
  await box().locator('.ob-next').click();
  await expect(box().locator('.ob-next')).toBeEnabled({ timeout: 90_000 });
};

// opens the dashboard again, answers of the server the wizard asks for on opening are in before the first click
async function reopen() {
  await user.goto('/dashboard');
  await user.waitForLoadState('networkidle').catch(() => {});
  await expect(box()).toBeVisible();
  sent = [];
}

async function asUser(browser: Browser, testInfo: TestInfo) {
  await user?.context().close().catch(() => {});
  user = await loginAsUser(browser, testInfo, ACCOUNT);
  user.setDefaultTimeout(20_000);
  errors = [];
  user.on('pageerror', (e) => errors.push(e.message));
  user.on('request', (r) => { if (r.method() === 'POST') sent.push(new URL(r.url()).pathname); });
}

test.beforeAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(480_000);
  await withAdminPage(browser, testInfo, async (page) => {
    before = await snapshotOpenpanelSettings(page);
    await changeOpenpanelSettings(page, { brand_name: '', logo: '', logo_dark: '', onboarding: true, allow_user_theme: 'yes' });
    await waitForPanelReload(page);
    // the plan with every feature has every step
    const plans = (await (await page.request.get('/plans?output=json')).json()).plans || [];
    const plan = plans.find((p: { feature_set: string }) => p.feature_set === 'default') || plans[0];
    made = true;
    await createUser(page, ACCOUNT, undefined, plan?.name);
  });
  await asUser(browser, testInfo);
});

test.afterAll(async ({ browser }, testInfo) => {
  testInfo.setTimeout(300_000);
  await user?.context().close().catch(() => {});
  await withAdminPage(browser, testInfo, async (page) => {
    if (before) await restoreOpenpanelSettings(page, before);
    if (made) await deleteUser(page, ACCOUNT);
  });
});

test('a new account starts on the first step, with the panel\'s own logo', async () => {
  await reopen();
  await expect(title()).toHaveText('Pick a look');
  await expect(box().locator('.ob-brand')).toHaveText('OpenPanel');
  await expect(box().locator('.ob-brand svg')).toBeVisible();
  expect(await steps().count()).toBeGreaterThan(2);
  await expect(step('Finish')).toBeVisible();
});

test('the themes don\'t list the same look twice', async () => {
  const names = await box().locator('.ob-themes button span > span').allTextContents();
  expect(names).toContain('Default');
  expect(names).not.toContain('Bootstrap');
  expect(new Set(names).size).toBe(names.length);
  await expect(box().getByRole('radio', { name: 'Default' })).toHaveAttribute('aria-checked', 'true');
});

test('every step has the same size and fits, on a computer and on a phone', async () => {
  for (const size of [{ width: 1366, height: 768 }, { width: 390, height: 800 }]) {
    await user.setViewportSize(size);
    // the box grows to the new size in a moment
    await user.waitForTimeout(800);
    const sizes = new Set<string>();
    for (let i = 0; i < await steps().count(); i++) {
      await steps().nth(i).evaluate((b: HTMLElement) => b.click());
      await expect(steps().nth(i)).toHaveAttribute('aria-current', 'step');
      const r = await box().evaluate((b: HTMLElement) => ({
        size: `${b.offsetWidth}x${b.offsetHeight}`,
        wide: b.scrollWidth > b.clientWidth || (b.querySelector('.ob-body') as HTMLElement).scrollWidth > (b.querySelector('.ob-body') as HTMLElement).clientWidth,
      }));
      sizes.add(r.size);
      expect(r.wide, `step ${i + 1} at ${size.width} is too wide`).toBe(false);
    }
    expect([...sizes], `sizes at ${size.width}`).toHaveLength(1);
  }
  await user.setViewportSize({ width: 1366, height: 768 });
  expect(errors).toEqual([]);
});

test('Continue without a change saves nothing, Skip leaves the step open', async () => {
  await reopen();
  const count = await steps().count();
  await box().getByRole('button', { name: 'Skip' }).click();
  await expect(steps().nth(0)).not.toHaveClass(/is-done/);
  for (let i = 1; i < count - 1; i++) {
    await next();
    await expect(steps().nth(i)).toHaveClass(/is-done/);
  }
  await expect(title()).toHaveText("You're all set!");
  expect(sent.filter((p) => !p.startsWith('/json'))).toEqual([]);
});

test('Escape closes it only for now and Tab stays inside', async () => {
  await reopen();
  for (let i = 0; i < 25; i++) {
    await user.keyboard.press('Tab');
    expect(await user.evaluate(() => !!document.activeElement?.closest('.ob-box')), `Tab ${i + 1}`).toBe(true);
  }
  await user.keyboard.press('Escape');
  await expect(box()).toBeHidden();
  await reopen();
});

test('a picked theme is saved and shown behind the setup', async () => {
  const other = box().locator('.ob-themes button[aria-checked="false"]').first();
  test.skip(!(await other.count()), 'only one theme is installed');
  const name = (await other.locator('span > span').textContent())!.trim();
  await other.click();
  await expect(user.locator('.ob-live.is-on')).toBeAttached({ timeout: 30_000 });
  await user.goto('/dashboard?preview=1');
  await expect(box()).toBeHidden();
  await user.goto('/dashboard');
  await expect(box().getByRole('radio', { name })).toHaveAttribute('aria-checked', 'true');
  await box().getByRole('radio', { name: 'Default' }).click();
  await expect(user.locator('.ob-live.is-on')).toBeAttached({ timeout: 30_000 });
  await reopen();
  await expect(box().getByRole('radio', { name: 'Default' })).toHaveAttribute('aria-checked', 'true');
});

test('another PHP version becomes the default one, and back', async () => {
  test.skip(!(await step('PHP').count()), 'the plan has no PHP step');
  await step('PHP').click();
  const select = box().locator('#onb_php');
  test.skip(!(await select.count()), 'this webserver has one PHP version');
  await expect(select).not.toHaveValue('');
  const first = await select.inputValue();
  const other = (await select.locator('option').evaluateAll((o) => (o as HTMLOptionElement[]).map((x) => x.value))).find((v) => v && v !== first)!;
  for (const version of [other, first]) {
    await step('PHP').click();
    await select.selectOption(version);
    await next();
    await done('PHP');
    const now = await (await user.request.get('/php/default?output=json')).json();
    expect(now.version).toBe(version);
  }
});

test('another webserver is really used, and back', async () => {
  test.skip(!(await step('Webserver').count()), 'the plan can\'t change the webserver');
  const current = async () => (await (await user.request.get('/containers/webserver?output=json&available=1')).json()).current as string;
  const first = await current();
  const other = first === 'nginx' ? 'apache' : 'nginx';
  for (const ws of [other, first]) {
    await step('Webserver').click();
    const card = box().locator(`input[name="onb_webserver"][value="${ws}"]`);
    test.skip(!(await card.count()), `${ws} is not offered`);
    await card.check({ force: true });
    await next();
    await expect(box().locator('.ob-error')).toHaveCount(0);
    await done('Webserver');
    expect(await current()).toBe(ws);
  }
});

test('firewall and IP blocker are saved from the Security step', async () => {
  test.skip(!(await step('Security').count()), 'the plan has no Security step');
  await step('Security').click();
  const waf = box().locator('.ob-body').locator('.op-pick-card, button').filter({ hasText: 'Web application firewall' }).first();
  if (await waf.count()) {
    const enabled = async () => (await (await user.request.get('/waf/account?output=json')).json()).enabled as boolean;
    const was = await enabled();
    for (const on of [!was, was]) {
      await waf.click();
      await box().locator(`input[name="onb_waf"][value="${on ? 'enabled' : 'disabled'}"]`).check({ force: true });
      await next();
      await expect(box().locator('.ob-error')).toHaveCount(0);
      expect(await enabled()).toBe(on);
    }
  }
  const blocker = box().locator('.ob-body').locator('.op-pick-card, button').filter({ hasText: 'IP blocker' }).first();
  if (await blocker.count()) {
    const list = async () => (await user.request.get('/security/ip-blocker?output=json')).json();
    await blocker.click();
    await box().locator('.ob-area').fill('203.0.113.9\n198.51.100.0/24');
    await next();
    await done('Security');
    expect(await list()).toEqual(['203.0.113.9', '198.51.100.0/24']);
    await blocker.click();
    await box().locator('.ob-area').fill('');
    await next();
    await expect.poll(async () => ((await list()) || []).length).toBe(0);
  }
});

test('the server\'s error is shown and the step isn\'t ticked', async () => {
  await reopen();
  test.skip(!(await step('Webserver').count()), 'the plan can\'t change the webserver');
  await user.route('**/containers/webserver?output=json', (r) => r.request().method() === 'POST'
    ? r.fulfill({ status: 500, json: { error: 'The server is busy, try again.' } }) : r.continue());
  await step('Webserver').click();
  const cards = box().locator('input[name="onb_webserver"]:not(:checked)');
  await cards.first().check({ force: true });
  await next();
  await expect(box().getByRole('alert')).toHaveText('The server is busy, try again.');
  await expect(step('Webserver')).not.toHaveClass(/is-done/);
  await user.unroute('**/containers/webserver?output=json');
});

test('a brand name and then a logo replace the panel\'s own everywhere', async ({ browser }, testInfo) => {
  const setup = async (values: Record<string, string>) => {
    await withAdminPage(browser, testInfo, async (page) => {
      await changeOpenpanelSettings(page, values);
      await waitForPanelReload(page);
    });
    await expect(async () => { await reopen(); }).toPass({ timeout: 60_000 });
  };
  await setup({ brand_name: BRAND });
  await expect(box().locator('.ob-brand')).toHaveText(BRAND);
  await expect(box().locator('.ob-brand svg')).toHaveCount(0);
  await expect(user.locator('#logo_openpanel_icon')).toHaveCount(0);
  await expect(user.locator('#logo_brand_name')).toHaveText(BRAND);
  for (let i = 0; i < await steps().count(); i++) {
    await steps().nth(i).click();
    await expect(box(), `step ${i + 1}`).not.toContainText('OpenPanel');
  }

  // an svg without a width and height, the menu used to show nothing for it
  const logo = 'https://example.com/pw-logo.svg';
  await user.route(logo, (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 40"><rect width="160" height="40"/></svg>' }));
  await setup({ logo });
  const inBox = box().locator('.ob-brand img');
  await expect(inBox).toHaveAttribute('src', logo);
  await expect(box().locator('.ob-brand span')).toHaveCount(0);
  for (const img of [inBox, user.locator('#logo_section img#logo_image')]) {
    await expect.poll(async () => (await img.boundingBox())?.width || 0).toBeGreaterThan(40);
    expect((await img.boundingBox())!.height).toBeGreaterThan(15);
  }
});

test('the last step opens a page and the setup doesn\'t come back', async () => {
  await reopen();
  await step('Finish').click();
  await box().locator('.ob-body').locator('.op-pick-card, button').filter({ hasText: 'Add a domain' }).first().click();
  await expect(user).toHaveURL(/\/domains\/new/);
  await user.goto('/dashboard');
  await expect(user.locator('#logo_section')).toBeVisible();
  await expect(box()).toBeHidden();
  expect(errors).toEqual([]);
});
