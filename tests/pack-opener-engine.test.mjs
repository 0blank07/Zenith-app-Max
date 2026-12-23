import test from 'node:test';
import assert from 'node:assert/strict';

import { PPM_SCALE } from '../src/lib/pack-opener/constants.mjs';
import { createCryptoRandFloat } from '../src/lib/pack-opener/crypto-rng.mjs';
import {
  resolvePackOpening,
  selectWalkoutCard,
  sampleExtraTimeChoices,
  scoreBest10xOpening,
  compare10xOpenings,
  detectCmsDuplicateCards
} from '../src/lib/pack-opener/engine.mjs';

function makeRevision(overrides = {}) {
  const base = {
    guaranteeA: 70,
    guaranteeB: 10,
    probAPpm: 15_000,
    probBPpm: 180_000,
    probCPpm: 805_000,
    tradableChancePpm: 0,
    bonusCoins: 100_000,
    effectiveProbAPpm: 22_977,
    effectiveProbBPpm: 207_410,
    effectiveProbCPpm: 769_613,
    pools: {
      A: [{ playerId: 'a1', ovr: 124, position: 'ST', weightPpm: PPM_SCALE }],
      B: [{ playerId: 'b1', ovr: 118, position: 'CM', weightPpm: PPM_SCALE }],
      C: [{ playerId: 'c1', ovr: 112, position: 'GK', weightPpm: PPM_SCALE }]
    }
  };
  return { ...base, ...overrides };
}

function makeSequenceRng(values, fallback = 0.99) {
  let index = 0;
  return () => {
    const value = index < values.length ? values[index] : fallback;
    index += 1;
    return value;
  };
}

test('createCryptoRandFloat returns uniform floats in [0, 1)', () => {
  const randFloat = createCryptoRandFloat();
  for (let i = 0; i < 1000; i += 1) {
    const value = randFloat();
    assert.equal(typeof value, 'number');
    assert.ok(value >= 0 && value < 1, `expected value in [0, 1), got ${value}`);
  }
});

test('1x x 10 triggers Pool B pity without requiring 10x and decrements Pool A to 60', () => {
  const revision = makeRevision();
  let pity = { a: 70, b: 10 };
  const pools = [];
  let tenthPull = null;

  for (let i = 0; i < 10; i += 1) {
    const result = resolvePackOpening({
      revision,
      pity,
      count: 1,
      randFloat: () => 0.99
    });
    assert.equal(result.pulls.length, 1);
    assert.equal(result.walkoutIndex, 0);
    pools.push(result.pulls[0].pool);
    if (i === 9) {
      tenthPull = result.pulls[0];
    }
    pity = result.nextPity;
  }

  assert.deepEqual(pools, ['C', 'C', 'C', 'C', 'C', 'C', 'C', 'C', 'C', 'B']);
  assert.equal(tenthPull.triggerReason, 'pity_b');
  assert.equal(tenthPull.slot, 1);
  assert.deepEqual(pity, { a: 60, b: 10 });
});

test('10x x 7 hits Pool A guarantee on slot #70', () => {
  const revision = makeRevision();
  let pity = { a: 70, b: 10 };
  const allPulls = [];

  for (let batch = 0; batch < 7; batch += 1) {
    const result = resolvePackOpening({
      revision,
      pity,
      count: 10,
      randFloat: () => 0.99
    });
    assert.equal(result.pulls.length, 10);
    allPulls.push(...result.pulls);
    pity = result.nextPity;
  }

  assert.equal(allPulls.length, 70);
  const slot70 = allPulls[69];
  assert.equal(slot70.slot, 10);
  assert.equal(slot70.pool, 'A');
  assert.equal(slot70.triggerReason, 'pity_a');
  assert.deepEqual(pity, { a: 70, b: 1 });
});

test('mid-batch Pool B reset from (B:9, A:69) hitting natural B on slot 6 finishes at (B:6, A:59)', () => {
  const revision = makeRevision();
  const randFloat = makeSequenceRng([
    0.99, 0.99, 0.99, 0.99, 0.99,
    0.10, // slot 6: 100,000 ppm -> Pool B (15,000 <= r < 195,000)
    0.99, 0.99, 0.99, 0.99
  ]);

  const result = resolvePackOpening({
    revision,
    pity: { a: 69, b: 9 },
    count: 10,
    randFloat
  });

  assert.equal(result.pulls[5].slot, 6);
  assert.equal(result.pulls[5].pool, 'B');
  assert.equal(result.pulls[5].triggerReason, 'rng');
  assert.equal(result.walkoutIndex, 5);
  assert.deepEqual(result.nextPity, { a: 59, b: 6 });
});

test('independent 1x Pool B reset from (B:4, A:57)', () => {
  const revision = makeRevision();

  const first = resolvePackOpening({
    revision,
    pity: { a: 57, b: 4 },
    count: 1,
    randFloat: () => 0.99
  });
  assert.equal(first.pulls[0].pool, 'C');
  assert.equal(first.pulls[0].triggerReason, 'rng');
  assert.deepEqual(first.nextPity, { a: 56, b: 3 });

  const second = resolvePackOpening({
    revision,
    pity: first.nextPity,
    count: 1,
    randFloat: () => 0.10
  });
  assert.equal(second.pulls[0].pool, 'B');
  assert.equal(second.pulls[0].triggerReason, 'rng');
  assert.deepEqual(second.nextPity, { a: 55, b: 10 });
});

test('simultaneous A:1, B:1 follows defer_B and floor_B_raw_pA rules', () => {
  const revision = makeRevision();

  const forcedA = resolvePackOpening({
    revision,
    pity: { a: 1, b: 1 },
    count: 1,
    randFloat: () => 0.99
  });
  assert.equal(forcedA.pulls[0].pool, 'A');
  assert.equal(forcedA.pulls[0].triggerReason, 'pity_a');
  assert.deepEqual(forcedA.nextPity, { a: 70, b: 1 });

  const deferredB = resolvePackOpening({
    revision,
    pity: forcedA.nextPity,
    count: 1,
    randFloat: () => 0.99
  });
  assert.equal(deferredB.pulls[0].pool, 'B');
  assert.equal(deferredB.pulls[0].triggerReason, 'pity_b');
  assert.deepEqual(deferredB.nextPity, { a: 69, b: 10 });

  const upgradedA = resolvePackOpening({
    revision,
    pity: forcedA.nextPity,
    count: 1,
    randFloat: () => 0.005
  });
  assert.equal(upgradedA.pulls[0].pool, 'A');
  assert.equal(upgradedA.pulls[0].triggerReason, 'rng_on_b_floor');
  assert.deepEqual(upgradedA.nextPity, { a: 70, b: 1 });
});

test('floor_B_raw_pA upgrades A:50, B:1 to Pool A when roll < probAPpm', () => {
  const revision = makeRevision();

  const result = resolvePackOpening({
    revision,
    pity: { a: 50, b: 1 },
    count: 1,
    randFloat: () => 0.005
  });
  assert.equal(result.pulls[0].pool, 'A');
  assert.equal(result.pulls[0].triggerReason, 'rng_on_b_floor');
  assert.deepEqual(result.nextPity, { a: 70, b: 1 });

  const exactBoundary = resolvePackOpening({
    revision,
    pity: { a: 50, b: 1 },
    count: 1,
    randFloat: () => 0.015
  });
  assert.equal(exactBoundary.pulls[0].pool, 'B');
  assert.equal(exactBoundary.pulls[0].triggerReason, 'pity_b');
  assert.deepEqual(exactBoundary.nextPity, { a: 49, b: 10 });
});

test('resolvePackOpening clamps pity, derives omitted odds, handles tradable roll, and validates inputs', () => {
  const revision = makeRevision({
    tradableChancePpm: 500_000,
    bonusCoins: 250_000,
    pools: {
      A: [
        { playerId: 'a1', ovr: 124, position: 'ST', weightPpm: 100_000 },
        { playerId: 'a2', ovr: 122, position: 'CM', weightPpm: 900_000 }
      ],
      B: [{ playerId: 'b1', ovr: 118, position: 'CM', weightPpm: PPM_SCALE }],
      C: [{ playerId: 'c1', ovr: 112, position: 'GK', weightPpm: PPM_SCALE }]
    }
  });

  // pity.a = 0 clamps to 1 -> forces Pool A; next RNG picks a1 (0.05 < 0.1); tradable (0.2 < 0.5)
  const clampedLow = resolvePackOpening({
    revision,
    pity: { a: 0, b: 999 },
    count: 1,
    randFloat: makeSequenceRng([0.05, 0.2])
  });
  assert.equal(clampedLow.pulls[0].pool, 'A');
  assert.equal(clampedLow.pulls[0].playerId, 'a1');
  assert.equal(clampedLow.pulls[0].isTradable, true);
  assert.equal(clampedLow.pulls[0].bonusCoins, 250_000);
  assert.equal(clampedLow.pulls[0].baseOddsPpm, 1_500);
  assert.equal(clampedLow.pulls[0].effectiveOddsPpm, 2_298);
  // pity.b = 999 clamps to guaranteeB (10), then decrements to 9 on Pool A.
  assert.deepEqual(clampedLow.nextPity, { a: 70, b: 9 });

  assert.throws(() =>
    resolvePackOpening({ revision, pity: { a: 70, b: 10 }, count: 5, randFloat: () => 0.5 })
  );
  assert.throws(() =>
    resolvePackOpening({
      revision: makeRevision({
        pools: { A: [], B: revision.pools.B, C: revision.pools.C }
      }),
      pity: { a: 70, b: 10 },
      count: 1,
      randFloat: () => 0.5
    })
  );
});

test('selectWalkoutCard follows OVR > position group > lowest baseOddsPpm > pool > playerId', () => {
  const sameOvrAllGroups = [
    { playerId: 'gk1', ovr: 124, position: 'GK', baseOddsPpm: 100, pool: 'A' },
    { playerId: 'mid1', ovr: 124, position: 'CM', baseOddsPpm: 100, pool: 'A' },
    { playerId: 'def1', ovr: 124, position: 'CB', baseOddsPpm: 100, pool: 'A' },
    { playerId: 'fw1', ovr: 124, position: 'RW', baseOddsPpm: 500, pool: 'A' }
  ];
  assert.equal(selectWalkoutCard(sameOvrAllGroups).card.playerId, 'fw1');
  assert.equal(selectWalkoutCard(sameOvrAllGroups).index, 3);

  const defBeatsMid = sameOvrAllGroups.slice(0, 3);
  assert.equal(selectWalkoutCard(defBeatsMid).card.playerId, 'def1');

  const midBeatsGk = sameOvrAllGroups.slice(0, 2);
  assert.equal(selectWalkoutCard(midBeatsGk).card.playerId, 'mid1');

  const oddsTieBreak = [
    { playerId: 'st-common', ovr: 124, position: 'ST', baseOddsPpm: 2_000, pool: 'A' },
    { playerId: 'st-rare', ovr: 124, position: 'CF', baseOddsPpm: 500, pool: 'A' }
  ];
  assert.equal(selectWalkoutCard(oddsTieBreak).card.playerId, 'st-rare');

  const poolAndIdTieBreak = [
    { playerId: 'p-b', ovr: 124, position: 'ST', baseOddsPpm: 500, pool: 'B' },
    { playerId: 'p-z', ovr: 124, position: 'ST', baseOddsPpm: 500, pool: 'A' },
    { playerId: 'p-a', ovr: 124, position: 'ST', baseOddsPpm: 500, pool: 'A' }
  ];
  assert.equal(selectWalkoutCard(poolAndIdTieBreak).card.playerId, 'p-a');

  const higherOvrAlwaysWins = [
    { playerId: 'st-123', ovr: 123, position: 'ST', baseOddsPpm: 100, pool: 'A' },
    { playerId: 'gk-124', ovr: 124, position: 'GK', baseOddsPpm: 5_000, pool: 'C' }
  ];
  assert.equal(selectWalkoutCard(higherOvrAlwaysWins).card.playerId, 'gk-124');

  assert.throws(() => selectWalkoutCard([]));
});

test('sampleExtraTimeChoices returns 4 unique cards over 1000 draws and enforces INSUFFICIENT_CANDIDATES', () => {
  const candidates = Array.from({ length: 50 }, (_, idx) => ({
    playerId: `et-${idx + 1}`,
    ovr: 125 - Math.floor(idx / 10),
    weightPpm: 1_000 + idx * 500
  }));
  const snapshotIds = candidates.map((c) => c.playerId);
  const randFloat = createCryptoRandFloat();

  for (let i = 0; i < 1000; i += 1) {
    const picks = sampleExtraTimeChoices({ candidates, pickCount: 4, randFloat });
    assert.equal(picks.length, 4);
    assert.equal(new Set(picks.map((p) => p.playerId)).size, 4);
  }
  assert.deepEqual(candidates.map((c) => c.playerId), snapshotIds);

  assert.throws(
    () =>
      sampleExtraTimeChoices({
        candidates: candidates.slice(0, 3),
        pickCount: 4,
        randFloat
      }),
    (err) => err && err.code === 'INSUFFICIENT_CANDIDATES'
  );

  // Review Focus #1: 5 rows containing only 3 unique playerIds must throw.
  const duplicateRows = [
    { playerId: 'dup-1', ovr: 124, weightPpm: 10_000 },
    { playerId: 'dup-1', ovr: 124, weightPpm: 10_000 },
    { playerId: 'dup-2', ovr: 123, weightPpm: 20_000 },
    { playerId: 'dup-2', ovr: 123, weightPpm: 20_000 },
    { playerId: 'dup-3', ovr: 122, weightPpm: 30_000 }
  ];
  assert.throws(
    () => sampleExtraTimeChoices({ candidates: duplicateRows, pickCount: 4, randFloat }),
    (err) => err && err.code === 'INSUFFICIENT_CANDIDATES'
  );
});

test('Monte Carlo 100,000 pulls converge within +-0.25% of 2.298% / 20.741% / 76.961%', () => {
  const revision = makeRevision();
  const randFloat = createCryptoRandFloat();
  let pity = { a: 70, b: 10 };
  const counts = { A: 0, B: 0, C: 0 };
  const totalPulls = 100_000;
  const startedAt = performance.now();

  for (let i = 0; i < totalPulls / 10; i += 1) {
    const result = resolvePackOpening({ revision, pity, count: 10, randFloat });
    for (const pull of result.pulls) {
      counts[pull.pool] += 1;
    }
    pity = result.nextPity;
  }

  const elapsedMs = performance.now() - startedAt;
  const rateA = (counts.A / totalPulls) * 100;
  const rateB = (counts.B / totalPulls) * 100;
  const rateC = (counts.C / totalPulls) * 100;

  assert.ok(Math.abs(rateA - 2.298) <= 0.25, `Pool A rate ${rateA.toFixed(3)}% outside 2.298 +- 0.25%`);
  assert.ok(Math.abs(rateB - 20.741) <= 0.25, `Pool B rate ${rateB.toFixed(3)}% outside 20.741 +- 0.25%`);
  assert.ok(Math.abs(rateC - 76.961) <= 0.25, `Pool C rate ${rateC.toFixed(3)}% outside 76.961 +- 0.25%`);
  assert.ok(elapsedMs < 1500, `Monte Carlo took too long: ${elapsedMs.toFixed(1)}ms`);
});

test('scoreBest10xOpening and compare10xOpenings rank poolACount > sumTop3Ovr > totalOvr > earliest date', () => {
  const twoALowOvr = [
    { pool: 'A', ovr: 120 },
    { pool: 'A', ovr: 120 },
    ...Array.from({ length: 8 }, () => ({ pool: 'C', ovr: 100 }))
  ];
  const oneAHighOvr = [
    { pool: 'A', ovr: 126 },
    ...Array.from({ length: 9 }, () => ({ pool: 'B', ovr: 125 }))
  ];
  const scoreTwoA = scoreBest10xOpening(twoALowOvr);
  const scoreOneA = scoreBest10xOpening(oneAHighOvr);
  assert.ok(scoreTwoA > scoreOneA);
  assert.equal(compare10xOpenings({ pulls: twoALowOvr }, { pulls: oneAHighOvr }), true);
  assert.equal(compare10xOpenings({ pulls: oneAHighOvr }, { pulls: twoALowOvr }), false);

  const sameAHigherTop3 = [
    { pool: 'A', ovr: 124 },
    { pool: 'B', ovr: 120 },
    { pool: 'B', ovr: 119 },
    ...Array.from({ length: 7 }, () => ({ pool: 'C', ovr: 100 }))
  ];
  const sameALowerTop3 = [
    { pool: 'A', ovr: 122 },
    { pool: 'B', ovr: 118 },
    { pool: 'B', ovr: 118 },
    ...Array.from({ length: 7 }, () => ({ pool: 'C', ovr: 115 }))
  ];
  assert.ok(scoreBest10xOpening(sameAHigherTop3) > scoreBest10xOpening(sameALowerTop3));

  const sameTop3HigherTotal = [
    { pool: 'A', ovr: 124 },
    { pool: 'B', ovr: 120 },
    { pool: 'B', ovr: 119 },
    ...Array.from({ length: 7 }, () => ({ pool: 'C', ovr: 111 }))
  ];
  assert.ok(scoreBest10xOpening(sameTop3HigherTotal) > scoreBest10xOpening(sameAHigherTop3));

  const sameScoreEarlier = { score: scoreBest10xOpening(sameTop3HigherTotal), openedAt: '2026-12-20T00:00:00.000Z' };
  const sameScoreLater = { score: scoreBest10xOpening(sameTop3HigherTotal), openedAt: '2026-12-22T00:00:00.000Z' };
  assert.equal(compare10xOpenings(sameScoreLater, sameScoreEarlier), false);
  assert.equal(compare10xOpenings(sameScoreEarlier, sameScoreLater), true);
  assert.equal(compare10xOpenings(sameScoreLater, null), true);
});

test('detectCmsDuplicateCards flags in-pool, cross-pool (blocking), and earlier-draft (non-blocking) duplicates', () => {
  const inPool = detectCmsDuplicateCards({
    poolAssignments: {
      A: [{ playerId: 'p1' }, { playerId: 'p1' }, { playerId: 'p2' }],
      B: [{ playerId: 'p3' }],
      C: [{ playerId: 'p4' }]
    },
    earlierSeriesPlayerIds: []
  });
  assert.equal(inPool.hasBlockingError, true);
  assert.deepEqual(inPool.inPoolDuplicates, [{ pool: 'A', playerId: 'p1', count: 2 }]);
  assert.deepEqual(inPool.crossPoolDuplicates, []);
  assert.deepEqual(inPool.earlierDraftDuplicates, []);

  const crossPool = detectCmsDuplicateCards({
    poolAssignments: {
      A: [{ playerId: 'p1' }],
      B: [{ playerId: 'p1' }],
      C: [{ playerId: 'p4' }]
    },
    earlierSeriesPlayerIds: []
  });
  assert.equal(crossPool.hasBlockingError, true);
  assert.deepEqual(crossPool.inPoolDuplicates, []);
  assert.deepEqual(crossPool.crossPoolDuplicates, [{ playerId: 'p1', pools: ['A', 'B'] }]);
  assert.deepEqual(crossPool.earlierDraftDuplicates, []);

  const earlierDraft = detectCmsDuplicateCards({
    poolAssignments: {
      A: [{ playerId: 'p1' }],
      B: [{ playerId: 'p2' }],
      C: [{ playerId: 'p3' }]
    },
    earlierSeriesPlayerIds: new Set(['p1'])
  });
  assert.equal(earlierDraft.hasBlockingError, false);
  assert.deepEqual(earlierDraft.inPoolDuplicates, []);
  assert.deepEqual(earlierDraft.crossPoolDuplicates, []);
  assert.deepEqual(earlierDraft.earlierDraftDuplicates, [{ playerId: 'p1', pools: ['A'] }]);

  const clean = detectCmsDuplicateCards({
    poolAssignments: { A: ['p1'], B: ['p2'], C: ['p3'] },
    earlierSeriesPlayerIds: ['p9']
  });
  assert.equal(clean.hasBlockingError, false);
  assert.deepEqual(clean.inPoolDuplicates, []);
  assert.deepEqual(clean.crossPoolDuplicates, []);
  assert.deepEqual(clean.earlierDraftDuplicates, []);
});
