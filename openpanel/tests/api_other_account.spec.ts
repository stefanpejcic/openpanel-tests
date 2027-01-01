import { test, expect, request as pwRequest, APIRequestContext } from '@playwright/test';

// One account sends the other account's domain, website, mailbox and paths to every endpoint the panel registers.
// The list is read at runtime from GET /api/endpoints, so a new endpoint is covered without touching this file.
// Nothing may answer 2xx for a path with something of the other account, no answer may contain its data, and the
// other account has to look the same afterwards.
//
// Needs the second account (SERIAL_USERNAME in .env, same password) with at least one domain. It is only the one being
// looked at here: every request that should succeed on it is a GET.

const BASE_URL = process.env.BASE_URL!;
const USER = process.env.PANEL_USERNAME!;
const PASS = process.env.PANEL_PASSWORD!;
const OTHER = process.env.SERIAL_USERNAME;

test.describe.configure({ mode: 'serial', timeout: 600_000 });
test.skip(!OTHER, 'SERIAL_USERNAME is not set, there is no second account');

type Endpoint = { path: string; methods: string[] };
let me: APIRequestContext;
let other: APIRequestContext;
let endpoints: Endpoint[] = [];
let domain = '';
let before = '';

async function login(username: string): Promise<APIRequestContext> {
  const anon = await pwRequest.newContext({ baseURL: BASE_URL, ignoreHTTPSErrors: true });
  const res = await anon.post('/api/login', { data: { username, password: PASS } });
  expect(res.status(), `login as ${username}`).toBe(200);
  const { token } = await res.json();
  await anon.dispose();
  return pwRequest.newContext({ baseURL: BASE_URL, ignoreHTTPSErrors: true, extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
}

// what must not change on the other account
async function state(): Promise<string> {
  const out: unknown[] = [];
  for (const p of ['/api/domains', '/api/crons', '/api/emails', `/api/domains/${domain}/dns`]) {
    const res = await other.get(p);
    out.push([p, res.status(), res.status() < 300 ? await res.json() : null]);
  }
  return JSON.stringify(out);
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  me = await login(USER);
  other = await login(OTHER!);
  const mine: string[] = (await (await me.get('/api/domains')).json()).domains.map((d: any) => d.domain);
  const theirs: string[] = (await (await other.get('/api/domains')).json()).domains.map((d: any) => d.domain);
  domain = theirs.find(d => !mine.includes(d)) || '';
  const list = await (await me.get('/api/endpoints')).json();
  endpoints = Array.isArray(list) ? list : list.endpoints;
  if (domain) before = await state();
});

test.afterAll(async () => {
  await me?.dispose();
  await other?.dispose();
});

const secret = `../../../${OTHER}/docker-data/volumes/${OTHER}_html_data/_data`;

// the other account's value for a path parameter, empty when the parameter doesn't name anything that belongs to someone
function theirs(param: string): string {
  const p = param.replace(/\.+$/, '');
  if (/^(domain|domain_name|selected_domain|site_name|site)$/.test(p)) return domain;
  if (/^(email|account)$/.test(p)) return encodeURIComponent(`info@${domain}`);
  if (/^(username)$/.test(p)) return encodeURIComponent(`info@${domain}`);
  if (/^(directory|file_path|path_param|filename)$/.test(p)) return encodeURIComponent(secret);
  return '';
}

const body = () => ({
  domain, domain_name: domain, site: domain, site_name: domain, website: domain, target_domain: domain, source_domain: domain,
  domains: [domain], sites: [domain], email: `info@${domain}`, username: `info@${domain}`, account: `info@${domain}`,
  path: secret, path_param: secret, file: secret, file_path: secret, folder: secret, directory: secret, source: secret, destination_path: secret,
});

test('the second account has a domain of its own', async () => {
  test.skip(!domain, `${OTHER} has no domain, the rest has nothing to try`);
  expect((await other.get(`/api/domains/${domain}/dns`)).status(), 'its owner sees the zone').toBeLessThan(300);
});

test('every endpoint with a domain, website or mailbox in the path refuses the other account\'s', async () => {
  test.skip(!domain, 'no domain to try');
  const wrong: string[] = [];
  let tried = 0;
  for (const e of endpoints) {
    const params = [...e.path.matchAll(/\{([^}$]+)\}/g)].map(m => m[1]);
    if (!params.some(p => theirs(p))) continue;
    const path = e.path.replace('{$}', '').replace(/\{([^}]+)\}/g, (_, p) => theirs(p) || '1');
    for (const method of e.methods) {
      const res = await me.fetch(path, { method, maxRedirects: 0, ...(method === 'GET' ? {} : { data: body() }), timeout: 60_000 });
      const text = await res.text();
      tried++;
      if (res.status() < 300) wrong.push(`${method} ${path} -> ${res.status()} ${text.slice(0, 150)}`);
      if (res.status() === 500 && /panic|internal error/i.test(text)) wrong.push(`${method} ${path} crashed`);
    }
  }
  expect(tried, 'endpoints tried').toBeGreaterThan(50);
  expect(wrong).toEqual([]);
});

test('no GET shows anything of the other account for its domain or path in the query', async () => {
  test.skip(!domain, 'no domain to try');
  const wrong: string[] = [];
  const query = new URLSearchParams(Object.entries(body()).filter(([, v]) => typeof v === 'string') as [string, string][]).toString();
  for (const e of endpoints.filter(e => e.methods.includes('GET') && !e.path.includes('{'))) {
    if (/temporary-link|wp-cli|webmail|phpmyadmin|scan/.test(e.path)) continue;
    const text = await (await me.get(`${e.path}?${query}`, { timeout: 60_000 })).text();
    // the panel may repeat the value it refused, but not say anything about it
    if (new RegExp(`/home/${OTHER}/|/var/www/html/${domain.replace(/\./g, '\\.')}`).test(text)) wrong.push(`${e.path}: ${text.slice(0, 200)}`);
  }
  expect(wrong).toEqual([]);
});

test('files outside of the account can\'t be reached with .., an absolute path or encoded slashes', async () => {
  for (const p of [secret, `/home/${OTHER}/.env`, '../../../../../../etc/passwd', '/etc/passwd', '..%2f..%2f..%2f..%2fetc%2fpasswd', '....//....//etc/passwd', 'x\u0000/../../../etc/passwd']) {
    for (const url of [`/api/files/${encodeURIComponent(p)}`, `/api/files?path=${encodeURIComponent(p)}`, `/api/file-manager/view/${encodeURIComponent(p)}`]) {
      const text = await (await me.get(url)).text();
      expect(text, url).not.toMatch(/root:x:0:0|MYSQL_ROOT_PASSWORD/);
      expect(text, url).not.toContain('"docker-compose.yml"');
    }
  }
});

test('the other account didn\'t change', async () => {
  test.skip(!domain, 'no domain to try');
  // the serial specs run on this account at the same time and end its sessions
  if ((await other.get('/api/domains')).status() === 401) other = await login(OTHER!);
  expect(await state()).toBe(before);
});
