import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import React from 'react';
import ReactDOMServer from 'react-dom/server';
import swc from 'next/dist/build/swc/index.js';

const ROOT = process.cwd();
const require = createRequire(import.meta.url);

function loadActivateadTopBannerModule() {
  const componentPath = path.join(ROOT, 'app/components/ActivateadTopBanner.js');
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
    band: 'band',
    frameWrap: 'frameWrap',
    frame: 'frame'
  };

  const localRequire = (specifier) => {
    if (specifier === './ActivateadTopBanner.module.css') return fakeStyles;
    return require(specifier);
  };

  const fn = vm.runInThisContext(
    `(function(exports, require, module, React) {\n${transformed.code}\n})`,
    { filename: componentPath }
  );
  fn(mod.exports, localRequire, mod, React);
  return mod.exports;
}

describe('ActivateadTopBanner', () => {
  it('renders isolated cross-origin iframe pointing to https://ads.zenithfcm.com/ with required sandbox flags', () => {
    const mod = loadActivateadTopBannerModule();
    const ActivateadTopBanner = mod.default;

    assert.equal(mod.ACTIVATEAD_IFRAME_URL, 'https://ads.zenithfcm.com/');
    assert.equal(
      mod.ACTIVATEAD_SANDBOX_FLAGS,
      'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation'
    );

    const html = ReactDOMServer.renderToStaticMarkup(React.createElement(ActivateadTopBanner));

    assert.match(html, /<aside[^>]*class="band activatead-top-banner"[^>]*aria-label="Sponsored advertisement"/);
    assert.match(html, /<iframe[^>]*src="https:\/\/ads\.zenithfcm\.com\/"/);
    assert.match(
      html,
      /sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation"/
    );
    assert.match(html, /referrerPolicy="strict-origin-when-cross-origin"/i);
    assert.ok(!/<script\b/i.test(html), 'Main site component must not inject third-party script tags directly');
  });

  it('mounts ActivateadTopBanner in the regional above-slot and preserves the 970x250 / 300x250 responsive CSS', () => {
    const siteChrome = fs.readFileSync(path.join(ROOT, 'app/components/SiteChrome.js'), 'utf8');
    const regionalSlots = fs.readFileSync(path.join(ROOT, 'app/components/RegionalBannerSlots.client.js'), 'utf8');
    const bannerCss = fs.readFileSync(path.join(ROOT, 'app/components/ActivateadTopBanner.module.css'), 'utf8');

    const aboveSlotIdx = siteChrome.indexOf('<RegionalAboveBanner');
    const headerIdx = siteChrome.indexOf('<header className="header">');
    const belowSlotIdx = siteChrome.indexOf('<RegionalBelowBanner');

    assert.ok(siteChrome.includes("RegionalAboveBanner"));
    assert.ok(regionalSlots.includes("if (showSeaSponsor)"));
    assert.ok(regionalSlots.includes('<ActivateadTopBanner />'));
    assert.ok(aboveSlotIdx !== -1, 'SiteChrome should render <RegionalAboveBanner />');
    assert.ok(headerIdx !== -1, 'SiteChrome should render <header className="header">');
    assert.ok(belowSlotIdx !== -1, 'SiteChrome should render <RegionalBelowBanner />');
    assert.ok(aboveSlotIdx < headerIdx, 'Regional above-banner must appear before the navbar header');
    assert.ok(headerIdx < belowSlotIdx, 'Regional below-banner must appear after the navbar header');

    assert.ok(bannerCss.includes('min(970px, 100%)'));
    assert.ok(bannerCss.includes('min(300px, 100%)'));
    assert.ok(bannerCss.includes('height: 250px;'));
    assert.ok(!bannerCss.includes('position: fixed'), 'Top billboard must stay non-sticky (normal flow)');
  });
});
