import { test, expect, request as pwRequest } from '@playwright/test';
import { serialAccount } from '../../helpers';

const RUN_MUTATIONS = process.env.RUN_MUTATIONS === 'true';

// remote access on and off recreates the account's mysql or postgres with another exposed port, every database page and app
// install of that account loses its connection meanwhile, so it runs here with the serial account, restoring the state
for (const db of ['mysql', 'postgresql']) (RUN_MUTATIONS ? test.describe : test.describe.skip)(`POST /api/${db}/remote-access toggle`, () => {
  test('flips the setting and flips it back', async () => {
    test.setTimeout(5 * 60_000);
    const anon = await pwRequest.newContext({ baseURL: process.env.BASE_URL!, ignoreHTTPSErrors: true });
    const login = await anon.post('/api/login', { data: serialAccount() });
    expect(login.status(), 'POST /api/login must return 200').toBe(200);
    const { token } = await login.json();
    await anon.dispose();
    const api = await pwRequest.newContext({
      baseURL: process.env.BASE_URL!, ignoreHTTPSErrors: true,
      extraHTTPHeaders: { Authorization: `Bearer ${token}` },
    });
    try {
      const before = await (await api.get(`/api/${db}/remote-access`, { timeout: 140_000 })).json();
      const flipRes = await api.post(`/api/${db}/remote-access`, {
        data: { action: before.enabled ? 'disable' : 'enable' }, timeout: 140_000,
      });
      expect(flipRes.status()).toBe(200);
      const restoreRes = await api.post(`/api/${db}/remote-access`, {
        data: { action: before.enabled ? 'enable' : 'disable' }, timeout: 140_000,
      });
      expect(restoreRes.status()).toBe(200);
    } finally {
      await api.dispose();
    }
  });
});
