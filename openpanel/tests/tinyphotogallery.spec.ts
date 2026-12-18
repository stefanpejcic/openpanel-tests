import { test } from '@playwright/test';
import { ensureDomains } from '../helpers';
import { cmsInstallerSpec } from './lib/cms';

// Tiny Photo Gallery through the cms installer, same flow as joomla.spec.ts

const DOMAIN = 'tinyphotogallery.tests.openpanel.org';

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
});

cmsInstallerSpec({
  slug: 'tinyphotogallery',
  name: 'Tiny Photo Gallery',
  domain: DOMAIN,
  timeout: 5 * 60_000,
  features: ['backups'],
});
