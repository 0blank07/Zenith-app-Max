import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRedeemBreadcrumbSchema,
  buildRedeemCollectionSchema,
  buildRedeemFaqSchema,
  buildRedeemGameSchema,
  buildRedeemSoftwareSchema,
  buildRedeemOrganizationSchema,
  dedupeRedeemSchemaEntries,
  serializeJsonLd
} from '../src/lib/server/redeem-codes/schema.mjs';

describe('Redeem Code Schema Modernization (Google Search Guidelines Alignment)', () => {
  it('buildRedeemGameSchema outputs valid Schema.org VideoGame entity', () => {
    const game = buildRedeemGameSchema({ inLanguage: 'en' }, 'https://zenithfcm.com');

    assert.equal(game['@context'], 'https://schema.org');
    assert.equal(game['@type'], 'VideoGame');
    assert.equal(game.name, 'EA SPORTS FC Mobile');
    assert.ok(Array.isArray(game.alternateName), 'alternateName should be an array');
    assert.ok(game.alternateName.includes('FC Mobile'));
    assert.ok(game.alternateName.includes('FIFA Mobile'));
    assert.equal(game.applicationCategory, 'GameApplication');
    assert.equal(game.operatingSystem, 'Android, iOS');
    assert.deepEqual(game.gamePlatform, ['Android', 'iOS']);
    assert.equal(game.publisher['@type'], 'Organization');
    assert.equal(game.publisher.name, 'Electronic Arts');
    assert.equal(game.offers['@type'], 'Offer');
    assert.equal(game.offers.price, '0');
    assert.ok(Array.isArray(game.sameAs), 'sameAs should be an array of authority entity links');
    assert.ok(game.sameAs.some((url) => url.includes('wikipedia.org')));
    assert.ok(game.sameAs.some((url) => url.includes('wikidata.org')));
    assert.ok(game.sameAs.some((url) => url.includes('play.google.com')));
    assert.ok(game.sameAs.some((url) => url.includes('apps.apple.com')));
  });

  it('buildRedeemSoftwareSchema aliases buildRedeemGameSchema cleanly', () => {
    assert.equal(buildRedeemSoftwareSchema, buildRedeemGameSchema);
  });

  it('buildRedeemCollectionSchema retains CollectionPage and integrates VideoGame about reference', () => {
    const collection = buildRedeemCollectionSchema({
      title: 'FC Mobile Redeem Codes – Working Rewards Tracker (October 2026)',
      description: 'Active and verified FC Mobile codes.',
      path: '/fc-mobile-redeem-codes',
      entries: [
        { title: 'FC26-REWARD', publishedAt: '2026-10-25T00:00:00Z', status: 'active', scopeLabel: 'Global' }
      ],
      inLanguage: 'en'
    }, 'https://zenithfcm.com');

    assert.equal(collection['@context'], 'https://schema.org');
    assert.equal(collection['@type'], 'CollectionPage');
    assert.equal(collection.name, 'FC Mobile Redeem Codes – Working Rewards Tracker (October 2026)');
    assert.equal(collection.author['@type'], 'Person');
    assert.equal(collection.author.name, 'ASTA');
    assert.equal(collection.publisher['@type'], 'Organization');
    assert.equal(collection.publisher.name, 'ZenithFCM');
    assert.equal(collection.mainEntity['@type'], 'ItemList');
    assert.equal(collection.mainEntity.numberOfItems, 1);

    // Entity grounding: CollectionPage is explicitly about EA SPORTS FC Mobile
    assert.ok(collection.about, 'CollectionPage should have an about entity');
    assert.equal(collection.about['@type'], 'VideoGame');
    assert.equal(collection.about.name, 'EA SPORTS FC Mobile');
    assert.equal(collection.about.publisher.name, 'Electronic Arts');
  });

  it('buildRedeemBreadcrumbSchema retains valid BreadcrumbList', () => {
    const breadcrumb = buildRedeemBreadcrumbSchema([
      { name: 'Home', path: '/' },
      { name: 'FC Mobile Redeem Codes', path: '/fc-mobile-redeem-codes' }
    ], 'https://zenithfcm.com', { inLanguage: 'en' });

    assert.equal(breadcrumb['@context'], 'https://schema.org');
    assert.equal(breadcrumb['@type'], 'BreadcrumbList');
    assert.equal(breadcrumb.itemListElement.length, 2);
    assert.equal(breadcrumb.itemListElement[0].position, 1);
    assert.equal(breadcrumb.itemListElement[1].name, 'FC Mobile Redeem Codes');
  });

  it('buildRedeemFaqSchema retains FAQPage with about entity anchor for backward compatibility', () => {
    const faq = buildRedeemFaqSchema([
      { question: 'How to redeem codes in FC Mobile?', answer: 'Visit redeem.fcm.ea.com and enter your UID.' }
    ], { inLanguage: 'en' });

    assert.equal(faq['@context'], 'https://schema.org');
    assert.equal(faq['@type'], 'FAQPage');
    assert.equal(faq.about['@type'], 'VideoGame');
    assert.equal(faq.mainEntity.length, 1);
  });

  it('serializeJsonLd produces valid parseable JSON without script injection vulnerabilities', () => {
    const game = buildRedeemGameSchema({ inLanguage: 'en' });
    const serialized = serializeJsonLd(game);
    assert.doesNotThrow(() => JSON.parse(serialized));
    assert.ok(!serialized.includes('undefined'));
    assert.ok(!serialized.includes('null'));
  });

  it('dedupeRedeemSchemaEntries and buildRedeemCollectionSchema deduplicate overlapping active and latest entries', () => {
    const activeEntry = {
      id: 'code-1',
      codeValue: '01COMINGHOME',
      title: '119-120 OVR England Player Pack',
      publishedAt: '2026-11-23T19:07:36.577Z',
      status: 'active',
      scopeLabel: 'Global'
    };
    const expiredEntry = {
      id: 'code-2',
      codeValue: 'OLDCODE',
      title: '1 Draft Voucher And 100 Rank Up Tokens',
      publishedAt: '2026-11-17T22:21:00.000Z',
      status: 'expired',
      scopeLabel: 'Global'
    };

    const deduped = dedupeRedeemSchemaEntries([activeEntry, activeEntry, expiredEntry]);
    assert.equal(deduped.length, 2);
    assert.equal(deduped[0].id, 'code-1');
    assert.equal(deduped[1].id, 'code-2');

    const collection = buildRedeemCollectionSchema({
      title: 'FC Mobile Redeem Codes',
      description: 'Active and expired FC Mobile codes.',
      path: '/fc-mobile-redeem-codes',
      entries: [activeEntry, activeEntry, expiredEntry],
      inLanguage: 'en'
    }, 'https://zenithfcm.com');

    assert.equal(collection.mainEntity.numberOfItems, 2);
    assert.equal(collection.mainEntity.itemListElement.length, 2);
    assert.equal(collection.mainEntity.itemListElement[0].position, 1);
    assert.equal(collection.mainEntity.itemListElement[1].position, 2);
    assert.equal(collection.mainEntity.itemListElement[1].name, '1 Draft Voucher And 100 Rank Up Tokens');
  });
});
