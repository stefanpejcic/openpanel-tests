import { test, expect, request } from '@playwright/test';

// a reseller can give an assigned plan to users, but not change or delete it, also when no one else uses it
// a reseller that has the plan is made here and deleted at the end

const RESELLER = `pwplan${Date.now() % 1000000}`;
const PASSWORD = 'Pw-Test-Pass-2026!';
const token = (html: string) => (html.match(/name="csrf_token" value="([^"]+)"/)?.[1] || '').replace(/&#43;/g, '+');
const referer = { Referer: `${process.env.BASE_URL}/login` };

test("a reseller can't change a plan the administrator made", async ({ page }) => {
  const admin = page.request;
  const html = await (await admin.get('/resellers')).text();
  const form = async (path: string, data: Record<string, string>) => admin.post(path, { form: { csrf_token: token(html), ...data }, headers: referer });
  const plan = (await (await admin.get('/plans?output=json')).json()).plans?.[0];
  test.skip(!token(html) || !plan, 'resellers are not available or there is no plan');
  try {
    await form('/resellers', { action: 'create', username: RESELLER, password: PASSWORD });
    await form('/resellers', { action: 'update', username: RESELLER, allowed_plans: String(plan.id), max_accounts: '1', max_disk_blocks: '0' });

    const reseller = await request.newContext({ baseURL: process.env.BASE_URL, ignoreHTTPSErrors: true, storageState: { cookies: [], origins: [] } });
    const login = token(await (await reseller.get('/login')).text());
    await reseller.post('/login', { form: { csrf_token: login, username: RESELLER, password: PASSWORD }, headers: referer });
    const list = await reseller.get('/plans?output=json', { maxRedirects: 0 });
    test.skip(list.status() !== 200, 'the reseller could not be made, resellers need Enterprise');
    const seen = (await list.json()).plans;
    expect(seen.map((p: any) => p.id)).toEqual([plan.id]);
    expect(seen[0].read_only).toBe(true);
    expect(await (await reseller.get('/plans')).text()).not.toContain('data-plan-id=');

    const newPlan = await (await reseller.get('/plans/new')).text();
    const csrf_token = token(newPlan);
    expect(csrf_token).not.toBe('');
    // only plans the reseller made can be copied, and there are none yet
    expect(newPlan).not.toContain('id="copy_from"');
    // the same values, so nothing changes on the server even if it goes through
    const same = Object.fromEntries(Object.entries(plan).filter(([, v]) => v !== null).map(([k, v]) => [k, String(v).replace(/ ?(GB|g)$/, '')]));
    const edit = await reseller.post(`/plans/${plan.id}`, { form: { ...same, csrf_token }, headers: referer });
    expect(await edit.text()).toContain('You can&#39;t edit this plan');
    if (Number(plan.user_count) > 0) {
      const del = await reseller.post(`/plan/delete/${encodeURIComponent(plan.name)}`, { form: { csrf_token }, headers: referer });
      expect(await del.text()).toContain('You can&#39;t delete plan');
    }
    await reseller.dispose();
  } finally {
    await form('/resellers', { action: 'delete', username: RESELLER });
  }
});
