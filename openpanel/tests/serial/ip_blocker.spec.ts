import { test, expect, Page } from '@playwright/test';
import { SERIAL_DOMAIN, confirmDialog, ensureDomains, withProjectPage } from '../../helpers';

const DOMAIN = SERIAL_DOMAIN;

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
});

// a failure halfway would leave the runner's IP blocked from every site of the account
test.afterAll(async ({ browser }, testInfo) => {
  await withProjectPage(browser, testInfo, async page => {
    await page.goto('/security/ip-blocker');
    if ((await page.locator('#blocked_ips').inputValue()).trim()) {
      await page.locator('#blocked_ips').clear();
      await page.click('#save-ips');
      await expect(page.getByText('All IP addresses have been successfully removed from blocklist and can now access websites')).toBeVisible();
    }
  });
});

test('IP Blocker', async ({ page, context }) => {

    // 1. get ip
    await page.goto('https://ip.openpanel.com/');
    const serverIP = (await page.textContent('body'))?.trim();
    console.log(`Testing with IP: ${serverIP}`);

    // 2. block ip
    await page.goto('/security/ip-blocker');
    await expect(page.getByText('CIDR')).toBeVisible();
    await page.locator('#blocked_ips').fill(serverIP);
    await page.click('#save-ips');
    // it's our own address, the page asks first
    await confirmDialog(page);
    await expect(page.getByText('IP addresses have been successfully added to blocklist and can no longer access websites')).toBeVisible();

    // 3. test
    await page.waitForTimeout(2000);
    await test.step('Verify website is blocked', async () => {
        await expect.poll(async () => {
            try {
                // page.goto can answer from the browser cache, the page has a Last-Modified and no Cache-Control
                const response = await page.request.get(`https://${DOMAIN}`, { timeout: 5000, failOnStatusCode: false });
                return response.status();
            } catch (e) {
                return 'blocked'; // Playwright throws if navigation is aborted/blocked
            }
        }, {
            message: 'Website should be blocked',
            intervals: [1000],
            // caddy validates and reloads in the background, a few seconds on a busy server
            timeout: 30000,
        }).not.toBe(200);
    });

    // 4. remove ip from the blocklist
    await page.goto('/security/ip-blocker');
    await page.locator('#blocked_ips').clear();
    await page.click('#save-ips');
    await expect(page.getByText('All IP addresses have been successfully removed from blocklist and can now access websites')).toBeVisible();

    // 5. test again
    await page.waitForTimeout(2000);
    await test.step('Verify website is accessible', async () => {
        await expect.poll(async () => {
            const response = await page.request.get(`https://${DOMAIN}`, { failOnStatusCode: false }).catch(() => null);
            return response?.status();
        }, {
            message: 'Website should be accessible',
            intervals: [1000],
            timeout: 30000,
        }).toBe(200);
    });

    console.log(`IP blocker is working for IP address ${serverIP}`);
});
