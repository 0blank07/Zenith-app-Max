import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PPM_SCALE,
  WELCOME_VOUCHERS,
  DAILY_VOUCHER_GRANT,
  MAX_VOUCHERS,
  MAX_INVENTORY_ITEMS,
  DEFAULT_PROBS_PPM,
  DEFAULT_GUARANTEE_A,
  DEFAULT_GUARANTEE_B,
  EXTRA_TIME_CONFIG,
  POSITION_GROUP_PRIORITY,
  getPositionGroup,
  getPositionGroupPriority,
  getSourceBadgeMeta,
  formatCardSourceLabel
} from '../src/lib/pack-opener/constants.mjs';

import {
  computeOvrWeightsPpm,
  normalizeRelativeWeightsToPpm,
  solveEffectivePoolRates,
  computePoolOddsBreakdown
} from '../src/lib/pack-opener/odds.mjs';

test('economy and default draft constants match PRD v3.1', () => {
  assert.equal(PPM_SCALE, 1_000_000);
  assert.equal(WELCOME_VOUCHERS, 250);
  assert.equal(DAILY_VOUCHER_GRANT, 70);
  assert.equal(MAX_VOUCHERS, 650);
  assert.equal(MAX_INVENTORY_ITEMS, 250);

  assert.deepEqual(DEFAULT_PROBS_PPM, { A: 15_000, B: 180_000, C: 805_000 });
  assert.equal(DEFAULT_PROBS_PPM.A + DEFAULT_PROBS_PPM.B + DEFAULT_PROBS_PPM.C, PPM_SCALE);
  assert.equal(DEFAULT_GUARANTEE_A, 70);
  assert.equal(DEFAULT_GUARANTEE_B, 10);

  assert.deepEqual(EXTRA_TIME_CONFIG, {
    top50: {
      poolType: 'top50',
      poolSize: 50,
      costVouchers: 240,
      dailyLimit: 1,
      pickCount: 4,
      defaultDecay: 0.5
    },
    top100: {
      poolType: 'top100',
      poolSize: 100,
      costVouchers: 120,
      dailyLimit: 2,
      pickCount: 4,
      defaultDecay: 0.5
    }
  });

  assert.deepEqual(POSITION_GROUP_PRIORITY, {
    forward: 4,
    defender: 3,
    midfielder: 2,
    goalkeeper: 1
  });
});

test('getPositionGroup and getPositionGroupPriority follow walkout tie-breaker rules', () => {
  for (const pos of ['ST', 'LW', 'RW', 'CF', 'LF', 'RF']) {
    assert.equal(getPositionGroup(pos), 'forward', pos);
    assert.equal(getPositionGroupPriority(pos), 4, pos);
  }
  for (const pos of ['CB', 'LB', 'RB', 'LWB', 'RWB']) {
    assert.equal(getPositionGroup(pos), 'defender', pos);
    assert.equal(getPositionGroupPriority(pos), 3, pos);
  }
  for (const pos of ['CAM', 'CM', 'CDM', 'LM', 'RM']) {
    assert.equal(getPositionGroup(pos), 'midfielder', pos);
    assert.equal(getPositionGroupPriority(pos), 2, pos);
  }
  assert.equal(getPositionGroup('GK'), 'goalkeeper');
  assert.equal(getPositionGroupPriority('GK'), 1);

  assert.equal(getPositionGroup('XX'), 'midfielder');
  assert.equal(getPositionGroupPriority('XX'), 2);
  assert.equal(getPositionGroup(' st '), 'forward');
  assert.equal(getPositionGroupPriority(' gk '), 1);
});

test('getSourceBadgeMeta returns neutral labels and never EA-Verified', () => {
  const official = getSourceBadgeMeta('fc_mobile_event');
  const community = getSourceBadgeMeta('community');
  const sim = getSourceBadgeMeta('zenith_sim');
  const fallback = getSourceBadgeMeta('unknown_source');

  assert.deepEqual(official, { key: 'fc_mobile_event', label: 'FC Mobile Event' });
  assert.deepEqual(community, { key: 'community', label: 'Community Draft' });
  assert.deepEqual(sim, { key: 'zenith_sim', label: 'ZenithFCM Simulation' });
  assert.deepEqual(fallback, { key: 'zenith_sim', label: 'ZenithFCM Simulation' });

  for (const meta of [official, community, sim, fallback]) {
    assert.notEqual(meta.label, 'EA-Verified');
    assert.doesNotMatch(meta.label, /EA-Verified/i);
  }
});

test('formatCardSourceLabel formats drafts, extra time picks, and exchanges', () => {
  assert.equal(
    formatCardSourceLabel({ acquiredVia: 'draft', eventName: 'Shapeshifters', draftLetter: 'A' }),
    'Shapeshifters Draft A'
  );
  assert.equal(
    formatCardSourceLabel({ acquiredVia: 'draft', eventName: 'Winter Wonders', draftLetter: 'b' }),
    'Winter Wonders Draft B'
  );
  assert.equal(
    formatCardSourceLabel({ acquiredVia: 'draft', eventName: 'TOTY', draftLetter: 'SPECIAL' }),
    'TOTY Special'
  );
  assert.equal(
    formatCardSourceLabel({ acquiredVia: 'extra_time_top50' }),
    'Extra Time Top 50'
  );
  assert.equal(
    formatCardSourceLabel({ acquiredVia: 'extra_time_top100' }),
    'Extra Time Top 100'
  );
  assert.equal(
    formatCardSourceLabel({ acquiredVia: 'exchange_pool_b' }),
    'Exchange · Pool B'
  );
  assert.equal(
    formatCardSourceLabel({ acquiredVia: 'exchange_pool_a' }),
    'Exchange · Pool A'
  );
  assert.equal(
    formatCardSourceLabel({ acquiredVia: 'exchange_max_ovr' }),
    'Exchange · Max OVR'
  );
});

test('computeOvrWeightsPpm sums exactly to PPM_SCALE with strict OVR decay', () => {
  const weights = computeOvrWeightsPpm(
    [
      { playerId: 'a', ovr: 122 },
      { playerId: 'b', ovr: 123 },
      { playerId: 'c', ovr: 124 }
    ],
    0.5
  );

  assert.equal(weights.length, 3);
  const byId = Object.fromEntries(weights.map((entry) => [entry.playerId, entry]));
  const total = weights.reduce((acc, entry) => acc + entry.weightPpm, 0);

  assert.equal(total, PPM_SCALE);
  assert.ok(weights.every((entry) => Number.isInteger(entry.weightPpm) && entry.weightPpm > 0));
  assert.ok(byId.c.weightPpm < byId.b.weightPpm, '124 OVR must be rarer than 123 OVR');
  assert.ok(byId.b.weightPpm < byId.a.weightPpm, '123 OVR must be rarer than 122 OVR');
  assert.equal(byId.a.weightPpm, 571_429);
  assert.equal(byId.b.weightPpm, 285_714);
  assert.equal(byId.c.weightPpm, 142_857);
});

test('computeOvrWeightsPpm keeps all weights positive on extreme OVR spreads and validates input', () => {
  const extreme = computeOvrWeightsPpm(
    [
      { playerId: 'low', ovr: 100 },
      { playerId: 'high1', ovr: 130 },
      { playerId: 'high2', ovr: 131 }
    ],
    0.5
  );
  assert.equal(extreme.reduce((acc, entry) => acc + entry.weightPpm, 0), PPM_SCALE);
  assert.ok(extreme.every((entry) => entry.weightPpm > 0));

  assert.throws(() => computeOvrWeightsPpm([], 0.5));
  assert.throws(() => computeOvrWeightsPpm([{ playerId: 'a', ovr: 120 }], 0));
  assert.throws(() => computeOvrWeightsPpm([{ playerId: 'a', ovr: 120 }], 1.2));
  assert.throws(() => computeOvrWeightsPpm([{ playerId: 'a', ovr: 120 }], Number.NaN));
});

test('solveEffectivePoolRates matches PRD v3.1 2D Markov steady-state rates', () => {
  const result = solveEffectivePoolRates({
    probAPpm: 15_000,
    probBPpm: 180_000,
    guaranteeA: 70,
    guaranteeB: 10
  });

  assert.equal(result.poolAPpm + result.poolBPpm + result.poolCPpm, PPM_SCALE);
  assert.ok(
    Math.abs(result.poolAPct - 2.298) <= 0.005,
    `expected poolAPct ≈ 2.298, got ${result.poolAPct}`
  );
  assert.ok(
    Math.abs(result.poolBPct - 20.741) <= 0.005,
    `expected poolBPct ≈ 20.741, got ${result.poolBPct}`
  );
  assert.ok(
    Math.abs(result.poolCPct - 76.961) <= 0.005,
    `expected poolCPct ≈ 76.961, got ${result.poolCPct}`
  );

  const pityOnly = solveEffectivePoolRates({
    probAPpm: 0,
    probBPpm: 0,
    guaranteeA: 70,
    guaranteeB: 10
  });
  assert.equal(pityOnly.poolAPpm + pityOnly.poolBPpm + pityOnly.poolCPpm, PPM_SCALE);
  assert.ok(Math.abs(pityOnly.poolAPct - 100 / 70) <= 0.01);
});

test('computePoolOddsBreakdown matches Capricorn 124 OVR base and effective odds', () => {
  // Capricorn has share 0.05 / 1.5 = 1/30 of Pool A; remaining 29/30 sits on another Pool A card.
  const capricornWeight = 100_000;
  const otherAWeight = 2_900_000;
  const breakdown = computePoolOddsBreakdown({
    probAPpm: 15_000,
    probBPpm: 180_000,
    probCPpm: 805_000,
    guaranteeA: 70,
    guaranteeB: 10,
    players: [
      { playerId: 'capricorn', pool: 'A', ovr: 124, weightPpm: capricornWeight },
      { playerId: 'pool-a-rest', pool: 'A', ovr: 122, weightPpm: otherAWeight },
      { playerId: 'pool-b-1', pool: 'B', ovr: 118, weightPpm: PPM_SCALE },
      { playerId: 'pool-c-1', pool: 'C', ovr: 112, weightPpm: PPM_SCALE }
    ]
  });

  const capricorn = breakdown.players.find((p) => p.playerId === 'capricorn');
  assert.ok(capricorn);
  assert.ok(
    Math.abs(capricorn.baseOddsPct - 0.05) <= 0.0005,
    `expected baseOddsPct ≈ 0.0500, got ${capricorn.baseOddsPct}`
  );
  assert.equal(capricorn.oneInBase, 2000);
  assert.ok(
    Math.abs(capricorn.effectiveOddsPct - 0.0766) <= 0.0005,
    `expected effectiveOddsPct ≈ 0.0766, got ${capricorn.effectiveOddsPct}`
  );
  assert.ok(
    Math.abs(capricorn.oneInEffective - 1305) <= 2,
    `expected oneInEffective ≈ 1305, got ${capricorn.oneInEffective}`
  );

  assert.equal(breakdown.pools.A.count, 2);
  assert.equal(breakdown.pools.B.count, 1);
  assert.equal(breakdown.pools.C.count, 1);
  assert.deepEqual(
    breakdown.pools.A.byOvr.map((entry) => entry.ovr),
    [124, 122]
  );
});

test('computePoolOddsBreakdown throws on invalid probability sums or empty pools', () => {
  const validPlayers = [
    { playerId: 'a1', pool: 'A', ovr: 124, weightPpm: PPM_SCALE },
    { playerId: 'b1', pool: 'B', ovr: 118, weightPpm: PPM_SCALE },
    { playerId: 'c1', pool: 'C', ovr: 112, weightPpm: PPM_SCALE }
  ];

  assert.throws(() =>
    computePoolOddsBreakdown({
      probAPpm: 15_000,
      probBPpm: 180_000,
      probCPpm: 800_000,
      guaranteeA: 70,
      guaranteeB: 10,
      players: validPlayers
    })
  );

  assert.throws(() =>
    computePoolOddsBreakdown({
      probAPpm: 15_000,
      probBPpm: 180_000,
      probCPpm: 805_000,
      guaranteeA: 70,
      guaranteeB: 10,
      players: validPlayers.filter((p) => p.pool !== 'C')
    })
  );

  assert.throws(() =>
    computePoolOddsBreakdown({
      probAPpm: 15_000,
      probBPpm: 180_000,
      probCPpm: 805_000,
      guaranteeA: 70,
      guaranteeB: 10,
      players: validPlayers.filter((p) => p.pool !== 'A')
    })
  );

  assert.throws(() =>
    computePoolOddsBreakdown({
      probAPpm: 15_000,
      probBPpm: 180_000,
      probCPpm: 805_000,
      guaranteeA: 70,
      guaranteeB: 10,
      players: [
        { playerId: 'a1', pool: 'A', ovr: 124, weightPpm: 0 },
        { playerId: 'b1', pool: 'B', ovr: 118, weightPpm: PPM_SCALE },
        { playerId: 'c1', pool: 'C', ovr: 112, weightPpm: PPM_SCALE }
      ]
    })
  );
});

test('normalizeRelativeWeightsToPpm normalizes simple ratios to exact PPM_SCALE', () => {
  const weights = normalizeRelativeWeightsToPpm([
    { playerId: 'p1', ovr: 124, rawWeight: 1 },
    { playerId: 'p2', ovr: 123, rawWeight: 3 }
  ]);
  assert.deepEqual(weights, [250_000, 750_000]);
  assert.equal(weights.reduce((acc, w) => acc + w, 0), PPM_SCALE);
});

test('normalizeRelativeWeightsToPpm applies donor clamp on extreme ratios and sums to PPM_SCALE', () => {
  const singleTiny = normalizeRelativeWeightsToPpm([
    { playerId: 'rare', ovr: 125, rawWeight: 1 },
    { playerId: 'common', ovr: 120, rawWeight: 10_000_000 }
  ]);
  assert.deepEqual(singleTiny, [1, 999_999]);
  assert.equal(singleTiny.reduce((acc, w) => acc + w, 0), PPM_SCALE);

  const multipleTiny = normalizeRelativeWeightsToPpm([
    { playerId: 'r1', ovr: 125, rawWeight: 1 },
    { playerId: 'r2', ovr: 124, rawWeight: 1 },
    { playerId: 'common', ovr: 120, rawWeight: 100_000_000 }
  ]);
  assert.deepEqual(multipleTiny, [1, 1, 999_998]);
  assert.ok(multipleTiny.every((w) => Number.isInteger(w) && w >= 1));
  assert.equal(multipleTiny.reduce((acc, w) => acc + w, 0), PPM_SCALE);
});

test('normalizeRelativeWeightsToPpm breaks fractional ties deterministically and round-trips exact PPM vectors', () => {
  const tied = normalizeRelativeWeightsToPpm([
    { playerId: 'high', ovr: 124, rawWeight: 1 },
    { playerId: 'mid', ovr: 122, rawWeight: 1 },
    { playerId: 'low', ovr: 120, rawWeight: 1 }
  ]);
  assert.deepEqual(tied, [333_333, 333_333, 333_334]);
  assert.equal(tied.reduce((acc, w) => acc + w, 0), PPM_SCALE);

  const sameOvrTied = normalizeRelativeWeightsToPpm([
    { playerId: 'b', ovr: 122, rawWeight: 1 },
    { playerId: 'a', ovr: 122, rawWeight: 1 },
    { playerId: 'c', ovr: 122, rawWeight: 1 }
  ]);
  assert.deepEqual(sameOvrTied, [333_333, 333_334, 333_333]);

  const savedPpm = [290_000, 710_000];
  assert.deepEqual(
    normalizeRelativeWeightsToPpm([
      { playerId: 'p1', ovr: 124, rawWeight: savedPpm[0] },
      { playerId: 'p2', ovr: 123, rawWeight: savedPpm[1] }
    ]),
    savedPpm
  );
});

test('normalizeRelativeWeightsToPpm validates inputs', () => {
  assert.throws(() => normalizeRelativeWeightsToPpm([]));
  assert.throws(() => normalizeRelativeWeightsToPpm(null));
  assert.throws(() => normalizeRelativeWeightsToPpm([{ playerId: 'a', ovr: 120, rawWeight: 0 }]));
  assert.throws(() => normalizeRelativeWeightsToPpm([{ playerId: 'a', ovr: 120, rawWeight: -5 }]));
  assert.throws(() => normalizeRelativeWeightsToPpm([{ playerId: 'a', ovr: 120, rawWeight: Number.NaN }]));
  assert.throws(() => normalizeRelativeWeightsToPpm([{ playerId: 'a', ovr: 120, rawWeight: Number.POSITIVE_INFINITY }]));
});
