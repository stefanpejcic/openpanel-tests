import { test } from '@playwright/test';
import { ensureDomains } from '../helpers';
import { cmsInstallerSpec } from './lib/cms';

// Tiny File Manager through the cms installer, same flow as joomla.spec.ts

const DOMAIN = 'tinyfilemanager.tests.openpanel.org';

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
});

cmsInstallerSpec({
  slug: 'tinyfilemanager',
  name: 'Tiny File Manager',
  domain: DOMAIN,
  timeout: 5 * 60_000,
  features: ['backups'],
});
