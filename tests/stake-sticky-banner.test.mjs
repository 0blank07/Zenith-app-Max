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
    return require(specifier);
  };

  const fn = vm.runInThisContext(
    `(function(exports, require, module, React) {\n${transformed.code}\n})`,
    { filename: componentPath }
  );
  fn(mod.exports, localRequire, mod, React);
  return mod.exports;
}

describe('StakeStickyBanner', () => {
  it('renders exclusive Stake tracking link with sponsored/noopener attributes and responsive picture sources', () => {
    const mod = loadStakeStickyBannerModule();
    const StakeStickyBanner = mod.default;

    assert.equal(mod.STAKE_TRACKING_URL, 'https://stake.ac/?c=ZenithFCM');

    const html = ReactDOMServer.renderToStaticMarkup(React.createElement(StakeStickyBanner));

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

  it('mounts StakeStickyBanner inside SiteChrome and reserves bottom dock clearance in globals.css', () => {
    const siteChrome = fs.readFileSync(path.join(ROOT, 'app/components/SiteChrome.js'), 'utf8');
    const globalsCss = fs.readFileSync(path.join(ROOT, 'app/globals.css'), 'utf8');
    const bannerCss = fs.readFileSync(path.join(ROOT, 'app/components/StakeStickyBanner.module.css'), 'utf8');

    assert.ok(siteChrome.includes("import StakeStickyBanner from './StakeStickyBanner';"));
    assert.ok(siteChrome.includes('<StakeStickyBanner />'));
    assert.ok(globalsCss.includes('html:has(.stake-sticky-banner)'));
    assert.ok(globalsCss.includes('scroll-padding-bottom'));
    assert.ok(bannerCss.includes('var(--zenith-mobile-nav-height'));
    assert.ok(bannerCss.includes('aspect-ratio: 728 / 90;'));
    assert.ok(bannerCss.includes('aspect-ratio: 320 / 50;'));
  });
});
