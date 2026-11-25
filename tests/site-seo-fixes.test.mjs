import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

describe('Homepage SEO, Player Card Links, Top-10 Freshness, and llms.txt', () => {
  it('buildHomeDefaultMetadata and buildHomeSchemas provide full OG, Twitter, Organization, and WebSite schema', async () => {
    const { buildHomeDefaultMetadata, buildHomeSchemas } = await import('../src/lib/server/home-seo.mjs');

    const meta = buildHomeDefaultMetadata('https://zenithfcm.com');
    assert.equal(meta.alternates?.canonical, '/');
    assert.equal(meta.openGraph?.url, 'https://zenithfcm.com');
    assert.equal(meta.openGraph?.type, 'website');
    assert.ok(meta.openGraph?.images?.[0]?.url?.includes('1024_banner_2_upload.webp'));
    assert.equal(meta.twitter?.card, 'summary_large_image');
    assert.ok(meta.twitter?.images?.[0]?.includes('1024_banner_2_upload.webp'));

    const schemas = buildHomeSchemas('https://zenithfcm.com');
    const types = schemas.map((s) => s['@type']);
    assert.ok(types.includes('Organization'));
    assert.ok(types.includes('WebSite'));
    const website = schemas.find((s) => s['@type'] === 'WebSite');
    assert.equal(website['@id'], 'https://zenithfcm.com/#website');
    assert.equal(website.url, 'https://zenithfcm.com/');
  });

  it('app/page.js wraps player cards in Link with aria-label and falls back to default H1', () => {
    const homeSource = fs.readFileSync(path.join(ROOT, 'app/page.js'), 'utf8');
    assert.ok(homeSource.includes('href={playerPath}'), 'player cards must be wrapped in Link href={playerPath}');
    assert.ok(homeSource.includes('dashboard-player-card-link'), 'player card Link class present');
    assert.ok(homeSource.includes('h1Heading || '), 'Homepage PageSeoH1 must have a non-empty fallback H1');

    const interactionsSource = fs.readFileSync(
      path.join(ROOT, 'app/components/HomeDashboardInteractions.client.js'),
      'utf8'
    );
    assert.ok(
      interactionsSource.includes("card.closest('a[href]')"),
      'HomeDashboardInteractions must skip JS push when card is inside an <a href> link'
    );
  });

  it('top-10 SEO helper refreshes stale Month YYYY strings and builds BreadcrumbList + ItemList schemas', async () => {
    const { applyTopTenFreshDates, buildTopTenSchemas, refreshTopTenMonthYear } = await import(
      '../src/lib/server/top-10/seo.mjs'
    );

    const novDate = new Date('2026-11-25T12:00:00Z');
    assert.equal(
      refreshTopTenMonthYear('Top 10 Best ST in FC Mobile 26: Meta Rankings (October 2026)', novDate),
      'Top 10 Best ST in FC Mobile 26: Meta Rankings (November 2026)'
    );
    assert.equal(
      refreshTopTenMonthYear('Discover the best ST players for September 2026.', novDate),
      'Discover the best ST players for November 2026.'
    );

    const updatedMeta = applyTopTenFreshDates(
      {
        title: 'Top 10 Best ST (October 2026)',
        description: 'Best ST for September 2026',
        openGraph: { title: 'Top 10 Best ST (October 2026)', description: 'Best ST for September 2026' },
        twitter: { title: 'Top 10 Best ST (October 2026)', description: 'Best ST for September 2026' }
      },
      novDate
    );
    assert.equal(updatedMeta.title, 'Top 10 Best ST (November 2026)');
    assert.equal(updatedMeta.description, 'Best ST for November 2026');
    assert.equal(updatedMeta.openGraph.title, 'Top 10 Best ST (November 2026)');
    assert.equal(updatedMeta.twitter.description, 'Best ST for November 2026');

    const schemas = buildTopTenSchemas({
      pos: 'ST',
      title: 'Top 10 Best ST (November 2026)',
      description: 'Top strikers',
      rankings: [
        { rank: 1, player: { playerId: '123', name: 'Ronaldo Nazário', ovr: 124 } },
        { rank: 2, player: { playerId: '456', name: 'Mbappé', ovr: 122 } }
      ],
      siteUrl: 'https://zenithfcm.com'
    });
    assert.deepEqual(
      schemas.map((s) => s['@type']),
      ['BreadcrumbList', 'ItemList']
    );
    assert.equal(schemas[1].numberOfItems, 2);
    assert.equal(schemas[1].itemListElement[0].position, 1);
    assert.ok(schemas[1].itemListElement[0].url.includes('/player/'));
  });

  it('public/llms.txt contains no broken /market, /terms-of-service, or /top-10 redirect links', () => {
    const llms = fs.readFileSync(path.join(ROOT, 'public/llms.txt'), 'utf8');
    assert.ok(!llms.includes('https://zenithfcm.com/market'), '/market 404 link must be removed');
    assert.ok(!llms.includes('https://zenithfcm.com/terms-of-service'), '/terms-of-service 404 link must be fixed');
    assert.ok(!/https:\/\/zenithfcm\.com\/top-10(?![/\w-])/.test(llms), 'bare /top-10 redirect link must point to /top-10/st');
    assert.ok(llms.includes('https://zenithfcm.com/terms-and-conditions'), 'valid terms-and-conditions URL present');
    assert.ok(llms.includes('https://zenithfcm.com/top-10/st'), 'valid /top-10/st URL present');
    assert.ok(!llms.includes('60,000+'), 'player count should match 10,000+ indexed cards');
  });
});
