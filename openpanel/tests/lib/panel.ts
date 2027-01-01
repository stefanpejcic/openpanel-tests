import { expect, request, type APIRequestContext, type Page } from '@playwright/test';
import { panelAccount } from '../../helpers';

// shared bits for the specs in tests/, kept here since ../helpers.ts is for suite-wide setup

export type PanelReply = { status: number; url: string; redirected: boolean; text: string; json: any };

// fetch from inside the page so the session cookie and csrf token go along, like the panel's own js does it
export async function panelFetch(
  page: Page,
  method: string,
  url: string,
  body?: Record<string, string | string[]> | object,
  opts: { form?: boolean } = {},
): Promise<PanelReply> {
  if (page.url() === 'about:blank') await page.goto('/dashboard');
  return page.evaluate(async ({ method, url, body, form }) => {
    const headers: Record<string, string> = { 'X-CSRF-Token': (window as any).csrf_token || '' };
    let payload: BodyInit | undefined;
    if (body !== undefined && form) {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(body as Record<string, any>)) {
        for (const one of Array.isArray(v) ? v : [v]) p.append(k, String(one));
      }
      p.append('csrf_token', headers['X-CSRF-Token']);
      payload = p;
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    } else if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(url, { method, headers, body: payload });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* html or empty */ }
    return { status: res.status, url: res.url, redirected: res.redirected, text, json };
  }, { method, url, body, form: !!opts.form });
}

// a form post that doesn't follow the redirect, so the status tells a refused form from an accepted one; the page must be on the panel
export async function panelPost(page: Page, url: string, form: Record<string, string> = {}, headers: Record<string, string> = {}) {
  const token = await page.evaluate(() => (window as any).csrf_token || '');
  return page.request.post(url, { form, headers: { 'X-CSRF-Token': token, Referer: page.url(), ...headers }, maxRedirects: 0, failOnStatusCode: false, timeout: 60_000 });
}

// a file in the account's website files, through the file manager's own editor endpoint
export async function writeFile(page: Page, filePath: string, content: string) {
  await page.goto(`/file-manager/edit-file/${filePath}?editor=text&new=true`);
  await page.locator('#editor-text').fill(content, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/saved successfully/i).first()).toBeVisible();
}

// a folder in the website files, ok if it's already there
export async function makeFolder(page: Page, parent: string, name: string) {
  await page.goto(parent ? `/files/${parent}` : '/files');
  if (await page.locator(`#filemanager_table tbody tr[data-file="${name}"]`).count()) return;
  await page.locator('#newFolderButton').click();
  await page.locator('#newfoDrawer #foldername').fill(name);
  await page.locator('#newfoDrawer button[type="submit"][form="newFolderForm"]').click();
  await expect(page.locator(`#filemanager_table tbody tr[data-file="${name}"]`)).toBeVisible();
}

// moves items of one folder to the trash the way the file manager's Delete does
export async function trashItems(page: Page, parent: string, items: { name: string; type?: 'file' | 'directory' }[]) {
  const q = new URLSearchParams({ path_param: parent, mode: 'trash' });
  for (const it of items) {
    q.append('filename', it.name);
    q.append('item_type', it.type ?? 'file');
  }
  const r = await panelFetch(page, 'DELETE', `/file-manager/delete?${q}`);
  expect(r.status, r.text).toBe(200);
  expect(r.json?.success, r.text).toBe(true);
}

export function runId(): string {
  return process.env.TEST_RUN_ID || Math.random().toString(36).slice(2, 8);
}

// waits until an https url answers 2xx, apps take a moment after the installer says done
// a new domain can be stuck without a certificate (Let's Encrypt's weekly limit), then the app is checked over http, ssl.spec.ts is what tests certificates
export async function waitForSite(page: Page, url: string, expectText?: RegExp, timeout = 150_000) {
  const start = Date.now();
  let target = url;
  await expect(async () => {
    let res;
    try {
      res = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    } catch (e) {
      if (target === url && Date.now() - start > 45_000) {
        target = url.replace(/^https:/, 'http:');
        console.warn(`WARNING: no https connection to ${url}, probably no certificate yet, checking over http`);
      }
      throw e;
    }
    expect(res?.ok(), `${target} answered ${res?.status()}`).toBeTruthy();
    if (expectText) await expect(page.locator('body')).toContainText(expectText, { timeout: 3000 });
  }).toPass({ timeout, intervals: [3000] });
  await expect(page.locator('body')).not.toContainText(/internal server error|fatal error|whoops/i);
}

// an api client with a fresh bearer token from /api/login for the current project's account, dispose it when done
export async function apiClient(): Promise<APIRequestContext> {
  const base = process.env.BASE_URL!;
  const anon = await request.newContext({ baseURL: base, ignoreHTTPSErrors: true });
  const { username, password } = panelAccount();
  const res = await anon.post('/api/login', { data: { username, password } });
  expect(res.status(), 'POST /api/login').toBe(200);
  const { token } = await res.json();
  await anon.dispose();
  return request.newContext({ baseURL: base, ignoreHTTPSErrors: true, extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
}
