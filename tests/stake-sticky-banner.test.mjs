import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import React from 'react';
import ReactDOMServer from 'react-dom/server';
import sharp from 'sharp';
import swc from 'next/dist/build/swc/index.js';
import * as visitorRegion from '../src/lib/visitor-region.mjs';

const ROOT = process.cwd();
const require = createRequire(import.meta.url);

function loadStakeStickyBannerModule() {
  const componentPath = path.join(ROOT, 'app/components/StakeStickyBanner.js');
  const source = fs.readFileSync(componentPath, 'utf8');
  const transformed = swc.transformSync(source, {
    jsc: {
      parser: { syntax: 'ecmascript', jsx: true },
      transform: { react: { runtime: 'classic', pragma: 'React.createElement', pragmaFrag: 'React.Fragment' } }
    },
    module: { type: 'commonjs' }
  });

  const mod = { exports: {} };
  const fakeStyles = {
    dock: 'dock',
    bannerLink: 'bannerLink',
    picture: 'picture',
    bannerImage: 'bannerImage'
  };

  const localRequire = (specifier) => {
    if (specifier === './StakeStickyBanner.module.css') return fakeStyles;
    if (specifier === '../../src/lib/visitor-region.mjs') return visitorRegion;
    return require(specifier);
  };

  const fn = vm.runInThisContext(
    `(function(exports, require, module, React) {\n${transformed.code}\n})`,
    { filename: componentPath }
  );
  fn(mod.exports, localRequire, mod, React);
  return mod.exports;
}

function loadGeoRouteModule() {
  const routePath = path.join(ROOT, 'app/api/geo/route.js');
  const source = fs.readFileSync(routePath, 'utf8');
  const transformed = swc.transformSync(source, {
    jsc: {
      parser: { syntax: 'ecmascript' }
    },
    module: { type: 'commonjs' }
  });

  const mod = { exports: {} };
  const localRequire = (specifier) => {
    if (specifier === '../../../src/lib/visitor-region.mjs') return visitorRegion;
    return require(specifier);
  };

  const fn = vm.runInThisContext(
    `(function(exports, require, module) {\n${transformed.code}\n})`,
    { filename: routePath }
  );
  fn(mod.exports, localRequire, mod);
  return mod.exports;
}

describe('StakeStickyBanner', () => {
  it('renders exclusive Stake tracking link with sponsored/noopener attributes and responsive picture sources for allowed regions', () => {
    const mod = loadStakeStickyBannerModule();
    const StakeStickyBanner = mod.default;

    assert.equal(mod.STAKE_TRACKING_URL, 'https://stake.ac/?c=ZenithFCM');

    const html = ReactDOMServer.renderToStaticMarkup(
      React.createElement(StakeStickyBanner, { initialVisitorCountry: 'US' })
    );

    assert.match(html, /<aside[^>]*class="dock stake-sticky-banner"[^>]*aria-label="Official partner promotion"/);
    assert.match(
      html,
      /<a[^>]*href="https:\/\/stake\.ac\/\?c=ZenithFCM"[^>]*target="_blank"[^>]*rel="sponsored noopener noreferrer"/
    );

    // Reduced-motion static fallbacks come before animated GIF sources
    assert.match(
      html,
      /<source[^>]*media="\(prefers-reduced-motion: reduce\) and \(max-width: 767px\)"[^>]*srcSet="\/assets\/images\/partners\/stake-sports-320x50\.png"[^>]*width="320"[^>]*height="50"/i
    );
    assert.match(
      html,
      /<source[^>]*media="\(prefers-reduced-motion: reduce\) and \(min-width: 768px\)"[^>]*srcSet="\/assets\/images\/partners\/stake-sports-728x90\.png"[^>]*width="728"[^>]*height="90"/i
    );

    // Animated mobile (320x50) and desktop (728x90) creatives
    assert.match(
      html,
      /<source[^>]*media="\(max-width: 767px\)"[^>]*srcSet="\/assets\/images\/partners\/stake-sports-320x50\.gif"[^>]*width="320"[^>]*height="50"/i
    );
    assert.match(
      html,
      /<img[^>]*src="\/assets\/images\/partners\/stake-sports-728x90\.gif"[^>]*width="728"[^>]*height="90"/i
    );

    // Permanent tenancy placement: no dismiss button
    assert.ok(!/<button\b/i.test(html), 'Permanent sticky footer banner should not render a close button');
  });

  it('ships exact 320x50 and 728x90 banner files in both assets/ and public/assets/', async () => {
    const expectedAssets = [
      { rel: 'images/partners/stake-sports-320x50.gif', width: 320, height: 50, format: 'gif' },
      { rel: 'images/partners/stake-sports-320x50.png', width: 320, height: 50, format: 'png' },
      { rel: 'images/partners/stake-sports-728x90.gif', width: 728, height: 90, format: 'gif' },
      { rel: 'images/partners/stake-sports-728x90.png', width: 728, height: 90, format: 'png' }
    ];

    for (const asset of expectedAssets) {
      for (const baseDir of ['assets', 'public/assets']) {
        const fullPath = path.join(ROOT, baseDir, asset.rel);
        assert.ok(fs.existsSync(fullPath), `Missing banner asset: ${fullPath}`);
        const metadata = await sharp(fullPath).metadata();
        assert.equal(metadata.width, asset.width, `${fullPath} width mismatch`);
        assert.equal(metadata.height, asset.height, `${fullPath} height mismatch`);
        assert.equal(metadata.format, asset.format, `${fullPath} format mismatch`);
      }
    }
  });

  it('fails closed during SSR, for India (IN), and for unknown/invalid country codes', () => {
    const mod = loadStakeStickyBannerModule();
    const StakeStickyBanner = mod.default;

    for (const country of [undefined, '', '   ', 'IN', 'in', ' In ', 'XX', 'T1', 'ZZZ', '12']) {
      const props = country === undefined ? {} : { initialVisitorCountry: country };
      const html = ReactDOMServer.renderToStaticMarkup(React.createElement(StakeStickyBanner, props));
      assert.equal(html, '', `Expected StakeStickyBanner to hide for country=${JSON.stringify(country)}`);
    }

    for (const country of ['US', 'GB', 'DE', 'br', 'SG', 'TH']) {
      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(StakeStickyBanner, { initialVisitorCountry: country })
      );
      assert.match(html, /stake-sticky-banner/, `Expected StakeStickyBanner to render for country=${country}`);
    }
  });

  it('exports shouldShowStakeBanner and readVisitorCountryCookie helpers from visitor-region', () => {
    assert.equal(typeof visitorRegion.shouldShowStakeBanner, 'function');
    assert.equal(typeof visitorRegion.readVisitorCountryCookie, 'function');

    assert.equal(visitorRegion.shouldShowStakeBanner('IN'), false);
    assert.equal(visitorRegion.shouldShowStakeBanner('in'), false);
    assert.equal(visitorRegion.shouldShowStakeBanner('XX'), false);
    assert.equal(visitorRegion.shouldShowStakeBanner('T1'), false);
    assert.equal(visitorRegion.shouldShowStakeBanner(''), false);
    assert.equal(visitorRegion.shouldShowStakeBanner(null), false);
    assert.equal(visitorRegion.shouldShowStakeBanner('US'), true);
    assert.equal(visitorRegion.shouldShowStakeBanner('gb'), true);

    assert.equal(visitorRegion.readVisitorCountryCookie('a=1; zenith_visitor_country=IN; b=2'), 'IN');
    assert.equal(visitorRegion.readVisitorCountryCookie('a=1; zenith_visitor_country=us'), 'US');
    assert.equal(visitorRegion.readVisitorCountryCookie('zenith_visitor_country=%E0%A4%A'), '');
    assert.equal(visitorRegion.readVisitorCountryCookie('other=value'), '');
  });

  it('mounts StakeStickyBanner inside SiteChrome, keeps dock clearance CSS, and syncs metrics in StakeStickyBanner', () => {
    const siteChrome = fs.readFileSync(path.join(ROOT, 'app/components/SiteChrome.js'), 'utf8');
    const siteChromeInteractions = fs.readFileSync(path.join(ROOT, 'app/components/SiteChromeInteractions.client.js'), 'utf8');
    const stakeBanner = fs.readFileSync(path.join(ROOT, 'app/components/StakeStickyBanner.js'), 'utf8');
    const globalsCss = fs.readFileSync(path.join(ROOT, 'app/globals.css'), 'utf8');
    const bannerCss = fs.readFileSync(path.join(ROOT, 'app/components/StakeStickyBanner.module.css'), 'utf8');

    assert.ok(siteChrome.includes("import StakeStickyBanner from './StakeStickyBanner';"));
    assert.ok(siteChrome.includes('<StakeStickyBanner />'));
    assert.match(stakeBanner, /^'use client';/);
    assert.match(stakeBanner, /ResizeObserver/);
    assert.match(stakeBanner, /\/api\/geo/);
    assert.match(stakeBanner, /cache:\s*'no-store'/);
    assert.match(stakeBanner, /AbortController/);
    assert.ok(!siteChromeInteractions.includes('.stake-sticky-banner'));
    assert.ok(globalsCss.includes('html:has(.stake-sticky-banner)'));
    assert.ok(globalsCss.includes('scroll-padding-bottom'));
    assert.ok(bannerCss.includes('var(--zenith-mobile-nav-height'));
    assert.ok(bannerCss.includes('aspect-ratio: 728 / 90;'));
    assert.ok(bannerCss.includes('aspect-ratio: 320 / 50;'));
  });
});

describe('GET /api/geo', () => {
  it('returns uncached visitor country and sets the visitor cookie for valid 2-letter codes', async () => {
    const geoRoutePath = path.join(ROOT, 'app/api/geo/route.js');
    assert.ok(fs.existsSync(geoRoutePath), 'Expected app/api/geo/route.js to exist');

    const geoRoute = loadGeoRouteModule();
    assert.equal(geoRoute.dynamic, 'force-dynamic');
    assert.equal(geoRoute.revalidate, 0);
    assert.equal(typeof geoRoute.GET, 'function');

    const makeRequest = (headers, url = 'https://zenithfcm.com/api/geo') => ({
      headers: new Headers(headers),
      nextUrl: new URL(url)
    });

    const indiaRes = await geoRoute.GET(makeRequest({ 'cf-ipcountry': 'in' }));
    assert.equal(indiaRes.status, 200);
    assert.match(indiaRes.headers.get('cache-control') || '', /private/i);
    assert.match(indiaRes.headers.get('cache-control') || '', /no-store/i);
    assert.match(indiaRes.headers.get('set-cookie') || '', /zenith_visitor_country=IN/);
    assert.deepEqual(await indiaRes.json(), { country: 'IN' });

    const usRes = await geoRoute.GET(makeRequest({ 'cf-ipcountry': 'US' }));
    assert.equal(usRes.status, 200);
    assert.match(usRes.headers.get('set-cookie') || '', /zenith_visitor_country=US/);
    assert.deepEqual(await usRes.json(), { country: 'US' });

    for (const badHeader of [{}, { 'cf-ipcountry': 'XX' }, { 'cf-ipcountry': 'T1' }, { 'cf-ipcountry': 'INVALID' }]) {
      const res = await geoRoute.GET(makeRequest(badHeader));
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('set-cookie'), null);
      assert.deepEqual(await res.json(), { country: '' });
    }
  });
});
