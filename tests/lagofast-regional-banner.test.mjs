import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  isSeaCountryCode,
  resolveVisitorCountryCode,
  VISITOR_COUNTRY_COOKIE
} from '../src/lib/visitor-region.mjs';

const ROOT = process.cwd();

describe('Lagofast regional banner', () => {
  it('identifies SEA countries and leaves unknown regions outside SEA', () => {
    for (const code of ['BN', 'KH', 'ID', 'LA', 'MY', 'MM', 'PH', 'SG', 'TH', 'TL', 'VN']) {
      assert.equal(isSeaCountryCode(code), true);
    }

    assert.equal(isSeaCountryCode('US'), false);
    assert.equal(isSeaCountryCode('XX'), false);
    assert.equal(isSeaCountryCode(''), false);
  });

  it('prefers proxy geolocation headers for visitor country', () => {
    const headers = new Headers({
      'cf-ipcountry': 'TH',
      'x-vercel-ip-country': 'US'
    });

    assert.equal(resolveVisitorCountryCode({ headers }), 'TH');
  });

  it('falls back to the existing visitor cookie when geolocation headers are unavailable', () => {
    const headers = new Headers({
      cookie: 'other=value; zenith_visitor_country=SG'
    });

    assert.equal(resolveVisitorCountryCode({ headers }), 'SG');
  });

  it('does not reject malformed country cookies', () => {
    const headers = new Headers({
      cookie: 'zenith_visitor_country=%E0%A4%A'
    });

    assert.equal(resolveVisitorCountryCode({ headers }), '');
  });

  it('uses Lagofast above outside SEA and below for active SEA sponsor campaigns', () => {
    const siteChrome = fs.readFileSync(path.join(ROOT, 'app/components/SiteChrome.js'), 'utf8');
    const regionalSlots = fs.readFileSync(path.join(ROOT, 'app/components/RegionalBannerSlots.client.js'), 'utf8');
    const middleware = fs.readFileSync(path.join(ROOT, 'middleware.js'), 'utf8');
    const lagofast = fs.readFileSync(path.join(ROOT, 'app/components/LagofastBanner.js'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'app/components/LagofastBanner.module.css'), 'utf8');

    assert.equal(VISITOR_COUNTRY_COOKIE, 'zenith_visitor_country');
    assert.match(middleware, /resolveVisitorCountryCode/);
    assert.match(middleware, /VISITOR_COUNTRY_COOKIE/);
    assert.ok(siteChrome.indexOf('<RegionalAboveBanner') < siteChrome.indexOf('<header className="header">'));
    assert.ok(siteChrome.indexOf('<header className="header">') < siteChrome.indexOf('<RegionalBelowBanner'));
    assert.match(regionalSlots, /showLagofastBelowNavbar/);
    assert.match(regionalSlots, /isSeaCountryCode\(visitorCountry\)/);
    assert.match(lagofast, /lagofast-fc-mobile-banner\.webp/);
    assert.match(lagofast, /LAGOFAST_TRACKING_URL/);
    assert.match(css, /width: min\(970px, 100%\)/);
    assert.match(css, /max-width: 767px/);
  });
});
