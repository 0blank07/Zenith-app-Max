import { test, describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';

if (typeof React.cache !== 'function') {
  React.cache = (fn) => fn;
}

let getRedeemLatestModifiedDates;
let invalidateRedeemLastModifiedCache;
let buildRedeemRevalidationPaths;
let buildRedeemVoteRevalidationPaths;
let getStaticEntries;

before(async () => {
  const repo = await import('../src/lib/server/redeem-codes/repository.mjs');
  getRedeemLatestModifiedDates = repo.getRedeemLatestModifiedDates;
  invalidateRedeemLastModifiedCache = repo.invalidateRedeemLastModifiedCache;

  const reval = await import('../src/lib/server/redeem-codes/revalidation.mjs');
  buildRedeemRevalidationPaths = reval.buildRedeemRevalidationPaths;
  buildRedeemVoteRevalidationPaths = reval.buildRedeemVoteRevalidationPaths;

  const sitemap = await import('../app/sitemap-logic.js');
  getStaticEntries = sitemap.getStaticEntries;
});

describe('Dynamic Last-Modified and Sitemap <lastmod> for Redeem Codes', () => {
  it('getRedeemLatestModifiedDates returns valid Date objects with fallbacks', async () => {
    invalidateRedeemLastModifiedCache();
    const dates = await getRedeemLatestModifiedDates();

    assert.ok(dates['/fc-mobile-redeem-codes'] instanceof Date, 'global route has Date');
    assert.ok(dates['/th/fc-mobile-code'] instanceof Date, 'th route has Date');
    assert.ok(dates['/ae/kod-fifa'] instanceof Date, 'ae route has Date');
    assert.ok(dates['/es/codigos-fc-mobile'] instanceof Date, 'es route has Date');
    assert.ok(dates.latest instanceof Date, 'latest has Date');
    assert.ok(!Number.isNaN(dates.latest.getTime()), 'date is valid');
  });

  it('getStaticEntries injects dynamic lastModified dates for redeem routes and excludes 410 paths', () => {
    const fallbackDate = new Date('2026-01-01T00:00:00Z');
    const customGlobalDate = new Date('2026-10-11T20:30:00Z');
    const customThDate = new Date('2026-10-11T21:00:00Z');

    const redeemMap = {
      '/fc-mobile-redeem-codes': customGlobalDate,
      '/th/fc-mobile-code': customThDate
    };

    const entries = getStaticEntries(fallbackDate, redeemMap);
    const entryMap = Object.fromEntries(entries.map((e) => [new URL(e.url).pathname, e]));

    // Verify active redeem routes exist and have custom dates
    assert.ok(entryMap['/fc-mobile-redeem-codes'], '/fc-mobile-redeem-codes must be in sitemap');
    assert.equal(
      entryMap['/fc-mobile-redeem-codes'].lastModified.toISOString(),
      customGlobalDate.toISOString(),
      'global redeem sitemap reflects custom lastModified'
    );

    assert.ok(entryMap['/th/fc-mobile-code'], '/th/fc-mobile-code must be in sitemap');
    assert.equal(
      entryMap['/th/fc-mobile-code'].lastModified.toISOString(),
      customThDate.toISOString(),
      'thailand redeem sitemap reflects custom lastModified'
    );

    assert.ok(entryMap['/ae/kod-fifa'], '/ae/kod-fifa must be in sitemap');
    assert.ok(entryMap['/es/codigos-fc-mobile'], '/es/codigos-fc-mobile must be in sitemap');

    // Verify dead 410 paths are removed from sitemap
    assert.equal(entryMap['/es/codigos-de-canje-de-fc-mobile'], undefined, '410 path should not be in sitemap');
    assert.equal(entryMap['/fc-mobile-redeem-codes-today'], undefined, '410 path should not be in sitemap');
    assert.equal(entryMap['/in/fc-mobile-redeem-codes'], undefined, '410 path should not be in sitemap');
    assert.equal(entryMap['/id/kode-redeem-fc-mobile'], undefined, '410 path should not be in sitemap');
    assert.equal(entryMap['/my/fc-mobile-redeem-codes'], undefined, '410 path should not be in sitemap');
    assert.equal(entryMap['/vn/code-fc-mobile-vn'], undefined, '410 path should not be in sitemap');
    assert.equal(entryMap['/ph/ea-fc-mobile-redeem-codes'], undefined, '410 path should not be in sitemap');
    assert.equal(entryMap['/us/ea-redeem-codes'], undefined, '410 path should not be in sitemap');
    assert.equal(entryMap['/shard-calculator'], undefined, 'shard-calculator should not be in sitemap');
  });

  it('buildRedeemVoteRevalidationPaths returns all redeem routes, sitemaps, and internal API', () => {
    const paths = buildRedeemVoteRevalidationPaths();
    assert.ok(paths.includes('/sitemap.xml'), 'includes /sitemap.xml');
    assert.ok(paths.includes('/sitemap/0'), 'includes /sitemap/0');
    assert.ok(paths.includes('/sitemap/0.xml'), 'includes /sitemap/0.xml');
    assert.ok(paths.includes('/api/internal/redeem-last-modified'), 'includes /api/internal/redeem-last-modified');
    assert.ok(paths.includes('/fc-mobile-redeem-codes'), 'includes /fc-mobile-redeem-codes');
    assert.ok(paths.includes('/th/fc-mobile-code'), 'includes /th/fc-mobile-code');
    assert.ok(paths.includes('/ae/kod-fifa'), 'includes /ae/kod-fifa');
    assert.ok(paths.includes('/es/codigos-fc-mobile'), 'includes /es/codigos-fc-mobile');
  });

  it('buildRedeemRevalidationPaths includes sitemaps and internal API route', () => {
    const paths = buildRedeemRevalidationPaths();
    assert.ok(paths.includes('/sitemap.xml'));
    assert.ok(paths.includes('/sitemap/0'));
    assert.ok(paths.includes('/sitemap/0.xml'));
    assert.ok(paths.includes('/api/internal/redeem-last-modified'));
    assert.ok(paths.includes('/fc-mobile-redeem-codes'));
  });
});
