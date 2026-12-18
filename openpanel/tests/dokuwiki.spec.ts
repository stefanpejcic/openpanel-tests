import { test } from '@playwright/test';
import { ensureDomains } from '../helpers';
import { cmsInstallerSpec } from './lib/cms';

// DokuWiki through the cms installer, same flow as joomla.spec.ts

const DOMAIN = 'dokuwiki.tests.openpanel.org';

test.beforeAll(async ({ browser }, testInfo) => {
  await ensureDomains(browser, testInfo, DOMAIN);
});

cmsInstallerSpec({
  slug: 'dokuwiki',
  name: 'DokuWiki',
  domain: DOMAIN,
  timeout: 5 * 60_000,
  features: ['backups', 'clone'],
  responds: /DokuWiki|wiki/i,
});
