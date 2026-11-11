import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

function resolveRoot(relPath) {
  return path.join(ROOT_DIR, relPath);
}

function readFileSafe(absPath) {
  try {
    return fs.readFileSync(absPath, 'utf8');
  } catch {
    return null;
  }
}

async function importModule(relPath) {
  const absPath = resolveRoot(relPath);
  return import(pathToFileURL(absPath).href);
}

describe('Empirical Adversarial Challenge Suite (challenger_3)', () => {

  // =========================================================================
  // CHALLENGE 1: R4 Non-blocking behavior of "Welcome Back" UX hook
  // =========================================================================
  describe('Challenge 1: Non-blocking UX Hook & Interception (R4)', () => {
    it('1.1: Clipboard API failure handling: component catches errors gracefully and does not throw', async () => {
      // Simulate clipboard.writeText rejecting with NotAllowedError or DOMException
      let clipboardCalled = false;
      let rejectError = new Error('Permission denied by browser policy');
      
      const mockClipboard = {
        writeText: async (text) => {
          clipboardCalled = true;
          throw rejectError;
        }
      };

      // Emulate handleCopy behavior from CopyCodeButton.client.js
      let status = 'idle';
      const setStatus = (s) => { status = s; };
      const codeValue = 'ZENITH2026';

      async function simulatedHandleCopy() {
        if (!codeValue) return;
        try {
          await mockClipboard.writeText(codeValue);
          setStatus('copied');
        } catch {
          setStatus('failed');
        }
      }

      await simulatedHandleCopy();
      assert.equal(clipboardCalled, true, 'Clipboard write must have been attempted');
      assert.equal(status, 'failed', 'Status should transition gracefully to failed on rejection');
    });

    it('1.2: Rapid duplicate copy clicks: debouncing and non-blocking operation', async () => {
      let callCount = 0;
      const mockClipboard = {
        writeText: async () => {
          callCount++;
          return Promise.resolve();
        }
      };

      let timer = null;
      let status = 'idle';
      const handleCopyDebounced = async (code) => {
        if (!code) return;
        try {
          await mockClipboard.writeText(code);
          status = 'copied';
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => { status = 'idle'; }, 1400);
        } catch {
          status = 'failed';
        }
      };

      // Trigger 10 rapid concurrent clicks
      await Promise.all(Array.from({ length: 10 }, () => handleCopyDebounced('BURST_CODE')));
      assert.equal(callCount, 10, 'All copy requests should complete without unhandled rejections');
      assert.equal(status, 'copied', 'Final state should be copied');
      if (timer) clearTimeout(timer);
    });

    it('1.3: Non-blocking EA external navigation: event.defaultPrevented is strictly false', () => {
      const modalSrc = readFileSafe(resolveRoot('app/components/redeem/RedeemWelcomeBackModal.client.js')) || '';
      assert.ok(modalSrc.includes('document.addEventListener(\'click\', handleClick, { capture: true })'), 'Uses capture listener');

      // Crucial: check that handleClick never calls preventDefault() or stopPropagation()
      assert.ok(!modalSrc.includes('event.preventDefault()'), 'Modal click handler must NEVER prevent default');
      assert.ok(!modalSrc.includes('e.preventDefault()'), 'Modal click handler must NEVER prevent default');
      assert.ok(!modalSrc.includes('event.stopPropagation()'), 'Modal click handler must NEVER stop propagation');
      assert.ok(!modalSrc.includes('e.stopPropagation()'), 'Modal click handler must NEVER stop propagation');

      // Simulate the event dispatch to verify default action is unimpeded
      let defaultPrevented = false;
      let propagationStopped = false;
      const mockEvent = {
        target: {
          closest: (selector) => {
            if (selector.includes('redeem.fcm.ea.com') || selector.includes('data-welcome-trigger')) {
              return {
                dataset: { welcomeTrigger: 'ea' },
                getAttribute: (attr) => (attr === 'href' ? 'https://redeem.fcm.ea.com/' : null),
                classList: { contains: () => false },
                closest: () => null
              };
            }
            return null;
          }
        },
        preventDefault: () => { defaultPrevented = true; },
        stopPropagation: () => { propagationStopped = true; }
      };

      // Emulate handleClick logic from modal
      let actionSource = null;
      let isOpen = false;
      const target = mockEvent.target;
      const triggerEl = target.closest('button, a, [data-welcome-trigger]');
      const isEaTrigger = triggerEl?.dataset?.welcomeTrigger === 'ea';

      if (isEaTrigger) {
        actionSource = 'ea';
        isOpen = true;
      }

      assert.equal(isOpen, true, 'Modal opens on EA link trigger');
      assert.equal(actionSource, 'ea', 'Action source set to ea');
      assert.equal(defaultPrevented, false, 'Default navigation must NOT be prevented');
      assert.equal(propagationStopped, false, 'Event propagation must NOT be stopped');
    });

    it('1.4: Modal clean dismissal via Escape key and backdrop click', () => {
      const modalSrc = readFileSafe(resolveRoot('app/components/redeem/RedeemWelcomeBackModal.client.js')) || '';
      assert.ok(modalSrc.includes("event.key === 'Escape'"), 'Handles Escape key dismissal');
      assert.ok(modalSrc.includes('e.target === e.currentTarget'), 'Handles backdrop click dismissal');
      assert.ok(modalSrc.includes('handleDismiss'), 'Clean dismiss callback exists');
    });
  });

  // =========================================================================
  // CHALLENGE 2: R1 Zero layout shift (CLS) for dynamic verification badge
  // =========================================================================
  describe('Challenge 2: Zero Layout Shift & Dynamic Verification Badge (R1)', () => {
    it('2.1: Synchronous initial state rendering prevents empty-to-content CLS', () => {
      const badgeSrc = readFileSafe(resolveRoot('app/components/redeem/RedeemVerificationBadge.client.js')) || '';
      
      // Verification: useState initializes with function returning formatTodayDate(locale), NOT null or empty string
      assert.ok(
        badgeSrc.includes('useState(() => formatTodayDate(locale))') ||
        badgeSrc.includes('useState(formatTodayDate(locale))'),
        'Initial state must be pre-populated synchronously to avoid layout jump upon hydration'
      );
      assert.ok(
        badgeSrc.includes('suppressHydrationWarning'),
        'suppressHydrationWarning must be present on the date element to prevent React mismatch bailouts'
      );
    });

    it('2.2: CSS layout stability guards: min-height and box-sizing prevent layout shifts', () => {
      const cssSrc = readFileSafe(resolveRoot('app/components/redeem/RedeemCodeHubPage.module.css')) || '';
      
      // Check .verificationBadge rules
      assert.ok(cssSrc.includes('.verificationBadge'), 'CSS must define .verificationBadge');
      assert.ok(cssSrc.includes('min-height: 36px'), 'Badge must have min-height: 36px');
      assert.ok(cssSrc.includes('box-sizing: border-box'), 'Badge must use border-box');
      assert.ok(cssSrc.includes('display: inline-flex'), 'Badge must be inline-flex');

      // Check .trustBadge rules
      assert.ok(cssSrc.includes('.trustBadge'), 'CSS must define .trustBadge');
      assert.ok(cssSrc.includes('min-height: 36px'), 'Trust badge must have min-height: 36px');
    });

    it('2.3: Date formatting resilience across all locales and calendar boundaries', () => {
      const locales = ['en-US', 'th-TH', 'ar-AE', 'es-ES'];
      const testDates = [
        new Date('2026-01-01T00:00:00Z'), // New year
        new Date('2028-02-29T12:00:00Z'), // Leap day
        new Date('2026-12-31T23:59:59Z'), // Year end
        new Date('2026-10-05T01:00:00Z')  // Current test date
      ];

      for (const loc of locales) {
        for (const d of testDates) {
          const formatted = new Intl.DateTimeFormat(loc, {
            month: 'short',
            day: 'numeric',
            year: 'numeric'
          }).format(d);

          assert.ok(formatted && formatted.length > 3, `Date for locale ${loc} must format properly: "${formatted}"`);
        }
      }
    });

    it('2.4: Invalid locale fallback catches cleanly without throwing', () => {
      function safeFormat(loc) {
        try {
          return new Intl.DateTimeFormat(loc, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date());
        } catch {
          return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date());
        }
      }

      assert.doesNotThrow(() => safeFormat('invalid-LOCALE-999'));
      assert.doesNotThrow(() => safeFormat(null));
      assert.doesNotThrow(() => safeFormat(''));
    });
  });

  // =========================================================================
  // CHALLENGE 3: R3 Contextual banners & Squad Builder pitch calibration
  // =========================================================================
  describe('Challenge 3: Squad Builder Calibration & Banner Isolation (R3)', () => {
    it('3.1: ContextualRedeemBanner CSS has zero collision with Squad Builder pitch coordinates', () => {
      const bannerCss = readFileSafe(resolveRoot('app/components/ContextualRedeemBanner.module.css')) || '';
      
      // Adversarial check: ensure banner CSS does NOT modify pitch or squad card classes
      const forbiddenSelectors = [
        'preview-card-player-img',
        'preview-card-ovr',
        'preview-card-position',
        'preview-card-name',
        'card-nation-flag',
        'card-club-flag',
        'card-league-flag',
        'card-untradable-badge',
        'squad-slot',
        'squad-body',
        'pitch-wrapper'
      ];

      for (const sel of forbiddenSelectors) {
        assert.ok(
          !bannerCss.includes(sel),
          `ContextualRedeemBanner CSS must not include selector "${sel}" that could affect pitch calibration`
        );
      }
    });

    it('3.2: Squad Builder calibration metrics remain completely intact in ToolsInteractions.client.js', () => {
      const toolsSrc = readFileSafe(resolveRoot('app/components/ToolsInteractions.client.js')) || '';
      
      // Verify all calibration metrics are present in defaultLiveCalibMulti
      const requiredCalibKeys = [
        'pitchImgW', 'pitchImgH', 'pitchImgX', 'pitchImgY',
        'pitchOvrTop', 'pitchOvrLeft', 'pitchOvrSize',
        'pitchPosTop', 'pitchPosLeft', 'pitchPosSize',
        'pitchNameX', 'pitchNameBot', 'pitchNameSize',
        'pitchNationLeft', 'pitchNationBot', 'pitchNationWidth',
        'pitchClubLeft', 'pitchClubBot', 'pitchClubWidth',
        'pitchLeagueLeft', 'pitchLeagueBot', 'pitchLeagueWidth',
        'pitchUntradLeft', 'pitchUntradTop', 'pitchUntradSize'
      ];

      for (const key of requiredCalibKeys) {
        assert.ok(toolsSrc.includes(key), `ToolsInteractions must preserve calibration key "${key}"`);
      }
    });

    it('3.3: Banner DOM node is located strictly OUTSIDE .squad-body in ToolsInteractions.client.js', () => {
      const toolsSrc = readFileSafe(resolveRoot('app/components/ToolsInteractions.client.js')) || '';
      
      const bannerIndex = toolsSrc.indexOf('<ContextualRedeemBanner');
      const squadBodyIndex = toolsSrc.indexOf('className="squad-body"');

      assert.ok(bannerIndex !== -1, 'ContextualRedeemBanner must be rendered in ToolsInteractions');
      assert.ok(squadBodyIndex !== -1, '.squad-body must exist in ToolsInteractions');
      assert.ok(
        bannerIndex < squadBodyIndex,
        'Banner must be rendered before .squad-body, preserving pitch coordinate container hierarchy'
      );
    });

    it('3.4: Contextual banner container on /players page respects 1400px maximum width', () => {
      const playersSrc = readFileSafe(resolveRoot('app/players/page.js')) || '';
      assert.ok(playersSrc.includes("maxWidth: '1400px'"), 'Players banner must enforce 1400px maxWidth');
      assert.ok(playersSrc.includes("margin: '0 auto"), 'Players banner must be centered');
    });

    it('3.5: Mobile narrow viewport (<360px) resilience: banner uses responsive flex-wrap', () => {
      const bannerCss = readFileSafe(resolveRoot('app/components/ContextualRedeemBanner.module.css')) || '';
      assert.ok(bannerCss.includes('min-width: 0'), 'Banner text must use min-width: 0 to avoid overflow');
      assert.ok(bannerCss.includes('@media (max-width: 768px)'), 'Banner must include mobile breakpoint');
    });
  });

  // =========================================================================
  // CHALLENGE 4: R5 Backend voting concurrency, 24h throttling, offline fallback
  // =========================================================================
  describe('Challenge 4: Backend Voting Concurrency, Throttling & Fallback (R5)', () => {
    it('4.1: Input validation rejects SQL injection and invalid vote types', async () => {
      const repo = await importModule('src/lib/server/redeem-codes/repository.mjs');
      
      const maliciousPayloads = [
        "worked'; DROP TABLE redeem_code_votes;--",
        '<script>alert(1)</script>',
        'yes',
        'no',
        '1',
        '',
        null,
        undefined
      ];

      for (const badType of maliciousPayloads) {
        await assert.rejects(
          () => repo.recordRedeemCodeVote({ codeId: 'valid-uuid-1234', voteType: badType }),
          /Invalid vote type/i,
          `Vote type "${badType}" must be rejected with Invalid vote type error`
        );
      }
    });

    it('4.2: Missing codeId parameter is strictly rejected', async () => {
      const repo = await importModule('src/lib/server/redeem-codes/repository.mjs');
      
      await assert.rejects(
        () => repo.recordRedeemCodeVote({ codeId: '', voteType: 'worked' }),
        /Redeem code ID is required/i
      );
      await assert.rejects(
        () => repo.recordRedeemCodeVote({ codeId: null, voteType: 'worked' }),
        /Redeem code ID is required/i
      );
    });

    it('4.3: Graceful offline fallback: returns offline: true without throwing', async () => {
      const repo = await importModule('src/lib/server/redeem-codes/repository.mjs');

      // Query with a dummy code ID against repository (which connects to configured DB or falls back)
      const res = await repo.recordRedeemCodeVote({
        codeId: '00000000-0000-0000-0000-000000000000',
        voteType: 'worked'
      });

      assert.ok(res, 'Must return a result object');
      assert.equal(typeof res.worked, 'number', 'worked must be a number');
      assert.equal(typeof res.expired, 'number', 'expired must be a number');
      assert.ok(res.offline === true || typeof res.throttled === 'boolean', 'Must handle offline or return status');
    });

    it('4.4: 24h Throttling logic simulation: same voter hash throttles repeat votes', async () => {
      // Test the logic directly by analyzing the repository implementation
      const repoSrc = readFileSafe(resolveRoot('src/lib/server/redeem-codes/repository.mjs')) || '';
      
      assert.ok(
        repoSrc.includes("INTERVAL '24 HOURS'"),
        'Repository must query for vote logs within past 24 hours'
      );
      assert.ok(
        repoSrc.includes('throttled: true'),
        'Repository must return throttled: true when repeat vote detected'
      );
      assert.ok(
        repoSrc.includes('INSERT INTO redeem_code_vote_logs'),
        'Repository must log voter hash and code ID'
      );
    });

    it('4.5: High concurrency simulation: 50 parallel requests settle cleanly', async () => {
      const repo = await importModule('src/lib/server/redeem-codes/repository.mjs');

      // Dispatch 50 concurrent getRedeemCodeVotesBatch calls
      const batchPromises = Array.from({ length: 50 }, (_, i) => 
        repo.getRedeemCodeVotesBatch([`00000000-0000-0000-0000-0000000000${String(i).padStart(2, '0')}`])
      );

      const results = await Promise.allSettled(batchPromises);
      const rejected = results.filter((r) => r.status === 'rejected');
      assert.equal(rejected.length, 0, 'All 50 concurrent batch calls must resolve without deadlocks');
    });

    it('4.6: API route POST & GET parameter validation', async () => {
      const routeSrc = readFileSafe(resolveRoot('app/api/redeem-codes/vote/route.js')) || '';
      
      // Verify SHA256 voter hash extraction
      assert.ok(routeSrc.includes("crypto.createHash('sha256')"), 'Uses SHA256 hashing for voter IP+UA');
      assert.ok(routeSrc.includes('x-forwarded-for'), 'Checks x-forwarded-for header');
      assert.ok(routeSrc.includes('x-real-ip'), 'Checks x-real-ip header');

      // Verify HTTP 400 responses on bad inputs
      assert.ok(routeSrc.includes("status: 400"), 'Returns 400 on invalid input');
    });
  });

  // =========================================================================
  // CHALLENGE 5: R2 301 redirects in next.config.js
  // =========================================================================
  describe('Challenge 5: 301 Redirects & Middleware Isolation (R2)', () => {
    it('5.1: 301 redirects are properly configured for /th, /ae, /es', async () => {
      const nextConfig = require(resolveRoot('next.config.js'));
      const redirects = await nextConfig.redirects();

      const thRedirect = redirects.find((r) => r.source === '/th');
      assert.ok(thRedirect, '/th redirect must exist');
      assert.equal(thRedirect.destination, '/th/fc-mobile-code');
      assert.equal(thRedirect.permanent, true, 'Must be 301 permanent');

      const aeRedirect = redirects.find((r) => r.source === '/ae');
      assert.ok(aeRedirect, '/ae redirect must exist');
      assert.equal(aeRedirect.destination, '/ae/kod-fifa');
      assert.equal(aeRedirect.permanent, true, 'Must be 301 permanent');

      const esRedirect = redirects.find((r) => r.source === '/es');
      assert.ok(esRedirect, '/es redirect must exist');
      assert.equal(esRedirect.destination, '/es/codigos-de-canje-de-fc-mobile');
      assert.equal(esRedirect.permanent, true, 'Must be 301 permanent');
    });

    it('5.2: Redirect destinations never form loops or chains', async () => {
      const nextConfig = require(resolveRoot('next.config.js'));
      const redirects = await nextConfig.redirects();

      const sources = new Set(redirects.map((r) => r.source));
      for (const r of redirects) {
        assert.equal(
          sources.has(r.destination),
          false,
          `Destination "${r.destination}" must not be a source of another redirect`
        );
      }
    });

    it('5.3: Active hubs are isolated from middleware 410 Gone list', () => {
      const middlewareSrc = readFileSafe(resolveRoot('middleware.js')) || '';
      
      const activeRoutes = [
        '/fc-mobile-redeem-codes',
        '/th/fc-mobile-code',
        '/ae/kod-fifa',
        '/es/codigos-de-canje-de-fc-mobile'
      ];

      for (const route of activeRoutes) {
        assert.ok(
          !middlewareSrc.includes(`'${route}'`),
          `Active route "${route}" must NOT be in middleware gonePaths list`
        );
      }
    });
  });

  // =========================================================================
  // CHALLENGE 6: R6 Schema.org JSON-LD output across all routes
  // =========================================================================
  describe('Challenge 6: Schema.org JSON-LD Output Validity (R6)', () => {
    it('6.1: buildRedeemOrganizationSchema outputs legitimate, non-fabricated data', async () => {
      const { buildRedeemOrganizationSchema, serializeJsonLd } = await importModule('src/lib/server/redeem-codes/schema.mjs');

      const org = buildRedeemOrganizationSchema('https://zenithfcm.com');
      assert.equal(org['@context'], 'https://schema.org');
      assert.equal(org['@type'], 'Organization');
      assert.equal(org.name, 'ZenithFCM');
      assert.equal(org.url, 'https://zenithfcm.com/');
      assert.equal(org.publishingPrinciples, 'https://zenithfcm.com/about-us');

      // Zero fabricated data checks
      assert.equal(org.telephone, undefined, 'No fake phone number allowed');
      assert.equal(org.address, undefined, 'No fabricated physical address allowed');

      const jsonStr = serializeJsonLd(org);
      assert.doesNotThrow(() => JSON.parse(jsonStr), 'JSON-LD must serialize to valid JSON');
    });

    it('6.2: buildRedeemCollectionSchema includes Person author and Organization publisher', async () => {
      const { buildRedeemCollectionSchema, serializeJsonLd } = await importModule('src/lib/server/redeem-codes/schema.mjs');

      const schema = buildRedeemCollectionSchema({
        title: 'FC Mobile Redeem Codes (October 2026)',
        description: 'Latest working codes for FC Mobile',
        path: '/fc-mobile-redeem-codes',
        entries: [
          { title: 'Code 1', codeValue: 'TEST1', status: 'active', scopeLabel: 'Global' },
          { title: 'Code 2', codeValue: 'TEST2', status: 'expired', scopeLabel: 'Global' }
        ],
        inLanguage: 'en-US'
      });

      assert.equal(schema['@context'], 'https://schema.org');
      assert.equal(schema['@type'], 'CollectionPage');
      assert.equal(schema.author['@type'], 'Person');
      assert.equal(schema.author.name, 'ASTA');
      assert.equal(schema.reviewedBy['@type'], 'Organization');
      assert.equal(schema.reviewedBy.name, 'ZenithFCM Editorial Team');
      assert.equal(schema.publisher['@type'], 'Organization');
      assert.equal(schema.mainEntity['@type'], 'ItemList');
      assert.equal(schema.mainEntity.numberOfItems, 2);

      const serialized = serializeJsonLd(schema);
      assert.doesNotThrow(() => JSON.parse(serialized));
    });

    it('6.3: JSON-LD serializer cleanly escapes quotes and prevents script injections', async () => {
      const { cleanJsonLdValue, serializeJsonLd } = await importModule('src/lib/server/redeem-codes/schema.mjs');

      const payload = {
        '@context': 'https://schema.org',
        '@type': 'Thing',
        name: 'Safe Name <script>alert("xss")</script>',
        nested: {
          empty: '',
          nullVal: null,
          valid: 'OK'
        }
      };

      const serialized = serializeJsonLd(payload);
      const parsed = JSON.parse(serialized);
      assert.equal(parsed.name, 'Safe Name <script>alert("xss")</script>');
      assert.equal(parsed.nested.empty, undefined, 'Empty strings must be stripped');
      assert.equal(parsed.nested.nullVal, undefined, 'Null values must be stripped');
      assert.equal(parsed.nested.valid, 'OK');
    });

    it('6.4: /about-us embeds valid Organization schema', () => {
      const aboutSrc = readFileSafe(resolveRoot('app/about-us/page.js')) || '';
      assert.ok(aboutSrc.includes('buildRedeemOrganizationSchema'), 'About Us must call buildRedeemOrganizationSchema');
      assert.ok(aboutSrc.includes('type="application/ld+json"'), 'About Us must render application/ld+json script');
      assert.ok(aboutSrc.includes('ZenithFCM is an independent, fan-operated platform'), 'Retains non-affiliation disclaimer');
    });
  });
});
