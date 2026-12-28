import { test, expect, type Page } from '@playwright/test';
import { apiClient, makeFolder, panelFetch, runId, trashItems, writeFile } from '../lib/panel';
import { hasDomain, withLock } from '../../helpers';

// .onion domains the way a user goes through it: enter .onion, get the address, open the website over the real Tor
// network from the account's own tor container, delete it. New in 2.1.2, skipped on older panels.
// serial: adding and deleting a domain restarts the webserver

const FOLDER = `onion-${runId()}`;
const DOCROOT = `/var/www/html/${FOLDER}`;
const MARKER = `served over tor ${runId()}`;
const V3 = /\b[a-z2-7]{56}\.onion\b/;

// both are given to the same folder, the second one is added over the API
let first = '';
let second = '';

test.describe.configure({ mode: 'serial' });

test.beforeEach(async ({ page }) => {
  await page.goto('/domains/new');
  test.skip(!(await page.locator('#onion-info').count()), 'this panel can not make .onion addresses yet');
});

const removeDomain = (page: Page, domain: string) => panelFetch(page, 'POST', '/domains/delete', { domain_url: domain }, { form: true });

// everything the account has, also when a test above failed halfway
test.afterAll(async ({ browser }, testInfo) => {
  const page = await browser.newPage({ baseURL: testInfo.project.use.baseURL, storageState: testInfo.project.use.storageState as string, ignoreHTTPSErrors: true });
  try {
    await withLock('domains', async () => {
      for (const d of [first, second]) if (d && (await hasDomain(page, d))) await removeDomain(page, d);
    });
    await page.goto('/files');
    if (await page.locator(`#filemanager_table tbody tr[data-file="${FOLDER}"]`).count()) {
      await trashItems(page, '', [{ name: FOLDER, type: 'directory' }]);
    }
  } finally {
    await page.close();
  }
});

async function torRunning(page: Page): Promise<boolean> {
  await page.goto('/containers/terminal');
  return (await page.locator('select#service-select option[value="tor"]:not([disabled])').count()) > 0;
}

// the check from the docs: Containers > Terminal, select tor, torsocks wget
async function openOverTor(page: Page, address: string) {
  await page.goto('/containers/terminal/tor');
  const output = page.locator('.xterm-rows');
  await expect(output).toContainText(/[#$]\s*$/, { timeout: 30_000 });
  const input = page.getByRole('textbox', { name: 'Terminal input' });
  // a new address takes a while until the Tor network knows it
  await expect(async () => {
    await output.locator('> div').first().click();
    await input.press('Control+c');
    await input.fill(`torsocks wget -T 40 -qO- http://${address}/`);
    await input.press('Enter');
    await expect(output).toContainText(MARKER, { timeout: 45_000 });
  }).toPass({ timeout: 6 * 60_000 });
}

test('.onion makes a new Tor address', async ({ page }) => {
  // can wait for the domains lock
  test.setTimeout(20 * 60_000);
  await makeFolder(page, '', FOLDER);
  await writeFile(page, `${FOLDER}/index.html`, `<h1>${MARKER}</h1>`);

  await withLock('domains', async () => {
    await page.goto('/domains/new');
    await page.getByRole('textbox', { name: 'Domain*' }).fill('.onion');
    await page.locator('input[name="docroot"]').fill(DOCROOT);
    await page.getByRole('button', { name: 'Add Domain' }).click();
    // nobody knows the address yet, so it has to stay on the page
    await expect(page.locator('#punycode-info')).toContainText(V3, { timeout: 120_000 });
    first = (await page.locator('#punycode-info').textContent())!.match(V3)![0];
  });
  console.log(`new address: ${first}`);
  expect(await hasDomain(page, first)).toBe(true);
});

test('Tor starts in the account and connects', async ({ page }) => {
  test.setTimeout(6 * 60_000);
  test.skip(!first, 'no address was made');
  await expect.poll(() => torRunning(page), { timeout: 3 * 60_000, intervals: [5000] }).toBe(true);
  await expect(async () => {
    await page.goto('/containers/logs?container=tor&lines=200');
    await expect(page.locator('#log-content')).toContainText('Bootstrapped 100%', { timeout: 5000 });
  }).toPass({ timeout: 2 * 60_000, intervals: [5000] });
});

test('the website opens over Tor', async ({ page }) => {
  test.setTimeout(8 * 60_000);
  test.skip(!first, 'no address was made');
  await openOverTor(page, first);
});

test('addresses Tor would not serve are refused', async ({ page }) => {
  test.skip(!first, 'no address was made');
  const api = await apiClient();
  try {
    // an old 16 letter one, and a real one with a changed letter so its checksum is wrong
    const typo = (first[0] === 'a' ? 'b' : 'a') + first.slice(1);
    for (const domain of ['expyuzz4wqqyqhjn.onion', typo]) {
      const res = await api.post('/api/domains', { data: { domain, docroot: DOCROOT } });
      expect(res.ok(), `${domain}: ${await res.text()}`).toBe(false);
      expect(await hasDomain(page, domain)).toBe(false);
    }
  } finally {
    await api.dispose();
  }
});

test('a second address from the API opens too', async ({ page }) => {
  test.setTimeout(25 * 60_000);
  test.skip(!first, 'no address was made');
  const api = await apiClient();
  try {
    await withLock('domains', async () => {
      const res = await api.post('/api/domains', { data: { domain: '.onion', docroot: DOCROOT }, timeout: 180_000 });
      const text = await res.text();
      expect(res.ok(), text).toBe(true);
      second = JSON.parse(text).domain ?? '';
    });
  } finally {
    await api.dispose();
  }
  expect(second).toMatch(V3);
  expect(second).not.toBe(first);
  expect(await hasDomain(page, second)).toBe(true);
  await expect.poll(() => torRunning(page), { timeout: 3 * 60_000, intervals: [5000] }).toBe(true);
  await openOverTor(page, second);
});

test('deleting one address keeps the other, Tor stops with the last', async ({ page }) => {
  test.setTimeout(25 * 60_000);
  test.skip(!first || !second, 'needs both addresses');
  await withLock('domains', () => removeDomain(page, first));
  expect(await hasDomain(page, first)).toBe(false);
  expect(await hasDomain(page, second)).toBe(true);
  await expect.poll(() => torRunning(page), { timeout: 3 * 60_000, intervals: [5000] }).toBe(true);
  // it used to delete the keys of every .onion domain of the account
  await openOverTor(page, second);

  await withLock('domains', () => removeDomain(page, second));
  expect(await hasDomain(page, second)).toBe(false);
  await expect.poll(() => torRunning(page), { timeout: 2 * 60_000, intervals: [5000] }).toBe(false);
});
