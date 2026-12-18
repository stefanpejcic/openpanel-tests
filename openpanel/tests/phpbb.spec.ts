import { test } from '@playwright/test';
import { ensureDomains } from '../helpers';
import { cmsInstallerSpec } from './lib/cms';

// phpBB through the cms installer, same flow as joomla.spec.ts

const DOMAIN = 'phpbb.tests.openpanel.org';

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
});

cmsInstallerSpec({
  slug: 'phpbb',
  name: 'phpBB',
  domain: DOMAIN,
  features: ['backups', 'clone'],
  responds: /phpBB|board/i,
});
