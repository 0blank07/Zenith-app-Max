import test from 'node:test';
import assert from 'node:assert/strict';

import {
  WELCOME_VOUCHERS,
  DAILY_VOUCHER_GRANT,
  MAX_VOUCHERS,
  EXTRA_TIME_CONFIG
} from '../src/lib/pack-opener/constants.mjs';

import {
  getUtcDateString,
  getNextUtcResetIso,
  applyDailyGrant,
  applyExtraTimeDailyReset,
  computeInitialRegisteredWallet
} from '../src/lib/pack-opener/wallet.mjs';

import {
  EXCHANGE_RECIPES,
  isFodderEligible,
  validateExchangeSelection,
  autoSelectLowestFodder
} from '../src/lib/pack-opener/exchange.mjs';

function makeItem(id, pool, ovr, overrides = {}) {
  return {
    id,
    pool,
    ovr,
    eventId: overrides.eventId ?? 'event_1',
    createdAt: overrides.createdAt ?? '2026-12-20T10:00:00.000Z',
    ...overrides
  };
}

test('getUtcDateString formats Date, timestamp, and ISO strings in UTC', () => {
  assert.equal(getUtcDateString(new Date('2026-12-22T23:59:59Z')), '2026-12-22');
  assert.equal(getUtcDateString(Date.UTC(2026, 11, 23, 0, 0, 0)), '2026-12-23');
  assert.equal(getUtcDateString('2026-12-23T01:30:00.000+03:00'), '2026-12-22');
  assert.throws(() => getUtcDateString('not-a-date'), RangeError);
});

test('getNextUtcResetIso returns next 00:00:00.000Z strictly after now, including leap years', () => {
  assert.equal(
    getNextUtcResetIso(new Date('2026-12-22T23:59:59Z')),
    '2026-12-23T00:00:00.000Z'
  );
  assert.equal(
    getNextUtcResetIso(new Date('2026-12-23T00:00:00.000Z')),
    '2026-12-24T00:00:00.000Z'
  );
  assert.equal(
    getNextUtcResetIso(new Date('2024-02-28T12:00:00Z')),
    '2024-02-29T00:00:00.000Z'
  );
  assert.equal(
    getNextUtcResetIso(new Date('2024-02-29T12:00:00Z')),
    '2024-03-01T00:00:00.000Z'
  );
  assert.equal(
    getNextUtcResetIso('2026-12-31T23:00:00Z'),
    '2027-01-01T00:00:00.000Z'
  );
});

test('applyDailyGrant grants +70 once per UTC day, never stacks missed days, and preserves Thursday balance', () => {
  // 2026-12-22T23:59:59Z -> 2026-12-23T00:00:00Z grants +70
  const rollover = applyDailyGrant({
    vouchersRemaining: 100,
    lastGrantDateUtc: getUtcDateString('2026-12-22T23:59:59Z'),
    now: new Date('2026-12-23T00:00:00Z')
  });
  assert.deepEqual(rollover, {
    vouchersRemaining: 100 + DAILY_VOUCHER_GRANT,
    grantedAmount: 70,
    lastGrantDateUtc: '2026-12-23',
    walletFull: false
  });

  // Same-day revisit grants 0
  const sameDay = applyDailyGrant({
    vouchersRemaining: 170,
    lastGrantDateUtc: '2026-12-23',
    now: new Date('2026-12-23T18:45:00Z')
  });
  assert.deepEqual(sameDay, {
    vouchersRemaining: 170,
    grantedAmount: 0,
    lastGrantDateUtc: '2026-12-23',
    walletFull: false
  });

  // Missing 5 days (2026-12-17 -> 2026-12-22) grants +70 once, NOT 350
  const missedFiveDays = applyDailyGrant({
    vouchersRemaining: 100,
    lastGrantDateUtc: '2026-12-17',
    now: new Date('2026-12-22T09:00:00Z')
  });
  assert.deepEqual(missedFiveDays, {
    vouchersRemaining: 170,
    grantedAmount: 70,
    lastGrantDateUtc: '2026-12-22',
    walletFull: false
  });

  // Thursday (2026-12-24) preserves unused 310 -> 380 (never wiped!)
  const thursday = applyDailyGrant({
    vouchersRemaining: 310,
    lastGrantDateUtc: '2026-12-23',
    now: new Date('2026-12-24T12:00:00Z')
  });
  assert.equal(new Date('2026-12-24T12:00:00Z').getUTCDay(), 4);
  assert.deepEqual(thursday, {
    vouchersRemaining: 380,
    grantedAmount: 70,
    lastGrantDateUtc: '2026-12-24',
    walletFull: false
  });
});

test('applyDailyGrant caps wallet at MAX_VOUCHERS (650) and reports walletFull', () => {
  const atCap = applyDailyGrant({
    vouchersRemaining: MAX_VOUCHERS,
    lastGrantDateUtc: '2026-12-22',
    now: new Date('2026-12-23T00:00:00Z')
  });
  assert.deepEqual(atCap, {
    vouchersRemaining: 650,
    grantedAmount: 0,
    lastGrantDateUtc: '2026-12-23',
    walletFull: true
  });

  const partialCap = applyDailyGrant({
    vouchersRemaining: 620,
    lastGrantDateUtc: '2026-12-22',
    now: new Date('2026-12-23T00:00:00Z')
  });
  assert.deepEqual(partialCap, {
    vouchersRemaining: 650,
    grantedAmount: 30,
    lastGrantDateUtc: '2026-12-23',
    walletFull: true
  });

  const sameDayFull = applyDailyGrant({
    vouchersRemaining: 650,
    lastGrantDateUtc: '2026-12-23',
    now: new Date('2026-12-23T12:00:00Z')
  });
  assert.deepEqual(sameDayFull, {
    vouchersRemaining: 650,
    grantedAmount: 0,
    lastGrantDateUtc: '2026-12-23',
    walletFull: true
  });
});

test('applyExtraTimeDailyReset resets daily counts on new UTC day and preserves same-day counts', () => {
  const sameDay = applyExtraTimeDailyReset({
    pickResetDateUtc: '2026-12-22',
    top50UsedToday: EXTRA_TIME_CONFIG.top50.dailyLimit,
    top100UsedToday: EXTRA_TIME_CONFIG.top100.dailyLimit,
    now: new Date('2026-12-22T23:59:59Z')
  });
  assert.deepEqual(sameDay, {
    pickResetDateUtc: '2026-12-22',
    top50UsedToday: 1,
    top100UsedToday: 2
  });

  const nextDay = applyExtraTimeDailyReset({
    pickResetDateUtc: '2026-12-22',
    top50UsedToday: 1,
    top100UsedToday: 2,
    now: new Date('2026-12-23T00:00:00Z')
  });
  assert.deepEqual(nextDay, {
    pickResetDateUtc: '2026-12-23',
    top50UsedToday: 0,
    top100UsedToday: 0
  });
});

test('computeInitialRegisteredWallet enforces single 250 welcome bonus and clamps guest receipts', () => {
  const now = new Date('2026-12-22T15:00:00Z');

  assert.deepEqual(computeInitialRegisteredWallet({ now }), {
    vouchersRemaining: WELCOME_VOUCHERS,
    welcomeBonusClaimed: true,
    lastGrantDateUtc: '2026-12-22'
  });

  assert.deepEqual(
    computeInitialRegisteredWallet({
      verifiedGuestReceipt: { welcomeBonusClaimed: false, vouchersRemaining: 100 },
      now
    }),
    {
      vouchersRemaining: 250,
      welcomeBonusClaimed: true,
      lastGrantDateUtc: '2026-12-22'
    }
  );

  assert.deepEqual(
    computeInitialRegisteredWallet({
      verifiedGuestReceipt: { welcomeBonusClaimed: true, vouchersRemaining: 10 },
      now
    }),
    {
      vouchersRemaining: 10,
      welcomeBonusClaimed: true,
      lastGrantDateUtc: '2026-12-22'
    }
  );

  assert.deepEqual(
    computeInitialRegisteredWallet({
      verifiedGuestReceipt: { welcomeBonusClaimed: true, vouchersRemaining: 650 },
      now
    }),
    {
      vouchersRemaining: 250,
      welcomeBonusClaimed: true,
      lastGrantDateUtc: '2026-12-22'
    }
  );

  assert.deepEqual(
    computeInitialRegisteredWallet({
      verifiedGuestReceipt: { welcomeBonusClaimed: true, vouchersRemaining: -40 },
      now
    }),
    {
      vouchersRemaining: 0,
      welcomeBonusClaimed: true,
      lastGrantDateUtc: '2026-12-22'
    }
  );
});

test('EXCHANGE_RECIPES and isFodderEligible match exchange rules', () => {
  assert.deepEqual(EXCHANGE_RECIPES, {
    pool_b: { requiredC: 10, rewardPool: 'B', requiresConfirm: false },
    pool_a: { requiredBOrHigher: 10, rewardPool: 'A', requiresConfirm: true },
    max_ovr: { requiredA: 2, requiredB: 5, rewardPool: 'MAX', requiresConfirm: true }
  });

  assert.equal(isFodderEligible('pool_b', makeItem('c1', 'C', 110)), true);
  assert.equal(isFodderEligible('pool_b', makeItem('b1', 'B', 118)), false);
  assert.equal(isFodderEligible('pool_b', makeItem('a1', 'A', 124)), false);

  assert.equal(isFodderEligible('pool_a', makeItem('b1', 'B', 118)), true);
  assert.equal(isFodderEligible('pool_a', makeItem('a1', 'A', 124)), true);
  assert.equal(isFodderEligible('pool_a', makeItem('c1', 'C', 110)), false);

  assert.equal(isFodderEligible('max_ovr', makeItem('a1', 'A', 124)), true);
  assert.equal(isFodderEligible('max_ovr', makeItem('b1', 'B', 118)), true);
  assert.equal(isFodderEligible('max_ovr', makeItem('c1', 'C', 110)), false);

  assert.equal(
    isFodderEligible('pool_b', makeItem('c-del', 'C', 110, { deletedAt: '2026-12-22T00:00:00Z' })),
    false
  );
  assert.equal(isFodderEligible('unknown_recipe', makeItem('c1', 'C', 110)), false);
});

test('validateExchangeSelection validates cross-event fodder, duplicates, pool eligibility, counts, and target revision state', () => {
  const activeTarget = {
    id: 'rev_target',
    status: 'active',
    isPaused: false,
    expiresAt: '2026-12-30T00:00:00.000Z',
    maxOvrCount: 3
  };
  const now = new Date('2026-12-22T12:00:00Z');

  // Accepts 10 Pool C items across mixed events for pool_b
  const mixedPoolC = Array.from({ length: 10 }, (_, idx) =>
    makeItem(`c-${idx}`, 'C', 110 + (idx % 3), {
      eventId: idx % 2 === 0 ? 'event_toty' : 'event_tots'
    })
  );
  assert.deepEqual(
    validateExchangeSelection({
      recipe: 'pool_b',
      selectedItems: mixedPoolC,
      targetRevision: { ...activeTarget, maxOvrCount: 0 },
      now
    }),
    { ok: true }
  );

  // Rejects duplicate item.ids
  const withDuplicates = [...mixedPoolC.slice(0, 9), mixedPoolC[0]];
  const dupResult = validateExchangeSelection({
    recipe: 'pool_b',
    selectedItems: withDuplicates,
    targetRevision: activeTarget,
    now
  });
  assert.equal(dupResult.ok, false);
  assert.equal(dupResult.code, 'DUPLICATE_ITEMS');

  // Rejects pool_a with 9 B + 1 C
  const nineBOneC = [
    ...Array.from({ length: 9 }, (_, idx) => makeItem(`b-${idx}`, 'B', 118)),
    makeItem('c-stray', 'C', 112)
  ];
  const poolABadPool = validateExchangeSelection({
    recipe: 'pool_a',
    selectedItems: nineBOneC,
    targetRevision: activeTarget,
    now
  });
  assert.equal(poolABadPool.ok, false);
  assert.equal(poolABadPool.code, 'INELIGIBLE_FODDER');

  // Rejects max_ovr with 3A + 4B
  const threeAFourB = [
    ...Array.from({ length: 3 }, (_, idx) => makeItem(`a-${idx}`, 'A', 124)),
    ...Array.from({ length: 4 }, (_, idx) => makeItem(`b-${idx}`, 'B', 118))
  ];
  const maxOvrWrongSplit = validateExchangeSelection({
    recipe: 'max_ovr',
    selectedItems: threeAFourB,
    targetRevision: activeTarget,
    now
  });
  assert.equal(maxOvrWrongSplit.ok, false);
  assert.equal(maxOvrWrongSplit.code, 'INVALID_COUNT');

  // Accepts max_ovr with 2A + 5B
  const twoAFiveB = [
    ...Array.from({ length: 2 }, (_, idx) => makeItem(`a-${idx}`, 'A', 124)),
    ...Array.from({ length: 5 }, (_, idx) => makeItem(`b-${idx}`, 'B', 118))
  ];
  assert.deepEqual(
    validateExchangeSelection({
      recipe: 'max_ovr',
      selectedItems: twoAFiveB,
      targetRevision: activeTarget,
      now
    }),
    { ok: true }
  );

  // Rejects max_ovr if target revision has maxOvrCount === 0 (NO_MAX_OVR_POOL)
  const emptyMaxOvrTarget = validateExchangeSelection({
    recipe: 'max_ovr',
    selectedItems: twoAFiveB,
    targetRevision: { ...activeTarget, maxOvrCount: 0 },
    now
  });
  assert.equal(emptyMaxOvrTarget.ok, false);
  assert.equal(emptyMaxOvrTarget.code, 'NO_MAX_OVR_POOL');

  // Rejects paused or expired target revision
  const pausedTarget = validateExchangeSelection({
    recipe: 'pool_b',
    selectedItems: mixedPoolC,
    targetRevision: { ...activeTarget, isPaused: true },
    now
  });
  assert.equal(pausedTarget.ok, false);
  assert.equal(pausedTarget.code, 'DRAFT_PAUSED');

  const expiredTarget = validateExchangeSelection({
    recipe: 'pool_b',
    selectedItems: mixedPoolC,
    targetRevision: { ...activeTarget, expiresAt: '2026-12-22T11:59:59.000Z' },
    now
  });
  assert.equal(expiredTarget.ok, false);
  assert.equal(expiredTarget.code, 'TARGET_EXPIRED');
});

test('autoSelectLowestFodder picks lowest-OVR eligible items sorted by ovr then createdAt without touching higher-OVR items', () => {
  const inventoryItems = [
    makeItem('c-high-1', 'C', 114, { createdAt: '2026-12-19T10:00:00Z' }),
    makeItem('c-high-2', 'C', 113, { createdAt: '2026-12-19T10:00:00Z' }),
    makeItem('c-tie-newer', 'C', 111, { createdAt: '2026-12-21T10:00:00Z' }),
    makeItem('c-tie-older', 'C', 111, { createdAt: '2026-12-20T10:00:00Z' }),
    ...Array.from({ length: 8 }, (_, idx) =>
      makeItem(`c-low-${idx}`, 'C', 109 + (idx % 2), { createdAt: `2026-12-${10 + idx}T10:00:00Z` })
    ),
    makeItem('c-deleted', 'C', 101, { deletedAt: '2026-12-21T00:00:00Z' }),
    makeItem('b-high', 'B', 120, { createdAt: '2026-12-18T10:00:00Z' }),
    ...Array.from({ length: 5 }, (_, idx) =>
      makeItem(`b-low-${idx}`, 'B', 116 + (idx % 2), { createdAt: `2026-12-${10 + idx}T10:00:00Z` })
    ),
    makeItem('a-high', 'A', 125, { createdAt: '2026-12-18T10:00:00Z' }),
    makeItem('a-mid', 'A', 123, { createdAt: '2026-12-19T10:00:00Z' }),
    makeItem('a-low', 'A', 122, { createdAt: '2026-12-20T10:00:00Z' })
  ];

  // pool_b: 10 lowest C items (8 from c-low-* + c-tie-older + c-tie-newer, skipping c-deleted and c-high-*)
  const selectedPoolB = autoSelectLowestFodder({ recipe: 'pool_b', inventoryItems });
  assert.equal(selectedPoolB.length, 10);
  assert.ok(!selectedPoolB.includes('c-high-1'));
  assert.ok(!selectedPoolB.includes('c-high-2'));
  assert.ok(!selectedPoolB.includes('c-deleted'));
  assert.ok(selectedPoolB.indexOf('c-tie-older') < selectedPoolB.indexOf('c-tie-newer'));

  // max_ovr: 5 lowest B + 2 lowest A, never touching b-high or a-high
  const selectedMaxOvr = autoSelectLowestFodder({ recipe: 'max_ovr', inventoryItems });
  assert.equal(selectedMaxOvr.length, 7);
  assert.ok(!selectedMaxOvr.includes('b-high'));
  assert.ok(!selectedMaxOvr.includes('a-high'));
  assert.ok(selectedMaxOvr.includes('a-low'));
  assert.ok(selectedMaxOvr.includes('a-mid'));

  // Validate selected items pass validateExchangeSelection
  const byId = new Map(inventoryItems.map((item) => [item.id, item]));
  assert.deepEqual(
    validateExchangeSelection({
      recipe: 'max_ovr',
      selectedItems: selectedMaxOvr.map((id) => byId.get(id)),
      targetRevision: { status: 'active', maxOvrCount: 2 }
    }),
    { ok: true }
  );
});

test('autoSelectLowestFodder treats null, blank, and boolean ovr values as Infinity instead of 0', () => {
  const inventoryItems = [
    makeItem('c-null', 'C', null, { createdAt: '2026-12-01T00:00:00Z' }),
    makeItem('c-empty', 'C', '', { createdAt: '2026-12-01T00:00:00Z' }),
    makeItem('c-spaces', 'C', '   ', { createdAt: '2026-12-01T00:00:00Z' }),
    makeItem('c-bool', 'C', false, { createdAt: '2026-12-01T00:00:00Z' }),
    ...Array.from({ length: 10 }, (_, idx) =>
      makeItem(`c-valid-${idx}`, 'C', 110 + idx, { createdAt: '2026-12-20T00:00:00Z' })
    )
  ];

  const selected = autoSelectLowestFodder({ recipe: 'pool_b', inventoryItems });
  assert.equal(selected.length, 10);
  for (const blankId of ['c-null', 'c-empty', 'c-spaces', 'c-bool']) {
    assert.ok(!selected.includes(blankId), `expected ${blankId} not to be auto-selected ahead of valid OVR`);
  }
  assert.deepEqual(
    selected,
    Array.from({ length: 10 }, (_, idx) => `c-valid-${idx}`)
  );
});
