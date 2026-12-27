import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clearEntityNameCache,
  enrichCardSnapshots,
  extractEntityIdFromSnapshot,
  isUnresolvedEntityName
} from '../src/lib/server/pack-opener/entity-names.mjs';

test('isUnresolvedEntityName flags Unknown placeholders, IDs, and prefixes while keeping real names', () => {
  assert.equal(isUnresolvedEntityName(''), true);
  assert.equal(isUnresolvedEntityName('Unknown'), true);
  assert.equal(isUnresolvedEntityName('Unknown (club 52)'), true);
  assert.equal(isUnresolvedEntityName('Unknown (nation 70)'), true);
  assert.equal(isUnresolvedEntityName('Unknown (league 2070)'), true);
  assert.equal(isUnresolvedEntityName('52'), true);
  assert.equal(isUnresolvedEntityName('TeamName_52'), true);
  assert.equal(isUnresolvedEntityName('NationName_70'), true);
  assert.equal(isUnresolvedEntityName('LeagueName_2070'), true);

  assert.equal(isUnresolvedEntityName('AS Roma'), false);
  assert.equal(isUnresolvedEntityName('Canada'), false);
  assert.equal(isUnresolvedEntityName('Premier League'), false);
  assert.equal(isUnresolvedEntityName('1. FC Köln'), false);
});

test('extractEntityIdFromSnapshot reads IDs from placeholder text or CDN URLs', () => {
  assert.equal(
    extractEntityIdFromSnapshot({ club: 'Unknown (club 52)', clubFlag: '' }, 'club'),
    '52'
  );
  assert.equal(
    extractEntityIdFromSnapshot({
      club: 'Unknown',
      clubFlag: 'https://images.zenithfcm.com/club-unknown-club-112638.png'
    }, 'club'),
    '112638'
  );
  assert.equal(
    extractEntityIdFromSnapshot({ nation: 'NationName_70' }, 'nation'),
    '70'
  );
  assert.equal(
    extractEntityIdFromSnapshot({ league: 'Serie A', leagueImage: 'https://images.zenithfcm.com/league-serie-a.png' }, 'league'),
    ''
  );
});

test('enrichCardSnapshots resolves exact IDs, twins, and propagates learned (type, id) while preserving flag URLs', async () => {
  clearEntityNameCache();
  const requestedUrls = [];
  const fakeFetch = async (url) => {
    requestedUrls.push(String(url));
    if (String(url).includes('q=Dybala')) {
      return {
        ok: true,
        json: async () => ({
          results: [
            {
              player_id: 24055970,
              name: 'Dybala',
              ovr: 120,
              event: 'SS27',
              team: 'AS Roma',
              league: 'Serie A',
              nation_region: 'Argentina'
            }
          ]
        })
      };
    }
    if (String(url).includes('q=Etheridge')) {
      return {
        ok: true,
        json: async () => ({
          results: [
            {
              player_id: 24055988, // tradable twin of 24055987
              name: 'Etheridge',
              ovr: 122,
              event: 'SS27',
              team: 'Buriram United',
              league: 'Thailand League',
              nation_region: 'Philippines'
            }
          ]
        })
      };
    }
    return {
      ok: true,
      json: async () => ({ results: [] })
    };
  };

  const snapshots = [
    {
      playerId: '24055970',
      name: 'Dybala',
      ovr: 120,
      eventName: 'SS27',
      club: 'Unknown (club 52)',
      clubFlag: 'https://images.zenithfcm.com/club-unknown-club-52.png',
      league: 'Serie A',
      leagueImage: 'https://images.zenithfcm.com/league-serie-a.png',
      nation: 'Argentina',
      nationFlag: 'https://images.zenithfcm.com/nation-argentina.png'
    },
    {
      playerId: '24055987',
      name: 'Etheridge',
      ovr: 122,
      eventName: 'SS27',
      club: 'Unknown (club 112638)',
      clubFlag: 'https://images.zenithfcm.com/club-unknown-club-112638.png',
      league: 'Unknown (league 2070)',
      leagueImage: 'https://images.zenithfcm.com/league-unknown-league-2070.png',
      nation: 'Unknown (nation 181)',
      nationFlag: 'https://images.zenithfcm.com/nation-unknown-nation-181.png'
    },
    {
      // Shares club 52 with Dybala — should resolve automatically via learned (club, 52) map.
      playerId: '99999999',
      name: 'Unlisted Roma Card',
      ovr: 118,
      eventName: 'SS27',
      club: 'Unknown (club 52)',
      clubFlag: 'https://images.zenithfcm.com/club-unknown-club-52.png',
      league: 'Serie A',
      nation: 'Italy'
    }
  ];

  const enriched = await enrichCardSnapshots(snapshots, {
    fetchImpl: fakeFetch,
    baseUrl: 'https://example.test/api',
    nowMs: 1_000_000
  });

  assert.equal(enriched[0].club, 'AS Roma');
  assert.equal(enriched[0].clubFlag, 'https://images.zenithfcm.com/club-unknown-club-52.png');
  assert.equal(enriched[1].club, 'Buriram United');
  assert.equal(enriched[1].league, 'Thailand League');
  assert.equal(enriched[1].nation, 'Philippines');
  assert.equal(enriched[1].clubFlag, 'https://images.zenithfcm.com/club-unknown-club-112638.png');
  assert.equal(enriched[2].club, 'AS Roma');
  assert.equal(requestedUrls.length, 3);
});

test('enrichCardSnapshots degrades gracefully on network failure', async () => {
  clearEntityNameCache();
  const original = [
    {
      playerId: '1',
      name: 'Mystery Player',
      ovr: 120,
      eventName: 'SS27',
      club: 'Unknown (club 999)',
      league: 'Serie A',
      nation: 'Italy'
    }
  ];
  const enriched = await enrichCardSnapshots(original, {
    fetchImpl: async () => {
      throw new Error('network down');
    },
    baseUrl: 'https://example.test/api',
    nowMs: 2_000_000
  });
  assert.equal(enriched[0].club, 'Unknown (club 999)');
  assert.equal(enriched[0].league, 'Serie A');
});
