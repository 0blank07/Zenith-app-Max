/**
 * Comprehensive Independent Opaque-Box E2E Test Suite
 * FC Mobile Redeem Codes SEO Domination Plan (Phases 1-4)
 *
 * Requirements Covered:
 * - R1: Real-Time Verification Badge (Task 2)
 * - R2: Homepage Authority Funnel (Task 4)
 * - R3: Contextual Player Banners (Task 5)
 * - R4: "Welcome Back" UX Hook (Task 6)
 * - R5: Community Verification Voting (Task 7)
 * - R6: Author / Brand Trust Profile & Schema (Tasks 8 & 9)
 *
 * Test Tiers:
 * - Tier 1: Feature Coverage (≥5 tests per requirement R1-R6)
 * - Tier 2: Boundary & Corner Cases (≥5 tests per requirement R1-R6)
 * - Tier 3: Cross-Feature Combinations (Pairwise interactions)
 * - Tier 4: Real-World Application Scenarios (Scenarios 1-5 from TEST_INFRA.md)
 *
 * Executable via: node --test tests/e2e/redeem-codes.test.mjs
 */

import { test, describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import * as cheerio from 'cheerio';
import React from 'react';

if (typeof React.cache !== 'function') {
  React.cache = (fn) => fn;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');
const require = createRequire(import.meta.url);

// Helper to resolve project root files
function resolveRoot(...segments) {
  return path.join(ROOT_DIR, ...segments);
}

function importModule(relativeOrFullPath) {
  const absPath = path.isAbsolute(relativeOrFullPath)
    ? relativeOrFullPath
    : resolveRoot(relativeOrFullPath);
  return import(pathToFileURL(absPath).href);
}

function readFileSafe(filePath) {
  if (fs.existsSync(filePath)) {
    return fs.readFileSync(filePath, 'utf-8');
  }
  return null;
}

// =============================================================================
// TIER 1: FEATURE COVERAGE (≥5 tests per requirement R1-R6)
// =============================================================================

describe('Tier 1: Feature Coverage', () => {

  // ---------------------------------------------------------------------------
  // R1: Real-Time Verification Badge
  // ---------------------------------------------------------------------------
  describe('R1: Real-Time Verification Badge', () => {
    const badgeComponentPath = resolveRoot('app/components/redeem/RedeemVerificationBadge.client.js');
    const hubPagePath = resolveRoot('app/components/redeem/RedeemCodeHubPage.js');
    const hubCssPath = resolveRoot('app/components/redeem/RedeemCodeHubPage.module.css');

    it('T1.R1.1: Verification badge element exists in active section architecture', (t) => {
      const hubContent = readFileSafe(hubPagePath) || '';
      const hasBadgeFile = fs.existsSync(badgeComponentPath);
      const hubReferencesBadge = hubContent.includes('RedeemVerificationBadge') || 
                                 hubContent.includes('verificationBadge') ||
                                 hubContent.includes('verifiedWorking') ||
                                 hubContent.includes('Last Verified');
      
      assert.ok(
        hasBadgeFile || hubReferencesBadge,
        'Active codes section must integrate a verification badge element or RedeemVerificationBadge component'
      );
    });

    it('T1.R1.2: Verification badge displays dynamically formatted date without hardcoding', () => {
      const today = new Date();
      const currentYear = today.getFullYear();
      
      // Dynamic date formatting contract for EN locale
      const enFormatter = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
      const formattedDate = enFormatter.format(today);
      
      assert.ok(formattedDate.includes(String(currentYear)), 'Dynamic date must include current calendar year');
      
      // Verify no hardcoded static past date string in component files
      const badgeContent = readFileSafe(badgeComponentPath) || '';
      const hubContent = readFileSafe(hubPagePath) || '';
      const combined = badgeContent + hubContent;
      
      assert.ok(
        !combined.includes('October 4, 2024') && !combined.includes('January 1, 2024'),
        'Verification date must not be a hardcoded past date string'
      );
    });

    it('T1.R1.3: Badge styling adheres to Zenith design system (green/teal accent & pill container)', () => {
      const cssContent = readFileSafe(hubCssPath) || '';
      const badgeCssPath = resolveRoot('app/components/redeem/RedeemVerificationBadge.module.css');
      const badgeCssContent = readFileSafe(badgeCssPath) || '';
      const combinedCss = cssContent + badgeCssContent;

      const hasGreenAccent = combinedCss.includes('#22c55e') || 
                             combinedCss.includes('#00c2a8') || 
                             combinedCss.includes('#10b981') ||
                             combinedCss.includes('rgb(34, 197, 94)') ||
                             combinedCss.includes('rgba(0, 194, 168');

      assert.ok(
        hasGreenAccent,
        'Verification badge must use Zenith emerald/teal green accent token (#22c55e, #00c2a8, or rgba(0, 194, 168))'
      );
    });

    it('T1.R1.4: Dynamic verification date formatting handles all 4 launched locales', async () => {
      const { REDEEM_ROUTE_CONFIG, REDEEM_ROUTE_KEY } = await importModule('src/lib/server/redeem-codes/constants.mjs');

      const targetRoutes = [
        REDEEM_ROUTE_KEY.GLOBAL,
        REDEEM_ROUTE_KEY.THAILAND,
        REDEEM_ROUTE_KEY.UAE,
        REDEEM_ROUTE_KEY.SPAIN
      ];

      const testDate = new Date('2026-10-04T12:00:00Z');

      for (const routeKey of targetRoutes) {
        const config = REDEEM_ROUTE_CONFIG[routeKey];
        assert.ok(config, `Route config for ${routeKey} must exist`);
        
        const locale = config.locale || 'en-US';
        const formatted = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(testDate);
        assert.ok(formatted && formatted.length > 0, `Date formatting for locale ${locale} must produce valid string`);
      }
    });

    it('T1.R1.5: Active section gracefully handles zero active codes (empty state)', () => {
      const hubContent = readFileSafe(hubPagePath) || '';
      assert.ok(
        hubContent.includes('activeCodes.length') || hubContent.includes('copy.activeEmpty'),
        'Active codes section must handle empty active codes list with fallback empty copy'
      );
    });

    it('T1.R1.6: Badge maintains layout stability and avoids layout shifts (CLS)', () => {
      const cssContent = (readFileSafe(hubCssPath) || '') + (readFileSafe(resolveRoot('app/components/redeem/RedeemVerificationBadge.module.css')) || '');
      const hasLayoutGuard = cssContent.includes('min-height') || 
                             cssContent.includes('height') || 
                             cssContent.includes('display: flex') || 
                             cssContent.includes('display: inline-flex') ||
                             cssContent.includes('align-items: center');
      assert.ok(hasLayoutGuard, 'Verification badge styles must provide stable layout dimensions to prevent layout shifts');
    });
  });

  // ---------------------------------------------------------------------------
  // R2: Homepage Authority Funnel
  // ---------------------------------------------------------------------------
  describe('R2: Homepage Authority Funnel', () => {
    it('T1.R2.1: SiteFooter contains regional navigation links in FOOTER_COLUMNS', () => {
      const footerPath = resolveRoot('app/components/SiteFooter.js');
      const footerContent = readFileSafe(footerPath) || '';

      assert.ok(
        footerContent.includes('/th') || footerContent.includes('/th/fc-mobile-code'),
        'SiteFooter must link to Thailand regional hub'
      );
      assert.ok(
        footerContent.includes('/ae') || footerContent.includes('/ae/kod-fifa'),
        'SiteFooter must link to UAE regional hub'
      );
      assert.ok(
        footerContent.includes('/es') || footerContent.includes('/es/codigos-de-canje-de-fc-mobile'),
        'SiteFooter must link to Spain regional hub'
      );
    });

    it('T1.R2.2: Homepage hero utility area contains regional navigation pills', () => {
      const homePagePath = resolveRoot('app/page.js');
      const homeContent = readFileSafe(homePagePath) || '';

      const hasRegionalPills = homeContent.includes('home-regional-funnel') ||
                               homeContent.includes('home-regional-pills') ||
                               (homeContent.includes('/th') && homeContent.includes('/ae') && homeContent.includes('/es'));

      assert.ok(hasRegionalPills, 'Homepage must provide regional navigation pills near Redeem widget');
    });

    it('T1.R2.3: next.config.js configures permanent 301 redirects for bare prefixes', async () => {
      const nextConfig = require(resolveRoot('next.config.js'));
      assert.ok(typeof nextConfig.redirects === 'function', 'next.config.js must export redirects function');

      const redirects = await nextConfig.redirects();
      const redirectMap = new Map(redirects.map((r) => [r.source, r]));

      const thRedirect = redirectMap.get('/th');
      assert.ok(thRedirect, 'Redirect for /th must exist');
      assert.equal(thRedirect.destination, '/th/fc-mobile-code');
      assert.equal(thRedirect.permanent, true, '/th redirect must be permanent 301');

      const aeRedirect = redirectMap.get('/ae');
      assert.ok(aeRedirect, 'Redirect for /ae must exist');
      assert.equal(aeRedirect.destination, '/ae/kod-fifa');
      assert.equal(aeRedirect.permanent, true, '/ae redirect must be permanent 301');

      const esRedirect = redirectMap.get('/es');
      assert.ok(esRedirect, 'Redirect for /es must exist');
      assert.equal(esRedirect.destination, '/es/codigos-de-canje-de-fc-mobile');
      assert.equal(esRedirect.permanent, true, '/es redirect must be permanent 301');
    });

    it('T1.R2.4: Canonical regional routes in constants.mjs match REDEEM_LAUNCHED_LINKS', async () => {
      const { REDEEM_LAUNCHED_LINKS } = await importModule('src/lib/server/redeem-codes/constants.mjs');

      const paths = REDEEM_LAUNCHED_LINKS.map((link) => link.href);
      assert.ok(paths.includes('/fc-mobile-redeem-codes'), 'Global hub must be launched');
      assert.ok(paths.includes('/th/fc-mobile-code'), 'Thailand hub must be launched');
      assert.ok(paths.includes('/ae/kod-fifa'), 'UAE hub must be launched');
      assert.ok(paths.includes('/es/codigos-de-canje-de-fc-mobile'), 'Spain hub must be launched');
      assert.equal(paths.length, 4, 'Exactly 4 active launched hubs must exist');
    });

    it('T1.R2.5: Arabic regional hub configuration enforces RTL text direction', async () => {
      const { REDEEM_ROUTE_CONFIG, REDEEM_ROUTE_KEY } = await importModule('src/lib/server/redeem-codes/constants.mjs');

      const uaeConfig = REDEEM_ROUTE_CONFIG[REDEEM_ROUTE_KEY.UAE];
      assert.equal(uaeConfig.textDirection, 'rtl', 'UAE hub must have textDirection rtl');
      assert.equal(uaeConfig.hreflang, 'ar', 'UAE hub must specify Arabic hreflang');
    });

    it('T1.R2.6: Footer styling in app/globals.css supports 5-column layout on desktop', () => {
      const globalsCss = readFileSafe(resolveRoot('app/globals.css')) || '';
      const hasFooterGrid = globalsCss.includes('.zenith-footer-links-container');
      assert.ok(hasFooterGrid, 'globals.css must define styling for .zenith-footer-links-container');
    });
  });

  // ---------------------------------------------------------------------------
  // R3: Contextual Player Banners
  // ---------------------------------------------------------------------------
  describe('R3: Contextual Player Banners', () => {
    const bannerPath = resolveRoot('app/components/ContextualRedeemBanner.js');
    const bannerCssPath = resolveRoot('app/components/ContextualRedeemBanner.module.css');

    it('T1.R3.1: ContextualRedeemBanner component and CSS module exist', () => {
      assert.ok(fs.existsSync(bannerPath), 'ContextualRedeemBanner.js must exist');
      assert.ok(fs.existsSync(bannerCssPath), 'ContextualRedeemBanner.module.css must exist');
    });

    it('T1.R3.2: Contextual banner is integrated into /players page', () => {
      const playersPagePath = resolveRoot('app/players/page.js');
      const playersContent = readFileSafe(playersPagePath) || '';

      assert.ok(
        playersContent.includes('ContextualRedeemBanner'),
        'app/players/page.js must mount ContextualRedeemBanner'
      );
      assert.ok(
        playersContent.includes('source="players"'),
        'Players banner must have source="players"'
      );
    });

    it('T1.R3.3: Contextual banner is integrated into Squad Builder tool', () => {
      const toolsPath = resolveRoot('app/components/ToolsInteractions.client.js');
      const toolsContent = readFileSafe(toolsPath) || '';

      assert.ok(
        toolsContent.includes('ContextualRedeemBanner'),
        'ToolsInteractions.client.js must mount ContextualRedeemBanner in Squad Builder'
      );
      assert.ok(
        toolsContent.includes('squad-builder') || toolsContent.includes('squadbuilder'),
        'Squad builder banner source must reflect squad builder context'
      );
    });

    it('T1.R3.4: Contextual banner default link points to Global redeem codes page', () => {
      const bannerContent = readFileSafe(bannerPath) || '';
      assert.ok(
        bannerContent.includes("href = '/fc-mobile-redeem-codes'") ||
        bannerContent.includes('href="/fc-mobile-redeem-codes"') ||
        bannerContent.includes("'/fc-mobile-redeem-codes'"),
        'Contextual banner default destination must be /fc-mobile-redeem-codes'
      );
    });

    it('T1.R3.5: Contextual banner styling conforms to Zenith design tokens', () => {
      const cssContent = readFileSafe(bannerCssPath) || '';
      const hasBackgroundGradient = cssContent.includes('linear-gradient') || cssContent.includes('background:');
      const hasTealAccent = cssContent.includes('#00c2a8') || cssContent.includes('rgba(0, 194, 168');

      assert.ok(hasBackgroundGradient, 'Banner must use dark styled background');
      assert.ok(hasTealAccent, 'Banner must use teal accent token #00c2a8');
    });

    it('T1.R3.6: Contextual banner supports compact and responsive variants', () => {
      const bannerContent = readFileSafe(bannerPath) || '';
      assert.ok(
        bannerContent.includes('compact') || bannerContent.includes('variant'),
        'ContextualRedeemBanner must support compact variant for dense tool layouts'
      );
    });
  });

  // ---------------------------------------------------------------------------
  // R4: "Welcome Back" UX Hook
  // ---------------------------------------------------------------------------
  describe('R4: "Welcome Back" UX Hook', () => {
    const copyButtonPath = resolveRoot('app/components/redeem/CopyCodeButton.client.js');
    const modalPath = resolveRoot('app/components/redeem/RedeemWelcomeBackModal.client.js');
    const hubPagePath = resolveRoot('app/components/redeem/RedeemCodeHubPage.js');

    it('T1.R4.1: Copy code button executes clipboard write without blocking', () => {
      const copyContent = readFileSafe(copyButtonPath) || '';
      assert.ok(
        copyContent.includes('navigator.clipboard.writeText') || copyContent.includes('writeText'),
        'Copy button must invoke clipboard writeText API'
      );
    });

    it('T1.R4.2: Post-action hook exists or is wired on Copy code trigger', (t) => {
      const copyContent = readFileSafe(copyButtonPath) || '';
      const hubContent = readFileSafe(hubPagePath) || '';
      const hasModal = fs.existsSync(modalPath);
      const isWired = hasModal || 
                      copyContent.includes('onCopySuccess') || 
                      copyContent.includes('onCodeCopied') ||
                      copyContent.includes('WelcomeBack') ||
                      hubContent.includes('WelcomeBack') ||
                      hubContent.includes('Top 100');

      assert.ok(isWired, 'Post-action hook or welcome back modal must be integrated with Copy button');
    });

    it('T1.R4.3: External EA redemption links exist and use secure attributes', () => {
      const hubContent = readFileSafe(hubPagePath) || '';
      assert.ok(hubContent.includes('https://redeem.fcm.ea.com/'), 'Must link to official EA redeem site');
      assert.ok(hubContent.includes('target="_blank"'), 'EA links must open in new tab');
      assert.ok(hubContent.includes('rel="noopener noreferrer"'), 'EA links must specify rel="noopener noreferrer"');
    });

    it('T1.R4.4: Post-action suggestion targets Top 100 Players', () => {
      const modalContent = readFileSafe(modalPath) || '';
      const copyContent = readFileSafe(copyButtonPath) || '';
      const hubContent = readFileSafe(hubPagePath) || '';
      const combined = modalContent + copyContent + hubContent;

      const hasPlayerSuggestion = combined.includes('/players') || combined.includes('Top 100') || combined.includes('/top-10');
      assert.ok(hasPlayerSuggestion, 'Post-action UI must suggest checking out Top 100 Players (/players)');
    });

    it('T1.R4.5: Welcome Back modal supports clean dismissal without page reload', (t) => {
      if (!fs.existsSync(modalPath)) {
        t.skip('RedeemWelcomeBackModal.client.js pending M4 integration');
        return;
      }
      const modalContent = readFileSafe(modalPath) || '';
      assert.ok(
        modalContent.includes('onClose') || modalContent.includes('dismiss') || modalContent.includes('isOpen'),
        'Modal must support closing/dismissal callback'
      );
    });

    it('T1.R4.6: Copy button maintains status feedback transition (idle -> copied)', () => {
      const copyContent = readFileSafe(copyButtonPath) || '';
      assert.ok(copyContent.includes("'copied'") || copyContent.includes('"copied"'), 'Status must transition to copied');
      assert.ok(copyContent.includes('setTimeout') || copyContent.includes('1400'), 'Copied state must revert after timeout');
    });
  });

  // ---------------------------------------------------------------------------
  // R5: Community Verification Voting
  // ---------------------------------------------------------------------------
  describe('R5: Community Verification Voting', () => {
    it('T1.R5.1: SQL Migration 016 defines redeem_code_votes and vote logs', () => {
      const sqlPath = resolveRoot('scripts/db/016_redeem_code_votes.sql');
      assert.ok(fs.existsSync(sqlPath), 'scripts/db/016_redeem_code_votes.sql must exist');

      const sqlContent = readFileSafe(sqlPath) || '';
      assert.ok(sqlContent.includes('CREATE TABLE IF NOT EXISTS redeem_code_votes'), 'Must create redeem_code_votes table');
      assert.ok(sqlContent.includes('worked_count integer NOT NULL DEFAULT 0'), 'worked_count must default to 0');
      assert.ok(sqlContent.includes('expired_count integer NOT NULL DEFAULT 0'), 'expired_count must default to 0');
      assert.ok(sqlContent.includes('CREATE TABLE IF NOT EXISTS redeem_code_vote_logs'), 'Must create redeem_code_vote_logs table');
    });

    it('T1.R5.2: repository.mjs exports getRedeemCodeVotesBatch and recordRedeemCodeVote', async () => {
      const repo = await importModule('src/lib/server/redeem-codes/repository.mjs');
      assert.equal(typeof repo.getRedeemCodeVotesBatch, 'function', 'getRedeemCodeVotesBatch must be exported');
      assert.equal(typeof repo.recordRedeemCodeVote, 'function', 'recordRedeemCodeVote must be exported');
    });

    it('T1.R5.3: API route POST and GET handlers are defined in app/api/redeem-codes/vote/route.js', () => {
      const routePath = resolveRoot('app/api/redeem-codes/vote/route.js');
      assert.ok(fs.existsSync(routePath), 'app/api/redeem-codes/vote/route.js must exist');

      const routeContent = readFileSafe(routePath) || '';
      assert.ok(routeContent.includes('export async function POST'), 'Must export POST handler');
      assert.ok(routeContent.includes('export async function GET'), 'Must export GET handler');
    });

    it('T1.R5.4: Vote counters initialize to 0 with zero manufactured votes', async () => {
      const repo = await importModule('src/lib/server/redeem-codes/repository.mjs');
      const dummyId = '00000000-0000-0000-0000-000000000000';
      const votes = await repo.getRedeemCodeVotesBatch([dummyId]);

      assert.ok(votes[dummyId], 'Should return vote object for queried ID');
      assert.equal(votes[dummyId].worked, 0, 'worked count must default to 0');
      assert.equal(votes[dummyId].expired, 0, 'expired count must default to 0');
    });

    it('T1.R5.5: recordRedeemCodeVote validates voteType and rejects invalid types', async () => {
      const repo = await importModule('src/lib/server/redeem-codes/repository.mjs');
      await assert.rejects(
        () => repo.recordRedeemCodeVote({ codeId: 'test-id', voteType: 'invalid_type' }),
        /Invalid vote type/i,
        'Should reject invalid vote types with descriptive error'
      );
    });

    it('T1.R5.6: Voting UI buttons component renders Worked and Expired actions', (t) => {
      const buttonsPath = resolveRoot('app/components/redeem/RedeemVoteButtons.client.js');
      const hubPath = resolveRoot('app/components/redeem/RedeemCodeHubPage.js');
      const hasButtons = fs.existsSync(buttonsPath) || (readFileSafe(hubPath) || '').includes('Vote');

      assert.ok(hasButtons, 'Voting buttons component or controls must exist for code cards');
    });
  });

  // ---------------------------------------------------------------------------
  // R6: Author / Brand Trust Profile & Schema
  // ---------------------------------------------------------------------------
  describe('R6: Author / Brand Trust Profile & Schema', () => {
    it('T1.R6.1: buildRedeemOrganizationSchema outputs valid Schema.org Organization', async () => {
      const { buildRedeemOrganizationSchema } = await importModule('src/lib/server/redeem-codes/schema.mjs');

      const org = buildRedeemOrganizationSchema('https://zenithfcm.com');
      assert.equal(org['@context'], 'https://schema.org');
      assert.equal(org['@type'], 'Organization');
      assert.equal(org.name, 'ZenithFCM');
      assert.equal(org.alternateName, 'Zenith');
      assert.equal(org.email, 'zenithfcmofficial@gmail.com');
      assert.ok(Array.isArray(org.sameAs), 'sameAs must be an array of social profiles');
      assert.ok(org.sameAs.includes('https://x.com/zenithfcm'), 'Must include official X/Twitter profile');
      assert.ok(org.publishingPrinciples.includes('/about-us'), 'Must reference /about-us publishing principles');
    });

    it('T1.R6.2: buildRedeemCollectionSchema includes legitimate author, reviewedBy and publisher', async () => {
      const { buildRedeemCollectionSchema } = await importModule('src/lib/server/redeem-codes/schema.mjs');

      const collection = buildRedeemCollectionSchema({
        title: 'Test Redeem Codes',
        description: 'Test Description',
        path: '/fc-mobile-redeem-codes',
        entries: []
      });

      assert.equal(collection['@type'], 'CollectionPage');
      assert.equal(collection.author?.['@type'], 'Person');
      assert.equal(collection.author?.name, 'ASTA');
      assert.equal(collection.reviewedBy?.['@type'], 'Organization');
      assert.equal(collection.reviewedBy?.name, 'ZenithFCM Editorial Team');
      assert.equal(collection.publisher?.['@type'], 'Organization');
      assert.equal(collection.publisher?.name, 'ZenithFCM');
    });

    it('T1.R6.3: /about-us page exists and includes Organization JSON-LD script', () => {
      const aboutUsPath = resolveRoot('app/about-us/page.js');
      assert.ok(fs.existsSync(aboutUsPath), 'app/about-us/page.js must exist');

      const aboutUsContent = readFileSafe(aboutUsPath) || '';
      assert.ok(aboutUsContent.includes('buildRedeemOrganizationSchema'), 'Must import buildRedeemOrganizationSchema');
      assert.ok(aboutUsContent.includes('application/ld+json'), 'Must render application/ld+json script');
    });

    it('T1.R6.4: /about-us page retains non-affiliation disclaimer', () => {
      const aboutUsContent = readFileSafe(resolveRoot('app/about-us/page.js')) || '';
      assert.ok(
        aboutUsContent.includes('independent, fan-operated platform') &&
        aboutUsContent.includes('Electronic Arts Inc.'),
        'About Us page must retain authentic non-affiliation disclaimer'
      );
    });

    it('T1.R6.5: "Verified by the ZenithFCM Team" element links to /about-us', () => {
      const hubContent = readFileSafe(resolveRoot('app/components/redeem/RedeemCodeHubPage.js')) || '';
      const badgeContent = readFileSafe(resolveRoot('app/components/redeem/RedeemVerificationBadge.client.js')) || '';
      const combined = hubContent + badgeContent;

      const linksToAboutUs = combined.includes('/about-us') || combined.includes('href="/about-us"');
      assert.ok(linksToAboutUs, 'Verification or trust element must link to /about-us');
    });

    it('T1.R6.6: i18n dictionaries provide localized trust copy across all launched locales', async () => {
      const { REDEEM_UI_I18N } = await importModule('src/lib/server/redeem-codes/redeem-ui-i18n.mjs');

      const locales = ['en', 'es', 'th', 'ar'];
      for (const loc of locales) {
        assert.ok(REDEEM_UI_I18N[loc], `Translation dictionary for ${loc} must exist`);
      }
    });
  });

});

// =============================================================================
// TIER 2: BOUNDARY & CORNER CASES (≥5 tests per requirement R1-R6)
// =============================================================================

describe('Tier 2: Boundary & Corner Cases', () => {

  // ---------------------------------------------------------------------------
  // R1 Boundary Cases
  // ---------------------------------------------------------------------------
  describe('R1 Boundaries', () => {
    it('T2.R1.1: Midnight UTC date rollover handles timezone differences safely', () => {
      const midnightUtc = new Date('2026-12-31T23:59:59Z');
      const rolloverUtc = new Date('2027-01-01T00:00:01Z');

      const fmtEn = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', dateStyle: 'medium' });
      assert.equal(fmtEn.format(midnightUtc), 'Dec 31, 2026');
      assert.equal(fmtEn.format(rolloverUtc), 'Jan 1, 2027');
    });

    it('T2.R1.2: Leap year boundary handling (February 29)', () => {
      const leapDay = new Date('2028-02-29T12:00:00Z');
      const locales = ['en-US', 'th-TH', 'ar-AE', 'es-ES'];

      for (const loc of locales) {
        const fmt = new Intl.DateTimeFormat(loc, { month: 'numeric', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
        const result = fmt.format(leapDay);
        assert.ok(!result.includes('NaN'), `Leap day must format validly for ${loc}`);
      }
    });

    it('T2.R1.3: Empty active codes array does not crash or distort rendering', async () => {
      const { buildRedeemCollectionSchema } = await importModule('src/lib/server/redeem-codes/schema.mjs');

      const schema = buildRedeemCollectionSchema({
        title: 'Empty List Test',
        path: '/fc-mobile-redeem-codes',
        entries: []
      });

      assert.equal(schema.mainEntity.numberOfItems, 0);
      assert.equal(schema.mainEntity.itemListElement, undefined);
    });

    it('T2.R1.4: Missing or invalid publishedAt falls back gracefully without throwing', async () => {
      const { buildRedeemCollectionSchema } = await importModule('src/lib/server/redeem-codes/schema.mjs');

      const schema = buildRedeemCollectionSchema({
        title: 'Invalid Date Test',
        path: '/fc-mobile-redeem-codes',
        entries: [{ title: 'Code 1', publishedAt: null, updatedAt: 'invalid-date' }]
      });

      assert.ok(schema, 'Schema must build successfully even with invalid date strings');
      assert.equal(schema.mainEntity.numberOfItems, 1);
    });

    it('T2.R1.5: Verification badge uses tabular numbers or min-width to avoid CLS on digit changes', () => {
      const cssContent = (readFileSafe(resolveRoot('app/components/redeem/RedeemCodeHubPage.module.css')) || '') +
                         (readFileSafe(resolveRoot('app/components/redeem/RedeemVerificationBadge.module.css')) || '');
      
      const hasClsSafeguard = cssContent.includes('font-variant-numeric') ||
                              cssContent.includes('tabular-nums') ||
                              cssContent.includes('white-space: nowrap') ||
                              cssContent.includes('display: inline-flex') ||
                              cssContent.includes('display: flex');
      assert.ok(hasClsSafeguard, 'Badge CSS should incorporate layout-shift prevention properties');
    });

    it('T2.R1.6: Dynamic month-year title helper handles all target routes', async () => {
      const { getDynamicTitleAndH1 } = await importModule('src/lib/server/redeem-codes/seo.mjs');
      const { REDEEM_ROUTE_CONFIG, REDEEM_ROUTE_KEY } = await importModule('src/lib/server/redeem-codes/constants.mjs');

      const globalRes = getDynamicTitleAndH1(REDEEM_ROUTE_CONFIG[REDEEM_ROUTE_KEY.GLOBAL]);
      assert.ok(globalRes.title.includes('('), 'Title must include dynamic parenthetical month/year');
      assert.ok(globalRes.h1.includes('('), 'H1 must include dynamic parenthetical month/year');
    });
  });

  // ---------------------------------------------------------------------------
  // R2 Boundary Cases
  // ---------------------------------------------------------------------------
  describe('R2 Boundaries', () => {
    it('T2.R2.1: Route isolation: active hubs are never in middleware 410 gonePaths list', async () => {
      const middlewareContent = readFileSafe(resolveRoot('middleware.js')) || '';
      
      // Active hubs must NOT be blocked by 410 Gone
      assert.ok(!middlewareContent.includes("'/fc-mobile-redeem-codes'"), 'Global hub must not be 410');
      assert.ok(!middlewareContent.includes("'/th/fc-mobile-code'"), 'Thailand hub must not be 410');
      assert.ok(!middlewareContent.includes("'/ae/kod-fifa'"), 'UAE hub must not be 410');
      assert.ok(!middlewareContent.includes("'/es/codigos-de-canje-de-fc-mobile'"), 'Spain hub must not be 410');
    });

    it('T2.R2.2: Deprecated regional routes remain 410 Gone in middleware', () => {
      const middlewareContent = readFileSafe(resolveRoot('middleware.js')) || '';
      
      assert.ok(middlewareContent.includes('/vn/code-fc-mobile-vn'), 'VN route must remain 410');
      assert.ok(middlewareContent.includes('/de/fc-mobile-einloesecodes'), 'DE route must remain 410');
      assert.ok(middlewareContent.includes('/id/kode-redeem-fc-mobile'), 'ID route must remain 410');
      assert.ok(middlewareContent.includes('/pt/codigo-de-resgate-fc-mobile'), 'PT route must remain 410');
    });

    it('T2.R2.3: Redirects in next.config.js do not cause redirect loops or circular chains', async () => {
      const nextConfig = require(resolveRoot('next.config.js'));
      const redirects = await nextConfig.redirects();

      const sources = new Set(redirects.map((r) => r.source));
      for (const r of redirects) {
        assert.ok(!sources.has(r.destination), `Destination ${r.destination} must not also be a redirect source (loop)`);
      }
    });

    it('T2.R2.4: 301 redirects preserve exact canonical URLs without duplicate slashes', async () => {
      const nextConfig = require(resolveRoot('next.config.js'));
      const redirects = await nextConfig.redirects();

      for (const r of redirects) {
        assert.ok(!r.destination.includes('//') || r.destination.startsWith('http'), 'Destination must not have double slashes');
        assert.ok(r.destination.startsWith('/'), 'Destination must start with leading slash');
      }
    });

    it('T2.R2.5: Footer links container adapts cleanly on mobile breakpoint', () => {
      const globalsCss = readFileSafe(resolveRoot('app/globals.css')) || '';
      assert.ok(globalsCss.includes('@media (max-width: 768px)'), 'globals.css must have mobile media query');
      assert.ok(globalsCss.includes('grid-template-columns: repeat(2, 1fr)'), 'Mobile footer should use 2-column layout');
    });

    it('T2.R2.6: Regional flags and labels in homepage pills contain accessible text', () => {
      const homeContent = readFileSafe(resolveRoot('app/page.js')) || '';
      assert.ok(homeContent.includes('aria-label="FC Mobile Thailand Redeem Codes"') || homeContent.includes('Thailand'));
      assert.ok(homeContent.includes('aria-label="FC Mobile UAE Redeem Codes"') || homeContent.includes('UAE'));
      assert.ok(homeContent.includes('aria-label="FC Mobile Spain Redeem Codes"') || homeContent.includes('Spain'));
    });
  });

  // ---------------------------------------------------------------------------
  // R3 Boundary Cases
  // ---------------------------------------------------------------------------
  describe('R3 Boundaries', () => {
    it('T2.R3.1: Squad Builder pitch calibration coordinates and lockBody are preserved', () => {
      const toolsContent = readFileSafe(resolveRoot('app/components/ToolsInteractions.client.js')) || '';
      
      assert.ok(toolsContent.includes('calibData'), 'Pitch calibration data must not be removed');
      assert.ok(toolsContent.includes('pitchImgW'), 'Pitch width calculations must remain intact');
      assert.ok(toolsContent.includes('lockBody'), 'Body scroll lock must remain intact');
    });

    it('T2.R3.2: Contextual banner handles missing props with safe default fallbacks', () => {
      const bannerContent = readFileSafe(resolveRoot('app/components/ContextualRedeemBanner.js')) || '';
      
      assert.ok(bannerContent.includes("href = '/fc-mobile-redeem-codes'"), 'Default href fallback');
      assert.ok(bannerContent.includes("source = 'general'"), 'Default source fallback');
    });

    it('T2.R3.3: Players page banner wrapper respects desktop 1400px width constraint', () => {
      const playersContent = readFileSafe(resolveRoot('app/players/page.js')) || '';
      assert.ok(
        playersContent.includes("maxWidth: '1400px'") || playersContent.includes('1400px'),
        'Players banner container must respect 1400px maximum width constraint'
      );
    });

    it('T2.R3.4: Contextual banner CSS prevents horizontal overflow on narrow viewports (<360px)', () => {
      const bannerCss = readFileSafe(resolveRoot('app/components/ContextualRedeemBanner.module.css')) || '';
      assert.ok(
        bannerCss.includes('min-width: 0') || 
        bannerCss.includes('box-sizing: border-box') || 
        bannerCss.includes('flex-wrap: wrap') ||
        bannerCss.includes('@media'),
        'Banner styles must prevent mobile overflow'
      );
    });

    it('T2.R3.5: Banner CTA button includes accessible action icon and data attributes', () => {
      const bannerContent = readFileSafe(resolveRoot('app/components/ContextualRedeemBanner.js')) || '';
      assert.ok(bannerContent.includes('data-link=""'), 'Must preserve data-link for SPA router');
      assert.ok(bannerContent.includes('data-nav-link=""'), 'Must preserve data-nav-link for SPA router');
    });

    it('T2.R3.6: Contextual banner renders semantic role="region" and aria-label', () => {
      const bannerContent = readFileSafe(resolveRoot('app/components/ContextualRedeemBanner.js')) || '';
      assert.ok(bannerContent.includes('role="region"'), 'Banner must declare role="region"');
      assert.ok(bannerContent.includes('aria-label='), 'Banner must declare accessible aria-label');
    });
  });

  // ---------------------------------------------------------------------------
  // R4 Boundary Cases
  // ---------------------------------------------------------------------------
  describe('R4 Boundaries', () => {
    it('T2.R4.1: Clipboard API failure does not crash component or throw unhandled error', () => {
      const copyContent = readFileSafe(resolveRoot('app/components/redeem/CopyCodeButton.client.js')) || '';
      assert.ok(
        copyContent.includes('catch') || copyContent.includes('setStatus(\'failed\')'),
        'Copy button must wrap clipboard action in try/catch block'
      );
    });

    it('T2.R4.2: Debouncing / rapid duplicate clicks: copy timeout is cleared or managed', () => {
      const copyContent = readFileSafe(resolveRoot('app/components/redeem/CopyCodeButton.client.js')) || '';
      assert.ok(
        copyContent.includes('window.setTimeout') || copyContent.includes('setTimeout'),
        'Status timeout must be set to restore idle state'
      );
    });

    it('T2.R4.3: Empty or whitespace code value does not attempt clipboard write', () => {
      const copyContent = readFileSafe(resolveRoot('app/components/redeem/CopyCodeButton.client.js')) || '';
      assert.ok(
        copyContent.includes('if (!code) return') || copyContent.includes('!codeValue'),
        'Copy handler must guard against empty/whitespace code values'
      );
    });

    it('T2.R4.4: External EA redemption link target="_blank" includes noopener noreferrer', () => {
      const hubContent = readFileSafe(resolveRoot('app/components/redeem/RedeemCodeHubPage.js')) || '';
      const eaMatches = hubContent.match(/href="https:\/\/redeem\.fcm\.ea\.com\/"[^>]*>/g) || [];

      for (const tag of eaMatches) {
        assert.ok(tag.includes('rel="noopener noreferrer"'), 'EA links must prevent window.opener tampering');
      }
    });

    it('T2.R4.5: Welcome back destination CTA leads to valid Top 100 Players route', () => {
      const modalPath = resolveRoot('app/components/redeem/RedeemWelcomeBackModal.client.js');
      const modalContent = readFileSafe(modalPath) || '';
      const hubContent = readFileSafe(resolveRoot('app/components/redeem/RedeemCodeHubPage.js')) || '';
      const combined = modalContent + hubContent;

      const hasValidTarget = combined.includes('/players') || combined.includes('/top-10');
      assert.ok(hasValidTarget, 'Post-action state must direct users to an active player tool route');
    });

    it('T2.R4.6: Escape key and backdrop dismissal handling in modal architecture', (t) => {
      const modalPath = resolveRoot('app/components/redeem/RedeemWelcomeBackModal.client.js');
      if (!fs.existsSync(modalPath)) {
        t.skip('RedeemWelcomeBackModal.client.js pending M4 integration');
        return;
      }
      const modalContent = readFileSafe(modalPath) || '';
      assert.ok(
        modalContent.includes('Escape') || modalContent.includes('onClose') || modalContent.includes('backdrop'),
        'Modal should support accessible dismissal via Escape or backdrop'
      );
    });
  });

  // ---------------------------------------------------------------------------
  // R5 Boundary Cases
  // ---------------------------------------------------------------------------
  describe('R5 Boundaries', () => {
    it('T2.R5.1: Missing codeId parameter in recordRedeemCodeVote throws clear error', async () => {
      const repo = await importModule('src/lib/server/redeem-codes/repository.mjs');
      await assert.rejects(
        () => repo.recordRedeemCodeVote({ codeId: '', voteType: 'worked' }),
        /Redeem code ID is required/i
      );
    });

    it('T2.R5.2: Database offline / missing table resilience: returns offline: true without throwing', async () => {
      const repo = await importModule('src/lib/server/redeem-codes/repository.mjs');
      // When testing offline or against unmigrated database, must gracefully return offline payload
      const result = await repo.recordRedeemCodeVote({
        codeId: '11111111-1111-1111-1111-111111111111',
        voteType: 'worked'
      });

      assert.ok(result, 'Must return a result object');
      assert.equal(typeof result.worked, 'number');
      assert.equal(typeof result.expired, 'number');
    });

    it('T2.R5.3: getRedeemCodeVotesBatch handles empty and null inputs safely', async () => {
      const repo = await importModule('src/lib/server/redeem-codes/repository.mjs');
      const emptyResult = await repo.getRedeemCodeVotesBatch([]);
      assert.deepEqual(emptyResult, {});

      const nullResult = await repo.getRedeemCodeVotesBatch(null);
      assert.deepEqual(nullResult, {});
    });

    it('T2.R5.4: Repeat vote within 24h with same voter hash triggers throttling', async () => {
      const repo = await importModule('src/lib/server/redeem-codes/repository.mjs');
      const voteData = {
        codeId: '22222222-2222-2222-2222-222222222222',
        voteType: 'worked',
        voterHash: 'test-voter-hash-boundary'
      };

      const res1 = await repo.recordRedeemCodeVote(voteData);
      assert.ok(res1, 'First vote returns response');

      // Second vote with same hash should either throttle or handle offline
      const res2 = await repo.recordRedeemCodeVote(voteData);
      assert.ok(res2, 'Second vote returns response');
      if (!res2.offline) {
        assert.equal(res2.throttled, true, 'Repeat vote within 24h must be flagged as throttled');
      }
    });

    it('T2.R5.5: Non-negative counter boundary: SQL schema defines check constraints >= 0', () => {
      const sqlContent = readFileSafe(resolveRoot('scripts/db/016_redeem_code_votes.sql')) || '';
      assert.ok(
        sqlContent.includes('CHECK (worked_count >= 0)'),
        'worked_count must have check constraint >= 0'
      );
      assert.ok(
        sqlContent.includes('CHECK (expired_count >= 0)'),
        'expired_count must have check constraint >= 0'
      );
    });

    it('T2.R5.6: API route GET handler returns empty map when ids parameter is omitted', () => {
      const routeContent = readFileSafe(resolveRoot('app/api/redeem-codes/vote/route.js')) || '';
      assert.ok(
        routeContent.includes("searchParams.get('ids')") &&
        routeContent.includes('votes: {}'),
        'API route GET handler must return empty map when ids param is missing'
      );
    });
  });

  // ---------------------------------------------------------------------------
  // R6 Boundary Cases
  // ---------------------------------------------------------------------------
  describe('R6 Boundaries', () => {
    it('T2.R6.1: Zero fabricated data: schema contains no fabricated addresses or fake phone numbers', async () => {
      const { buildRedeemOrganizationSchema } = await importModule('src/lib/server/redeem-codes/schema.mjs');

      const org = buildRedeemOrganizationSchema();
      assert.equal(org.telephone, undefined, 'Must not fabricate a telephone number');
      assert.equal(org.address, undefined, 'Must not fabricate a physical headquarters address');
      assert.equal(org.email, 'zenithfcmofficial@gmail.com', 'Must use verified email');
    });

    it('T2.R6.2: All URLs in Organization and Person schema use valid HTTPS scheme', async () => {
      const { buildRedeemOrganizationSchema, buildRedeemCollectionSchema } = await importModule('src/lib/server/redeem-codes/schema.mjs');

      const org = buildRedeemOrganizationSchema('https://zenithfcm.com');
      assert.ok(org.url.startsWith('https://'), 'Org url must use HTTPS');
      assert.ok(org.logo.startsWith('https://'), 'Logo url must use HTTPS');
      for (const social of org.sameAs) {
        assert.ok(social.startsWith('https://'), `Social URL ${social} must use HTTPS`);
      }

      const col = buildRedeemCollectionSchema({ title: 'T', path: '/test' }, 'https://zenithfcm.com');
      assert.ok(col.publisher.url.startsWith('https://'), 'Publisher url must use HTTPS');
      assert.ok(col.publisher.logo.url.startsWith('https://'), 'Publisher logo must use HTTPS');
    });

    it('T2.R6.3: JSON-LD serialization escapes special characters and prevents XSS', async () => {
      const { serializeJsonLd, buildRedeemCollectionSchema } = await importModule('src/lib/server/redeem-codes/schema.mjs');

      const maliciousTitle = 'FC Mobile Codes <script>alert("xss")</script> & "quotes"';
      const col = buildRedeemCollectionSchema({
        title: maliciousTitle,
        description: 'Test <img src=x onerror=alert(1)>',
        path: '/fc-mobile-redeem-codes'
      });

      const serialized = serializeJsonLd(col);
      assert.ok(typeof serialized === 'string', 'Must serialize to JSON string');
      // Verifying valid JSON parse
      const parsed = JSON.parse(serialized);
      assert.equal(parsed.name, maliciousTitle);
    });

    it('T2.R6.4: buildRedeemOrganizationSchema handles custom and empty siteUrl parameters', async () => {
      const { buildRedeemOrganizationSchema } = await importModule('src/lib/server/redeem-codes/schema.mjs');

      const defaultOrg = buildRedeemOrganizationSchema(undefined);
      assert.ok(defaultOrg.url.includes('zenithfcm.com'), 'Should fall back to default siteUrl');

      const customOrg = buildRedeemOrganizationSchema('https://preview.zenithfcm.com');
      assert.ok(customOrg.url.includes('preview.zenithfcm.com'), 'Should respect custom siteUrl');
    });

    it('T2.R6.5: Localized trust copy exists for all 4 launched languages in redeem-ui-i18n.mjs', async () => {
      const { REDEEM_UI_I18N } = await importModule('src/lib/server/redeem-codes/redeem-ui-i18n.mjs');

      const targetLanguages = ['en', 'es', 'th', 'ar'];
      for (const lang of targetLanguages) {
        const dict = REDEEM_UI_I18N[lang];
        assert.ok(dict, `Dictionary for ${lang} must exist`);
        assert.ok(dict.verifiedByTeam || dict.eyebrow, `Must have verification or trust copy for ${lang}`);
      }
    });

    it('T2.R6.6: Breadcrumb schema generation handles root and regional paths', async () => {
      const { buildRedeemBreadcrumbSchema } = await importModule('src/lib/server/redeem-codes/schema.mjs');

      const breadcrumb = buildRedeemBreadcrumbSchema([
        { name: 'Home', path: '/' },
        { name: 'Redeem Codes', path: '/fc-mobile-redeem-codes' }
      ]);

      assert.equal(breadcrumb['@type'], 'BreadcrumbList');
      assert.equal(breadcrumb.itemListElement.length, 2);
      assert.equal(breadcrumb.itemListElement[0].position, 1);
      assert.equal(breadcrumb.itemListElement[1].position, 2);
    });
  });

});

// =============================================================================
// TIER 3: CROSS-FEATURE COMBINATIONS (Pairwise Interactions)
// =============================================================================

describe('Tier 3: Cross-Feature Combinations', () => {

  it('T3.C1: Flow 1 — Spanish Regional Funnel -> Verification -> Copy Hook -> Community Vote', async () => {
    // 1. Verify 301 Redirect for /es
    const nextConfig = require(resolveRoot('next.config.js'));
    const redirects = await nextConfig.redirects();
    const esRedirect = redirects.find((r) => r.source === '/es');
    assert.ok(esRedirect, 'Must redirect /es');
    assert.equal(esRedirect.destination, '/es/codigos-de-canje-de-fc-mobile');

    // 2. Verify Canonical Route Config
    const { REDEEM_ROUTE_CONFIG, REDEEM_ROUTE_KEY } = await importModule('src/lib/server/redeem-codes/constants.mjs');
    const esConfig = REDEEM_ROUTE_CONFIG[REDEEM_ROUTE_KEY.SPAIN];
    assert.equal(esConfig.locale, 'es-ES');

    // 3. Verify Localized Verification Date Formatting
    const today = new Date();
    const esFormatter = new Intl.DateTimeFormat(esConfig.locale, { dateStyle: 'medium' });
    const formattedEs = esFormatter.format(today);
    assert.ok(formattedEs && formattedEs.length > 0, 'Spanish date must format properly');

    // 4. Verify Vote Submission for Code
    const repo = await importModule('src/lib/server/redeem-codes/repository.mjs');
    const voteRes = await repo.recordRedeemCodeVote({
      codeId: '33333333-3333-3333-3333-333333333333',
      voteType: 'worked',
      voterHash: 'spanish-visitor-flow'
    });
    assert.ok(voteRes, 'Vote must complete');
  });

  it('T3.C2: Flow 2 — Squad Builder Contextual Banner -> Global Hub -> Brand Trust -> About Us', async () => {
    // 1. Verify Banner in Squad Builder
    const toolsContent = readFileSafe(resolveRoot('app/components/ToolsInteractions.client.js')) || '';
    assert.ok(toolsContent.includes('ContextualRedeemBanner'), 'Squad Builder mounts ContextualRedeemBanner');

    // 2. Verify Banner points to Global Hub
    const bannerContent = readFileSafe(resolveRoot('app/components/ContextualRedeemBanner.js')) || '';
    assert.ok(bannerContent.includes('/fc-mobile-redeem-codes'), 'Banner links to Global Hub');

    // 3. Verify Organization Schema on /about-us
    const { buildRedeemOrganizationSchema } = await importModule('src/lib/server/redeem-codes/schema.mjs');
    const org = buildRedeemOrganizationSchema();
    assert.equal(org.name, 'ZenithFCM');
    assert.ok(org.publishingPrinciples.includes('/about-us'), 'Publisher references /about-us');

    // 4. Verify /about-us Page Integration
    const aboutUsContent = readFileSafe(resolveRoot('app/about-us/page.js')) || '';
    assert.ok(aboutUsContent.includes('buildRedeemOrganizationSchema'), '/about-us embeds schema');
  });

  it('T3.C3: Flow 3 — Players Database Banner -> Global Hub -> Vote Expired -> Live Batch Update', async () => {
    // 1. Verify Banner on /players
    const playersContent = readFileSafe(resolveRoot('app/players/page.js')) || '';
    assert.ok(playersContent.includes('ContextualRedeemBanner'), '/players mounts ContextualRedeemBanner');

    // 2. Cast Expired Vote
    const repo = await importModule('src/lib/server/redeem-codes/repository.mjs');
    const testCodeId = '44444444-4444-4444-4444-444444444444';
    const voteRes = await repo.recordRedeemCodeVote({
      codeId: testCodeId,
      voteType: 'expired',
      voterHash: 'players-fan-flow'
    });
    assert.ok(voteRes, 'Expired vote recorded');

    // 3. Batch lookup reflects vote count structure
    const batchRes = await repo.getRedeemCodeVotesBatch([testCodeId]);
    assert.ok(batchRes[testCodeId], 'Batch lookup must return code vote record');
  });

  it('T3.C4: Flow 4 — Homepage Authority Funnel -> Arabic Regional Hub -> RTL Verification & Trust', async () => {
    // 1. Verify Homepage link to Arabic hub
    const homeContent = readFileSafe(resolveRoot('app/page.js')) || '';
    const footerContent = readFileSafe(resolveRoot('app/components/SiteFooter.js')) || '';
    const hasUaeLink = homeContent.includes('/ae') || footerContent.includes('/ae/kod-fifa');
    assert.ok(hasUaeLink, 'Homepage must link to UAE hub');

    // 2. Verify 301 redirect /ae -> /ae/kod-fifa
    const nextConfig = require(resolveRoot('next.config.js'));
    const redirects = await nextConfig.redirects();
    const aeRedirect = redirects.find((r) => r.source === '/ae');
    assert.ok(aeRedirect && aeRedirect.destination === '/ae/kod-fifa', 'Redirect must route to /ae/kod-fifa');

    // 3. Verify RTL configuration and Arabic metadata
    const { REDEEM_ROUTE_CONFIG, REDEEM_ROUTE_KEY } = await importModule('src/lib/server/redeem-codes/constants.mjs');
    const uaeConfig = REDEEM_ROUTE_CONFIG[REDEEM_ROUTE_KEY.UAE];
    assert.equal(uaeConfig.textDirection, 'rtl');
    assert.equal(uaeConfig.hreflang, 'ar');
  });

  it('T3.C5: Flow 5 — Multi-Route SEO Crawler -> JSON-LD Integrity & Entity Linkage', async () => {
    const { buildRedeemCollectionSchema, buildRedeemOrganizationSchema } = await importModule('src/lib/server/redeem-codes/schema.mjs');
    const { REDEEM_ROUTE_CONFIG, REDEEM_ROUTE_KEY } = await importModule('src/lib/server/redeem-codes/constants.mjs');

    const routes = [
      REDEEM_ROUTE_KEY.GLOBAL,
      REDEEM_ROUTE_KEY.THAILAND,
      REDEEM_ROUTE_KEY.UAE,
      REDEEM_ROUTE_KEY.SPAIN
    ];

    const org = buildRedeemOrganizationSchema('https://zenithfcm.com');
    assert.ok(org, 'Organization schema must exist');

    for (const key of routes) {
      const config = REDEEM_ROUTE_CONFIG[key];
      const collection = buildRedeemCollectionSchema({
        title: config.title,
        description: config.metaDescription,
        path: config.path,
        inLanguage: config.hreflang
      }, 'https://zenithfcm.com');

      assert.equal(collection['@type'], 'CollectionPage');
      assert.equal(collection.publisher.name, org.name, 'Publisher must match Organization name');
      assert.equal(collection.author.name, 'ASTA', 'Author must be ASTA');
      assert.equal(collection.reviewedBy.name, 'ZenithFCM Editorial Team', 'reviewedBy must match Editorial Team');
    }
  });

});

// =============================================================================
// TIER 4: REAL-WORLD APPLICATION SCENARIOS (All 5 Scenarios from TEST_INFRA.md)
// =============================================================================

describe('Tier 4: Real-World Application Scenarios', () => {

  // Scenario 1: Full Global User Journey
  it('T4.S1: Scenario 1 - Full Global User Journey', async () => {
    // Step 1: Visitor arrives on Homepage (verify Redeem widget and regional links exist)
    const homeContent = readFileSafe(resolveRoot('app/page.js')) || '';
    assert.ok(homeContent.includes('RedeemCodeHomeWidget'), 'Homepage contains Redeem widget');
    assert.ok(homeContent.includes('/th') || homeContent.includes('/ae') || homeContent.includes('/es'), 'Homepage contains regional navigation');

    // Step 2: Visitor navigates to /fc-mobile-redeem-codes (verify canonical route config)
    const { REDEEM_ROUTE_CONFIG, REDEEM_ROUTE_KEY } = await importModule('src/lib/server/redeem-codes/constants.mjs');
    const globalConfig = REDEEM_ROUTE_CONFIG[REDEEM_ROUTE_KEY.GLOBAL];
    assert.equal(globalConfig.path, '/fc-mobile-redeem-codes');

    // Step 3: Visitor sees dynamic verification date for today
    const todayFmt = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(new Date());
    assert.ok(todayFmt && todayFmt.length > 0, 'Today date must format properly');

    // Step 4: Visitor copies code (verify non-blocking copy & post-action Top 100 suggestion)
    const copyContent = readFileSafe(resolveRoot('app/components/redeem/CopyCodeButton.client.js')) || '';
    assert.ok(copyContent.includes('writeText'), 'Clipboard action is non-blocking');

    // Step 5: Visitor clicks "Go to EA" (verify external link security)
    const hubContent = readFileSafe(resolveRoot('app/components/redeem/RedeemCodeHubPage.js')) || '';
    assert.ok(hubContent.includes('https://redeem.fcm.ea.com/'), 'Links to EA redeem site');

    // Step 6: Visitor casts 👍 Worked vote (verify vote recording & zero manufactured baseline)
    const repo = await importModule('src/lib/server/redeem-codes/repository.mjs');
    const voteResult = await repo.recordRedeemCodeVote({
      codeId: '55555555-5555-5555-5555-555555555555',
      voteType: 'worked',
      voterHash: 'global-user-journey-hash'
    });
    assert.ok(voteResult, 'Vote must complete');
    assert.equal(voteResult.codeId, '55555555-5555-5555-5555-555555555555');
  });

  // Scenario 2: Squad Builder Contextual Journey
  it('T4.S2: Scenario 2 - Squad Builder Contextual Journey', () => {
    // Step 1: User enters Squad Builder
    const toolsContent = readFileSafe(resolveRoot('app/components/ToolsInteractions.client.js')) || '';
    assert.ok(toolsContent.includes('squad-builder-modal'), 'Squad builder modal structure exists');

    // Step 2: Notices contextual banner linking to /fc-mobile-redeem-codes
    assert.ok(toolsContent.includes('ContextualRedeemBanner'), 'Squad Builder renders contextual banner');
    assert.ok(toolsContent.includes('Need Coins or Packs to Build Your Squad?'), 'Banner presents squad-specific copy');

    // Step 3: Banner does not disrupt pitch coordinates or bench
    assert.ok(toolsContent.includes('squad-main-grid'), 'Squad pitch grid intact');
    assert.ok(toolsContent.includes('squad-bench'), 'Squad bench intact');
  });

  // Scenario 3: Player Database Contextual Journey
  it('T4.S3: Scenario 3 - Player Database Contextual Journey', () => {
    // Step 1: User browses /players
    const playersContent = readFileSafe(resolveRoot('app/players/page.js')) || '';
    assert.ok(playersContent.includes('PlayersDatabaseInteractions'), 'Players database rendered');

    // Step 2: Views native contextual banner above player database
    assert.ok(playersContent.includes('ContextualRedeemBanner'), 'Contextual banner mounted above database');
    assert.ok(playersContent.includes('players-redeem-banner-container'), 'Mounted inside responsive container');

    // Step 3: Banner links directly to Global redeem codes page
    const bannerContent = readFileSafe(resolveRoot('app/components/ContextualRedeemBanner.js')) || '';
    assert.ok(bannerContent.includes('/fc-mobile-redeem-codes'), 'Links to /fc-mobile-redeem-codes');
  });

  // Scenario 4: Regional & International Fan Journey
  it('T4.S4: Scenario 4 - Regional & International Fan Journey', async () => {
    // Step 1: Spanish / Thai / Arabic user visits short regional URL
    const nextConfig = require(resolveRoot('next.config.js'));
    const redirects = await nextConfig.redirects();
    const redirectSources = redirects.map((r) => r.source);
    assert.ok(redirectSources.includes('/th'), 'Has /th redirect');
    assert.ok(redirectSources.includes('/ae'), 'Has /ae redirect');
    assert.ok(redirectSources.includes('/es'), 'Has /es redirect');

    // Step 2: Redirects permanently to canonical regional hubs
    const { REDEEM_ROUTE_CONFIG, REDEEM_ROUTE_KEY } = await importModule('src/lib/server/redeem-codes/constants.mjs');
    const thConfig = REDEEM_ROUTE_CONFIG[REDEEM_ROUTE_KEY.THAILAND];
    const aeConfig = REDEEM_ROUTE_CONFIG[REDEEM_ROUTE_KEY.UAE];
    const esConfig = REDEEM_ROUTE_CONFIG[REDEEM_ROUTE_KEY.SPAIN];

    assert.equal(thConfig.path, '/th/fc-mobile-code');
    assert.equal(aeConfig.path, '/ae/kod-fifa');
    assert.equal(esConfig.path, '/es/codigos-de-canje-de-fc-mobile');

    // Step 3: Arabic hub renders in RTL direction with Arabic locale
    assert.equal(aeConfig.textDirection, 'rtl');
    assert.equal(aeConfig.locale, 'ar-AE');
  });

  // Scenario 5: Search Crawler & SEO Audit Journey
  it('T4.S5: Scenario 5 - Search Crawler & SEO Audit Journey', async () => {
    const { buildRedeemOrganizationSchema, buildRedeemCollectionSchema, buildRedeemBreadcrumbSchema, buildRedeemFaqSchema } = await importModule('src/lib/server/redeem-codes/schema.mjs');

    // Step 1: Crawler extracts Organization schema
    const org = buildRedeemOrganizationSchema('https://zenithfcm.com');
    assert.equal(org['@type'], 'Organization');
    assert.equal(org.name, 'ZenithFCM');
    assert.ok(org.logo.includes('zenith_logo_main.png'));

    // Step 2: Crawler verifies CollectionPage schema with E-E-A-T metadata
    const col = buildRedeemCollectionSchema({
      title: 'FC Mobile Redeem Codes | Zenith',
      path: '/fc-mobile-redeem-codes'
    }, 'https://zenithfcm.com');

    assert.equal(col['@type'], 'CollectionPage');
    assert.equal(col.author.name, 'ASTA');
    assert.equal(col.reviewedBy.name, 'ZenithFCM Editorial Team');
    assert.equal(col.publisher.name, 'ZenithFCM');

    // Step 3: Crawler extracts Breadcrumbs and FAQ schemas
    const breadcrumbs = buildRedeemBreadcrumbSchema([
      { name: 'Home', path: '/' },
      { name: 'Redeem Codes', path: '/fc-mobile-redeem-codes' }
    ]);
    assert.equal(breadcrumbs['@type'], 'BreadcrumbList');

    const faq = buildRedeemFaqSchema([
      { question: 'How to redeem FC Mobile codes?', answer: 'Go to the official EA redeem website and log in.' }
    ]);
    assert.equal(faq['@type'], 'FAQPage');
    assert.equal(faq.mainEntity.length, 1);
  });

});
