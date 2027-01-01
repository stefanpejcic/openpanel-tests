import { test, expect, type Page } from '@playwright/test';
import https from 'https';
import http from 'http';

// the two sockets that run commands in the account's containers: only with a login, only from the panel's own pages, only in own containers

const BASE = new URL(process.env.BASE_URL!);

// the status of the upgrade request, 101 is an open socket; its first bytes come along to see if a command ran
function upgrade(path: string, headers: Record<string, string>): Promise<{ status: number; data: string }> {
  return new Promise((resolve, reject) => {
    const req = (BASE.protocol === 'https:' ? https : http).request({
      host: BASE.hostname, port: BASE.port || 443, path, rejectUnauthorized: false, timeout: 15_000,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers },
    });
    req.on('response', res => { res.resume(); resolve({ status: res.statusCode ?? 0, data: '' }); });
    req.on('upgrade', (_res, socket, head) => {
      let data = head.toString('latin1');
      socket.on('data', d => { data += d.toString('latin1'); });
      setTimeout(() => { socket.destroy(); resolve({ status: 101, data }); }, 4000);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    req.end();
  });
}
const cookies = async (page: Page) => (await page.context().cookies()).map(c => `${c.name}=${c.value}`).join('; ');

async function container(page: Page): Promise<string> {
  await page.goto('/containers/terminal');
  const names = await page.locator('option, a[href*="/containers/terminal/"]').evaluateAll(els => els.map(e => (e as HTMLOptionElement).value || (e.getAttribute('href') ?? '').split('/').pop() || ''));
  return names.find(n => n.startsWith('php-fpm')) ?? names.find(n => n && n !== 'terminal' && !n.startsWith('-')) ?? '';
}

test('the terminal opens for the account, and for nobody else', async ({ page }) => {
  const name = await container(page);
  test.skip(!name || !page.url().includes('/containers/terminal'), 'no running container or no terminal on this plan');
  const path = `/ws/containers/terminal/${name}`;
  const Cookie = await cookies(page);
  expect((await upgrade(path, { Cookie, Origin: BASE.origin })).status, 'the page itself').toBe(101);
  expect((await upgrade(path, { Origin: BASE.origin })).status, 'without a login').not.toBe(101);
  expect((await upgrade(path, { Cookie, Origin: 'https://example.com' })).status, 'from another website').not.toBe(101);
  for (const other of ['openpanel_mysql', 'caddy', 'openpanel', '..%2f..%2fopenpanel', '-h', 'a%3Bid']) {
    const r = await upgrade(`/ws/containers/terminal/${other}`, { Cookie, Origin: BASE.origin });
    expect(r.data, other).not.toMatch(/[#$] $/);
  }
});

test('running a cron job by hand needs the login and a page of the panel too', async ({ page }) => {
  await page.goto('/cronjobs');
  const Cookie = await cookies(page);
  const path = '/ws/cronjobs/run?' + new URLSearchParams({ name: 'nope', job: 'nope', container: 'openpanel_mysql', command: 'id' });
  expect((await upgrade(path, { Origin: BASE.origin })).status, 'without a login').not.toBe(101);
  expect((await upgrade(path, { Cookie, Origin: 'https://example.com' })).status, 'from another website').not.toBe(101);
  const r = await upgrade(path, { Cookie, Origin: BASE.origin });
  expect(r.data, 'a command that is no job of the account').not.toContain('uid=');
});

test('a webhook with a wrong token is a 404 and says nothing about the account', async ({ page }) => {
  const user = process.env.PANEL_USERNAME!;
  const mine = await page.request.post(`/git-webhook/${user}/wrong-token`, { data: {} });
  const none = await page.request.post('/git-webhook/no-such-user/wrong-token', { data: {} });
  expect(mine.status()).toBe(404);
  expect(none.status()).toBe(404);
  expect(await mine.text()).toBe(await none.text());
});
