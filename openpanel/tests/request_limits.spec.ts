import { test, expect, type Page } from '@playwright/test';
import https from 'https';
import { panelFetch } from './lib/panel';

// a request over the page's limit has to be answered before its body is read, so only the headers are sent here

async function announce(page: Page, path: string, bytes: number, headers: Record<string, string> = {}): Promise<{ status: number; location?: string; body: string }> {
  const cookies = await page.context().cookies();
  const url = new URL(path, process.env.BASE_URL);
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method: 'POST', rejectUnauthorized: false, timeout: 15_000,
      headers: { 'Content-Type': 'multipart/form-data; boundary=x', 'Content-Length': bytes, Referer: url.href, Cookie: cookies.map(c => `${c.name}=${c.value}`).join('; '), ...headers },
    }, res => {
      let body = '';
      res.on('data', d => { body += d; });
      res.on('end', () => { resolve({ status: res.statusCode!, location: res.headers.location, body }); req.destroy(); });
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'still waiting for the body' }); });
    req.on('error', reject);
    req.flushHeaders();
  });
}

const MB = 1024 * 1024;

test('pages refuse a request over their limit before it is sent', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/dashboard');
  for (const [path, bytes] of [['/server/waf', 11 * MB], ['/emails/import', 11 * MB], ['/mysql/import', 1200 * 1024 * MB], ['/postgresql/import', 1026 * MB], ['/file-manager/upload', 1200 * 1024 * MB]] as const) {
    const res = await announce(page, path, bytes);
    expect(res.status, `${path}: ${res.body}`).toBe(413);
    expect(JSON.parse(res.body).error).toMatch(/too big/);
  }
});

test('a request under the limit is let through', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/dashboard');
  // status 0 means the server waits for the body
  for (const [path, bytes] of [['/server/waf', 9 * MB], ['/mysql/import', 1020 * MB], ['/file-manager/upload', 20 * MB]] as const) {
    expect((await announce(page, path, bytes)).status, path).toBe(0);
  }
});

test('a plain form that is too big goes back to its page with a message', async ({ page }) => {
  await page.goto('/emails/import');
  const res = await announce(page, '/emails/import', 11 * MB, { 'Sec-Fetch-Mode': 'navigate', Referer: new URL('/emails/import', process.env.BASE_URL).href });
  expect(res.status).toBe(302);
  expect(res.location).toBe('/emails/import');
});

test('File Manager takes several files over 10 MB in one upload', async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.goto('/files');
  const token = await page.evaluate(() => (window as any).csrf_token ?? (0, eval)('csrf_token'));
  const names = ['limit-pw-1.bin', 'limit-pw-2.bin', 'limit-pw-3.bin'];
  const form = new FormData();
  form.append('csrf_token', token);
  form.append('path_param', '');
  for (const n of names) form.append('files', new File([new Uint8Array(12 * MB)], n));
  try {
    // no X-CSRF-Token header, so the check has to find the token in the 36 MB form
    const cookies = (await page.context().cookies()).map(c => `${c.name}=${c.value}`).join('; ');
    const res = await request.post('/file-manager/upload', { multipart: form, headers: { Accept: 'application/json', Referer: `${process.env.BASE_URL}/files`, Cookie: cookies } });
    expect(res.status(), await res.text()).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    await page.goto('/files');
    for (const n of names) await expect(page.locator(`#filemanager_table tbody tr[data-file="${n}"]`)).toBeVisible();
  } finally {
    // by name, never by selecting rows
    for (const n of names) await panelFetch(page, 'DELETE', `/file-manager/delete?${new URLSearchParams({ path_param: '', mode: 'permanent', filename: n, item_type: 'file' })}`);
  }
});
