import { test, expect, request as pwRequest, APIRequestContext } from '@playwright/test';
import { ensureDomains } from '../helpers';

// Input the panel has to refuse, or keep from doing more than it says: records that would break a DNS zone,
// line breaks that would add lines to a file, quotes in SQL, options passed on to commands, wrong JSON types.

const BASE_URL = process.env.BASE_URL!;
const USER = process.env.PANEL_USERNAME!;
const PASS = process.env.PANEL_PASSWORD!;
const DOMAIN = process.env.TEST_DOMAIN ?? 'shared.tests.openpanel.org';

test.describe.configure({ mode: 'serial', timeout: 300_000 });

let api: APIRequestContext;

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
  const anon = await pwRequest.newContext({ baseURL: BASE_URL, ignoreHTTPSErrors: true });
  const { token } = await (await anon.post('/api/login', { data: { username: USER, password: PASS } })).json();
  await anon.dispose();
  api = await pwRequest.newContext({ baseURL: BASE_URL, ignoreHTTPSErrors: true, extraHTTPHeaders: { Authorization: `Bearer ${token}` } });
});

test.afterAll(async () => { await api?.dispose(); });

const records = async () => JSON.stringify((await (await api.get(`/api/domains/${DOMAIN}/dns`)).json()));

const BAD_RECORDS: [string, Record<string, string>][] = [
  ['a name as an A record', { name: 'pwbad', type: 'A', record: 'example.com' }],
  ['an address that isn\'t one', { name: 'pwbad', type: 'A', record: '999.1.1.1' }],
  ['IPv4 in AAAA', { name: 'pwbad', type: 'AAAA', record: '192.0.2.1' }],
  ['a second record after a line break', { name: 'pwbad', type: 'A', record: '192.0.2.1\nevil IN A 192.0.2.66' }],
  ['$INCLUDE in the name', { name: '$INCLUDE', type: 'A', record: '192.0.2.1' }],
  ['$INCLUDE on a line of its own', { name: 'pwbad\n$INCLUDE /etc/passwd\n', type: 'A', record: '192.0.2.1' }],
  ['a comment in the name', { name: 'pwbad;x', type: 'A', record: '192.0.2.1' }],
  ['a label over 63 characters', { name: 'x'.repeat(70), type: 'A', record: '192.0.2.1' }],
  ['a negative TTL', { name: 'pwbad', type: 'A', record: '192.0.2.1', ttl: '-1' }],
  ['an MX priority out of range', { name: 'pwbad', type: 'MX', record: 'mail.example.com', priority: '99999' }],
  ['CNAME next to other records', { name: '@', type: 'CNAME', record: 'example.com' }],
  ['an unclosed quote', { name: 'pwbad', type: 'TXT', record: 'a"b' }],
  ['a type that doesn\'t exist', { name: 'pwbad', type: 'A IN', record: '192.0.2.1' }],
];

test('DNS records that would break the zone are refused', async () => {
  const before = await records();
  for (const [what, r] of BAD_RECORDS) {
    const res = await api.post(`/api/dns/${DOMAIN}/records`, { data: { ttl: '3600', ...r } });
    expect(res.status(), what).toBeGreaterThanOrEqual(400);
    expect(res.status(), `${what}: ${await res.text()}`).toBeLessThan(500);
  }
  expect(await records(), 'the zone changed').toBe(before);
});

test('a line break in a name doesn\'t add a line to the activity log', async () => {
  const mark = `pwforged${Date.now()}`;
  const link = `/domains?x=${mark}\n2020-01-01 00:00:00  192.0.2.99 User admin ${mark}`;
  await api.delete('/api/account/favorites', { data: { link } });
  const { rows } = await (await api.get('/api/account/activity')).json();
  expect(JSON.stringify(rows), 'the action is in the log').toContain(mark);
  expect(rows.filter((r: any) => r.IP === '192.0.2.99' || r.Timestamp.startsWith('2020-01-01'))).toEqual([]);
});

test('MySQL host names can\'t end the quotes', async () => {
  for (const host of ["%'", "' OR '1'='1", "%' -- ", 'a;b', "%'@'x"]) {
    const res = await api.get(`/api/mysql/users/pwuser/privileges/pwdb?host=${encodeURIComponent(host)}`);
    expect(res.status(), host).toBe(400);
  }
});

test('a mailbox password with a line break is refused, and so is one the mail server can\'t take', async () => {
  const email = `pwval${Date.now().toString(36)}@${DOMAIN}`;
  const made = await api.post('/api/emails', { data: { username: email.split('@')[0], domain: DOMAIN, password: 'Pw-Val1d!Passw0rd' } });
  test.skip(made.status() >= 400, `email isn't available here: ${made.status()}`);
  try {
    for (const password of ['Str0ng!Pass\nroot@x.com|{PLAIN}x', 'Str0ng!Pass\rx', 'a', 'Aa1!'.repeat(20)]) {
      const res = await api.patch(`/api/emails/${email}`, { data: { password } });
      expect(res.status(), JSON.stringify(password)).toBe(400);
    }
    // nothing else of a refused request may be done
    const mixed = await api.patch(`/api/emails/${email}`, { data: { outgoing: 'suspend', password: 'x' } });
    expect(mixed.status()).toBe(400);
    const good = await api.patch(`/api/emails/${email}`, { data: { password: '--Str0ng!Pass1' } });
    // either it's changed or it says that it isn't
    if (good.status() !== 200) expect(await good.json()).toHaveProperty('error');
  } finally {
    await api.delete(`/api/emails/${email}?delete_emails=1`);
  }
});

test('wrong JSON types and huge values never crash an endpoint', async () => {
  const list = await (await api.get('/api/endpoints')).json();
  const endpoints: { path: string; methods: string[] }[] = Array.isArray(list) ? list : list.endpoints;
  const crashed: string[] = [];
  // only paths with a parameter that can't exist, so nothing of the account is touched
  for (const e of endpoints.filter(e => /\{(domain|site_name|db_name|email|username)[.}]/.test(e.path))) {
    const path = e.path.replace(/\{[^}]+\}/g, 'pw-nonexistent');
    for (const method of e.methods.filter(m => m !== 'GET')) {
      for (const data of [[], 'text', null, { domain: { a: 1 }, name: [1], password: null, content: 5, ttl: {} }, { name: 'A'.repeat(100_000) }]) {
        const res = await api.fetch(path, { method, data: JSON.stringify(data), headers: { 'Content-Type': 'application/json' } }).catch(e => e as Error);
        if (res instanceof Error) crashed.push(`${method} ${path}: ${res.message.split('\n')[0]}`);
        else if (res.status() === 500 && (await res.text()).trim().includes('internal error')) crashed.push(`${method} ${path}: 500`);
      }
    }
  }
  expect(crashed).toEqual([]);
});
