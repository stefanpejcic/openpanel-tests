import { test } from '@playwright/test';
import { ensureDomains } from '../helpers';
import { cmsInstallerSpec } from './lib/cms';

// SofaWiki through the cms installer, same flow as joomla.spec.ts

const DOMAIN = 'sofawiki.tests.openpanel.org';

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
});

cmsInstallerSpec({
  slug: 'sofawiki',
  name: 'SofaWiki',
  domain: DOMAIN,
  timeout: 5 * 60_000,
  features: ['backups', 'clone'],
});
