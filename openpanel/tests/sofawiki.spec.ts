import { test, expect } from '@playwright/test';
import { ensureDomains } from '../helpers';
import { cmsInstallerSpec } from './lib/cms';
import { apiClient } from './lib/panel';

// SofaWiki through the cms installer, same flow as joomla.spec.ts

const DOMAIN = 'sofawiki.tests.openpanel.org';

test.beforeAll(async ({ browser }, testInfo) => {
  test.setTimeout(6 * 60_000);
  await ensureDomains(browser, testInfo, DOMAIN);
  // SofaWiki doesn't run on PHP 8, the installer refuses it
  const api = await apiClient();
  const res = await api.put('/api/php/domains', { data: { domain: DOMAIN, version: '7.4' }, timeout: 5 * 60_000 });
  expect(res.ok(), await res.text()).toBeTruthy();
  await api.dispose();
});

cmsInstallerSpec({
  slug: 'sofawiki',
  name: 'SofaWiki',
  domain: DOMAIN,
  timeout: 5 * 60_000,
  features: ['backups', 'clone'],
});
