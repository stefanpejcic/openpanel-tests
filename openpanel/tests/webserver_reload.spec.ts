import { test, expect } from '@playwright/test';
import { ensureDomains } from '../helpers';
import { apiClient, runId, trashItems, writeFile } from './lib/panel';

const DOMAIN = 'extras.tests.openpanel.org';
const SLOW_SECONDS = 25;

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
});

// Apache had room for one process only: a reload waited for the slowest running request and every website of the account
// hung until then, waf and moodle failed on it whenever another spec reloaded the webserver at the wrong moment
test('websites answer after a reload while a slow request is running', async ({ page }) => {
  test.setTimeout(3 * 60_000);
  const slow = `reload-slow-${runId()}.php`;
  const fast = `reload-fast-${runId()}.txt`;
  await writeFile(page, `${DOMAIN}/${slow}`, `<?php sleep(${SLOW_SECONDS}); echo "slow done";`);
  await writeFile(page, `${DOMAIN}/${fast}`, 'fast');

  const api = await apiClient();
  try {
    const fastUrl = `https://${DOMAIN}/${fast}`;
    // php and the webserver may still be starting
    await expect.poll(async () => (await page.request.get(fastUrl, { failOnStatusCode: false, timeout: 10_000 }).catch(() => null))?.status(), { timeout: 60_000 }).toBe(200);

    const conf = await (await api.get('/api/webserver-conf')).json();
    let slowDone = false;
    const slowRequest = page.request.get(`https://${DOMAIN}/${slow}`, { timeout: 90_000 }).then(async r => {
      slowDone = true;
      return r.text();
    });
    slowRequest.catch(() => {}); // reported below
    await page.waitForTimeout(2000);

    // the same content, saving it reloads the webserver
    const put = await api.put('/api/webserver-conf', { data: { content: conf.content }, timeout: 60_000 });
    expect(put.status(), await put.text()).toBe(200);
    expect((await put.json()).reloaded).toBe(true);

    const res = await page.request.get(fastUrl, { timeout: 10_000 });
    expect(await res.text()).toContain('fast');
    expect(slowDone, 'the slow request has to be still running, or this proves nothing').toBe(false);
    expect(await slowRequest, 'a reload must not cut a running request').toContain('slow done');
  } finally {
    await api.dispose();
    await trashItems(page, DOMAIN, [{ name: slow }, { name: fast }]);
  }
});
