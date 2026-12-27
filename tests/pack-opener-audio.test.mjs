import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  DEFAULT_WHITE_FLASH_GAIN,
  PACK_AUDIO_PATHS,
  createPackAudioManager
} from '../app/components/pack-opener/audio-core.mjs';
import {
  GUEST_STATE_STORAGE_KEY,
  loadGuestState,
  saveGuestState,
  guestOpenDraftPacks,
  guestOpenExtraTimePick,
  guestClaimExtraTimePick,
  guestExecuteExchange,
  guestDeleteInventory,
  guestRestoreInventory,
  syncGuestReceiptWithServer
} from '../app/components/pack-opener/guest-store-core.mjs';
import {
  openDraftPacksRequest,
  executeExchangeRequest,
  openExtraTimePickRequest,
  claimExtraTimePickRequest,
  fetchPackOpenerState
} from '../app/components/pack-opener/api-client-core.mjs';
import { createCryptoRandFloat } from '../src/lib/pack-opener/crypto-rng.mjs';
import { resolvePackOpening } from '../src/lib/pack-opener/engine.mjs';
import { PPM_SCALE } from '../src/lib/pack-opener/constants.mjs';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    }
  };
}

function createFakeAudioHarness({ rejectPlay = false } = {}) {
  const instances = [];

  class FakeAudio {
    constructor(src) {
      this.src = src;
      this.preload = '';
      this.volume = 1;
      this.currentTime = 0;
      this.playCalls = 0;
      this.pauseCalls = 0;
      this.loadCalls = 0;
      instances.push(this);
    }

    load() {
      this.loadCalls += 1;
    }

    play() {
      this.playCalls += 1;
      if (rejectPlay) {
        return Promise.reject(new Error('Autoplay blocked'));
      }
      return Promise.resolve();
    }

    pause() {
      this.pauseCalls += 1;
    }
  }

  return { AudioCtor: FakeAudio, instances };
}

function makeFixtureEvent() {
  const event = {
    id: 'evt-1',
    slug: 'toty-draft-a',
    name: 'TOTY 26',
    draftLetter: 'A',
    pityGroupId: 'toty-26',
    status: 'active',
    activeRevisionId: 'rev-1',
    startAt: '2026-12-01T00:00:00.000Z',
    expiresAt: '2027-01-31T00:00:00.000Z'
  };
  const revision = {
    id: 'rev-1',
    probAPpm: 15_000,
    probBPpm: 180_000,
    probCPpm: 805_000,
    effectiveProbAPpm: 22_977,
    effectiveProbBPpm: 207_410,
    effectiveProbCPpm: 769_613,
    guaranteeA: 70,
    guaranteeB: 10,
    tradableChancePpm: 0,
    bonusCoins: 100_000
  };
  const players = [
    {
      playerId: 'a-1',
      pool: 'A',
      ovr: 124,
      position: 'ST',
      isMaxOvr: true,
      weightPpm: PPM_SCALE,
      cardSnapshot: { playerId: 'a-1', name: 'Striker A', ovr: 124, position: 'ST' }
    },
    {
      playerId: 'b-1',
      pool: 'B',
      ovr: 118,
      position: 'CM',
      isMaxOvr: false,
      weightPpm: PPM_SCALE,
      cardSnapshot: { playerId: 'b-1', name: 'Mid B', ovr: 118, position: 'CM' }
    },
    {
      playerId: 'c-1',
      pool: 'C',
      ovr: 112,
      position: 'GK',
      isMaxOvr: false,
      weightPpm: PPM_SCALE,
      cardSnapshot: { playerId: 'c-1', name: 'Keeper C', ovr: 112, position: 'GK' }
    }
  ];
  return { event, revision, players };
}

test('PACK_AUDIO_PATHS exposes all 6 required sound keys', () => {
  assert.deepEqual(Object.keys(PACK_AUDIO_PATHS).sort(), [
    'menuClick',
    'normalReveal',
    'poolA',
    'walkoutApplause',
    'walkoutStart',
    'whiteFlash'
  ]);
  assert.equal(PACK_AUDIO_PATHS.whiteFlash, '/assets/audio/pack-opener/pack-white-flash.m4a');
  assert.equal(PACK_AUDIO_PATHS.poolA, '/assets/audio/pack-opener/cardpool-book-rare.m4a');
  assert.equal(PACK_AUDIO_PATHS.normalReveal, '/assets/audio/pack-opener/normal-card-reveal.m4a');
  assert.equal(PACK_AUDIO_PATHS.menuClick, '/assets/audio/pack-opener/menu-click.m4a');
  assert.equal(PACK_AUDIO_PATHS.walkoutStart, '/assets/audio/pack-opener/winter-wonders-start.m4a');
  assert.equal(PACK_AUDIO_PATHS.walkoutApplause, '/assets/audio/pack-opener/winter-wonders-applause.m4a');
});

test('menuClick called twice within 30ms invokes play() once; called 70ms apart invokes twice with default volume 0.4', async () => {
  let now = 1000;
  const { AudioCtor, instances } = createFakeAudioHarness();
  const storage = createMemoryStorage();
  const manager = createPackAudioManager({ AudioCtor, storage, nowFn: () => now });

  await manager.play('menuClick');
  now += 30;
  await manager.play('menuClick');

  assert.equal(instances.length, 1);
  assert.equal(instances[0].playCalls, 1);
  assert.equal(instances[0].volume, 0.4);

  now += 40; // 70ms since first call
  await manager.play('menuClick');
  assert.equal(instances[0].playCalls, 2);
});

test('stopAll() pauses active audio and resets currentTime = 0', async () => {
  const { AudioCtor, instances } = createFakeAudioHarness();
  const storage = createMemoryStorage();
  const manager = createPackAudioManager({ AudioCtor, storage, nowFn: () => 5000 });

  assert.equal(manager.getCurrentTime('whiteFlash'), null);
  await manager.play('whiteFlash');
  await manager.play('poolA');
  instances[0].currentTime = 2.4;
  instances[1].currentTime = 1.1;
  assert.equal(manager.getCurrentTime('whiteFlash'), 2.4);

  manager.stopAll();

  assert.equal(instances[0].pauseCalls, 1);
  assert.equal(instances[0].currentTime, 0);
  assert.equal(instances[1].pauseCalls, 1);
  assert.equal(instances[1].currentTime, 0);
  assert.equal(manager.getCurrentTime('whiteFlash'), 0);
});

test('rejected audio.play() promise resolves silently with zero unhandled rejection', async () => {
  let unhandledCount = 0;
  const onUnhandled = () => {
    unhandledCount += 1;
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    const { AudioCtor, instances } = createFakeAudioHarness({ rejectPlay: true });
    const manager = createPackAudioManager({
      AudioCtor,
      storage: createMemoryStorage(),
      nowFn: () => 100
    });

    await assert.doesNotReject(async () => {
      const played = await manager.play('poolA');
      assert.equal(played, false);
    });
    assert.equal(instances[0].playCalls, 1);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(unhandledCount, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('setMuted(true) blocks all future play() calls and persists in storage', async () => {
  const storage = createMemoryStorage();
  const harnessA = createFakeAudioHarness();
  const managerA = createPackAudioManager({
    AudioCtor: harnessA.AudioCtor,
    storage,
    nowFn: () => 100
  });

  assert.equal(managerA.isMuted(), false);
  managerA.setMuted(true);
  assert.equal(managerA.isMuted(), true);

  await managerA.play('whiteFlash');
  await managerA.play('poolA');
  await managerA.play('normalReveal');
  await managerA.play('menuClick');
  assert.equal(harnessA.instances.reduce((sum, a) => sum + a.playCalls, 0), 0);

  const harnessB = createFakeAudioHarness();
  const managerB = createPackAudioManager({
    AudioCtor: harnessB.AudioCtor,
    storage,
    nowFn: () => 200
  });
  assert.equal(managerB.isMuted(), true);
  await managerB.play('poolA');
  assert.equal(harnessB.instances.length, 0);

  managerB.setMuted(false);
  assert.equal(managerB.isMuted(), false);
  await managerB.play('normalReveal');
  assert.equal(harnessB.instances[0].playCalls, 1);
});

test('whiteFlash boosts gain via Web Audio GainNode + limiter when AudioContext is available', async () => {
  const { AudioCtor } = createFakeAudioHarness();
  let createdGainNode = null;
  let resumeCalls = 0;

  class FakeAudioContext {
    constructor() {
      this.state = 'suspended';
      this.destination = { kind: 'dest' };
    }

    resume() {
      resumeCalls += 1;
      this.state = 'running';
      return Promise.resolve();
    }

    createDynamicsCompressor() {
      return {
        threshold: { value: 0 },
        knee: { value: 0 },
        ratio: { value: 0 },
        attack: { value: 0 },
        release: { value: 0 },
        connect() {}
      };
    }

    createMediaElementSource() {
      return { connect() {} };
    }

    createGain() {
      createdGainNode = { gain: { value: 1 }, connect() {} };
      return createdGainNode;
    }
  }

  const manager = createPackAudioManager({
    AudioCtor,
    AudioContextCtor: FakeAudioContext,
    storage: createMemoryStorage(),
    nowFn: () => 100
  });

  const ok = await manager.play('whiteFlash');
  assert.equal(ok, true);
  assert.equal(resumeCalls, 1);
  assert.equal(createdGainNode.gain.value, DEFAULT_WHITE_FLASH_GAIN);
  assert.ok(DEFAULT_WHITE_FLASH_GAIN > 1);
});

test('bundled .m4a files exist in public/assets/audio/pack-opener with exact byte sizes', () => {
  const baseDir = path.resolve(process.cwd(), 'public/assets/audio/pack-opener');
  const expected = {
    'pack-white-flash.m4a': 179554,
    'cardpool-book-rare.m4a': 48742,
    'normal-card-reveal.m4a': 57684,
    'menu-click.m4a': 15789,
    'winter-wonders-start.m4a': 554329,
    'winter-wonders-applause.m4a': 61278
  };
  for (const [name, size] of Object.entries(expected)) {
    const stat = fs.statSync(path.join(baseDir, name));
    assert.equal(stat.size, size, `Size mismatch for ${name}`);
  }
});

test('engine.mjs is browser-safe (no node: imports) and crypto-rng.mjs exports createCryptoRandFloat', () => {
  const engineSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/lib/pack-opener/engine.mjs'),
    'utf8'
  );
  assert.equal(/\bfrom\s+['"]node:/.test(engineSource), false);
  const randFloat = createCryptoRandFloat();
  const val = randFloat();
  assert.ok(typeof val === 'number' && val >= 0 && val < 1);

  const { revision, players } = makeFixtureEvent();
  const result = resolvePackOpening({
    revision: {
      ...revision,
      pools: {
        A: players.filter((p) => p.pool === 'A'),
        B: players.filter((p) => p.pool === 'B'),
        C: players.filter((p) => p.pool === 'C')
      }
    },
    pity: { a: 70, b: 10 },
    count: 1
  });
  assert.equal(result.pulls.length, 1);
});

test('guest-store matches server state shape, recovers from corrupt JSON, and runs full local game loop', () => {
  const storage = createMemoryStorage({
    [GUEST_STATE_STORAGE_KEY]: '{not-valid-json'
  });
  const day1 = '2026-12-23T12:00:00.000Z';
  const initial = loadGuestState(day1, { storage });

  assert.deepEqual(Object.keys(initial).sort(), [
    'activeInventoryCount',
    'inventory',
    'maxInventoryItems',
    'nextGrantAtUtc',
    'pendingPicks',
    'pityByGroup',
    'serverNowUtc',
    'stats',
    'wallet'
  ]);
  assert.equal(initial.wallet.vouchersRemaining, 250);
  assert.equal(initial.wallet.welcomeBonusClaimed, true);
  assert.equal(initial.wallet.dailyGrant, 70);
  assert.equal(initial.wallet.maxVouchers, 650);
  assert.equal(initial.maxInventoryItems, 250);

  const { event, revision, players } = makeFixtureEvent();
  const open10 = guestOpenDraftPacks({
    event,
    revision,
    players,
    count: 10,
    now: day1,
    randFloat: () => 0.99,
    storage
  });
  assert.equal(open10.ok, true);
  assert.equal(open10.data.pulls.length, 10);
  assert.equal(open10.data.wallet.vouchersRemaining, 240);
  assert.equal(open10.data.activeInventoryCount, 10);
  assert.equal(typeof open10.data.stats.best10xScore, 'string');
  assert.equal(open10.data.nextPity.pityALeft, 60);
  assert.equal(open10.data.nextPity.pityBLeft, 10);

  // Soft-delete 1 card and restore it.
  const firstId = open10.data.inventoryItems[0].id;
  const del = guestDeleteInventory({ itemIds: [firstId], now: day1, storage });
  assert.equal(del.ok, true);
  assert.equal(del.data.activeInventoryCount, 9);

  const restore = guestRestoreInventory({ itemId: firstId, now: day1, storage });
  assert.equal(restore.ok, true);
  assert.equal(restore.data.activeInventoryCount, 10);

  // Daily grant applies next UTC day without stacking missed days.
  const day5 = '2026-12-27T01:00:00.000Z';
  const refreshed = loadGuestState(day5, { storage });
  assert.equal(refreshed.wallet.vouchersRemaining, 310);

  // Extra Time open & claim.
  const etPool = {
    id: 'et-rev-1',
    poolType: 'top50',
    costVouchers: 240,
    dailyLimit: 1,
    players: Array.from({ length: 5 }, (_, idx) => ({
      playerId: `et-${idx + 1}`,
      ovr: 125 - idx,
      position: 'ST',
      weightPpm: 200_000,
      cardSnapshot: { playerId: `et-${idx + 1}`, name: `ET ${idx + 1}`, ovr: 125 - idx, position: 'ST' }
    }))
  };
  const etOpen = guestOpenExtraTimePick({
    poolType: 'top50',
    pool: etPool,
    now: day5,
    randFloat: () => 0.1,
    storage
  });
  assert.equal(etOpen.ok, true);
  assert.equal(etOpen.data.wallet.vouchersRemaining, 70);
  assert.equal(etOpen.data.wallet.top50UsedToday, 1);
  assert.equal(etOpen.data.pendingPick.choices.length, 4);

  const chosenId = etOpen.data.pendingPick.choices[0].playerId;
  const etClaim = guestClaimExtraTimePick({
    pendingPickId: etOpen.data.pendingPick.id,
    playerId: chosenId,
    now: day5,
    storage
  });
  assert.equal(etClaim.ok, true);
  assert.equal(etClaim.data.inventoryItem.pool, 'ET');
  assert.equal(etClaim.data.activeInventoryCount, 11);

  // Exchange 10 C cards (9 C + 1 B from 10x open fails eligibility, so seed 10 C cleanly).
  const stateNow = loadGuestState(day5, { storage });
  const cIds = stateNow.inventory.filter((i) => i.pool === 'C').map((i) => i.id);
  assert.equal(cIds.length, 9);
  stateNow.inventory.push({
    id: 'extra-c-10',
    sourceEventId: event.id,
    sourceRevisionId: revision.id,
    sourceLabel: 'TOTY 26 Draft A',
    playerId: 'c-1',
    pool: 'C',
    ovr: 112,
    position: 'GK',
    isTradable: false,
    acquiredVia: 'draft_1x',
    cardSnapshot: { playerId: 'c-1', name: 'Keeper C', ovr: 112, position: 'GK' },
    deletedAt: null,
    createdAt: day5
  });
  saveGuestState(stateNow, { storage });

  const ex = guestExecuteExchange({
    targetEvent: event,
    targetRevision: revision,
    targetPlayers: players,
    recipe: 'pool_b',
    itemIds: [...cIds, 'extra-c-10'],
    now: day5,
    randFloat: () => 0.1,
    storage
  });
  assert.equal(ex.ok, true);
  assert.equal(ex.data.rewardItem.pool, 'B');
  assert.equal(ex.data.activeInventoryCount, 3); // 12 - 10 + 1
});

test('syncGuestReceiptWithServer swallows offline errors and syncs lower server-signed balance', async () => {
  const storage = createMemoryStorage();
  loadGuestState('2026-12-23T00:00:00.000Z', { storage });

  const offline = await syncGuestReceiptWithServer({
    storage,
    fetchImpl: async () => {
      throw new Error('offline');
    }
  });
  assert.equal(offline.ok, false);
  assert.equal(offline.synced, false);

  const synced = await syncGuestReceiptWithServer({
    storage,
    fetchImpl: async (url, init) => {
      assert.equal(url, '/api/pack-opener/guest-session');
      assert.equal(init.method, 'POST');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          hasReceipt: true,
          receipt: {
            gid: 'srv-gid-1',
            welcomeBonusClaimed: true,
            vouchersRemaining: 180,
            lastGrantDateUtc: '2026-12-23'
          },
          grantedAmount: 0
        })
      };
    }
  });
  assert.equal(synced.ok, true);
  assert.equal(synced.synced, true);
  const after = loadGuestState('2026-12-23T00:05:00.000Z', { storage });
  assert.equal(after.wallet.vouchersRemaining, 180);
  assert.equal(after.wallet.userId, 'srv-gid-1');
});

test('syncGuestReceiptWithServer preserves concurrent pulls, inventory, pity, and stats made while fetch is in flight', async () => {
  const storage = createMemoryStorage();
  const now = '2026-12-23T12:00:00.000Z';
  loadGuestState(now, { storage });
  const { event, revision, players } = makeFixtureEvent();

  let resolveFetch;
  const fetchPromise = new Promise((resolve) => {
    resolveFetch = resolve;
  });

  const syncPromise = syncGuestReceiptWithServer({
    storage,
    now,
    fetchImpl: async () => fetchPromise
  });

  // Simulate a guest opening a 10x pack while the background receipt sync is still in flight.
  const openRes = guestOpenDraftPacks({
    event,
    revision,
    players,
    count: 10,
    now,
    randFloat: () => 0.99,
    storage
  });
  assert.equal(openRes.ok, true);
  assert.equal(openRes.data.wallet.vouchersRemaining, 240);
  assert.equal(openRes.data.activeInventoryCount, 10);

  resolveFetch({
    ok: true,
    status: 200,
    json: async () => ({
      hasReceipt: true,
      receipt: {
        gid: 'srv-gid-race',
        welcomeBonusClaimed: true,
        vouchersRemaining: 250,
        lastGrantDateUtc: '2026-12-23'
      },
      grantedAmount: 0
    })
  });

  const syncRes = await syncPromise;
  assert.equal(syncRes.ok, true);
  assert.equal(syncRes.synced, true);

  const after = loadGuestState(now, { storage });
  assert.equal(after.wallet.userId, 'srv-gid-race');
  assert.equal(after.wallet.vouchersRemaining, 240);
  assert.equal(after.activeInventoryCount, 10);
  assert.equal(after.stats.totalPulls, 10);
  assert.equal(after.pityByGroup['toty-26'].pityALeft, 60);
});

test('guestOpenDraftPacks recovers cleanly from corrupt pityByGroup entries without NaN or throwing', () => {
  const now = '2026-12-23T12:00:00.000Z';
  const { event, revision, players } = makeFixtureEvent();

  for (const corruptPity of [
    { 'toty-26': 'bad' },
    { 'toty-26': null },
    { 'toty-26': [] },
    { 'toty-26': { pityALeft: 'bad', pityBLeft: 'nope', pullsSinceLastA: 'x', totalGroupPulls: -5 } },
    { 'toty-26': { pityALeft: 'bad', pityBLeft: 5 } }
  ]) {
    const storage = createMemoryStorage({
      [GUEST_STATE_STORAGE_KEY]: JSON.stringify({
        wallet: {
          userId: 'guest',
          vouchersRemaining: 250,
          lastGrantDateUtc: '2026-12-23',
          pickResetDateUtc: '2026-12-23',
          top50UsedToday: 0,
          top100UsedToday: 0
        },
        pityByGroup: corruptPity
      })
    });

    const openRes = guestOpenDraftPacks({
      event,
      revision,
      players,
      count: 1,
      now,
      randFloat: () => 0.99,
      storage
    });
    assert.equal(openRes.ok, true);
    assert.equal(Number.isFinite(openRes.data.nextPity.pityALeft), true);
    assert.equal(Number.isFinite(openRes.data.nextPity.pityBLeft), true);
    assert.equal(openRes.data.nextPity.pityALeft, 69);
    const expectedB = corruptPity['toty-26']?.pityBLeft === 5 ? 4 : 9;
    assert.equal(openRes.data.nextPity.pityBLeft, expectedB);
  }
});

test('api-client attaches Idempotency-Key on mutations, reuses caller key, and normalizes responses', async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    if (url === '/api/pack-opener/state') {
      return {
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        json: async () => ({ code: 'UNAUTHORIZED', error: 'Authentication required.' })
      };
    }
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ ok: true })
    };
  };

  const stateRes = await fetchPackOpenerState({ fetchImpl: mockFetch });
  assert.deepEqual(stateRes, {
    ok: false,
    status: 401,
    code: 'UNAUTHORIZED',
    data: null,
    error: 'Authentication required.'
  });

  const openRes = await openDraftPacksRequest({
    eventId: 'evt-1',
    count: 10,
    fetchImpl: mockFetch
  });
  assert.equal(openRes.ok, true);
  assert.ok(calls[1].init.headers['Idempotency-Key']);

  await executeExchangeRequest({
    targetEventId: 'evt-1',
    recipe: 'pool_b',
    itemIds: ['i1'],
    idempotencyKey: 'fixed-key-123',
    fetchImpl: mockFetch
  });
  assert.equal(calls[2].init.headers['Idempotency-Key'], 'fixed-key-123');

  await openExtraTimePickRequest({
    poolType: 'top50',
    fetchImpl: mockFetch
  });
  assert.ok(calls[3].init.headers['Idempotency-Key']);

  await claimExtraTimePickRequest({
    pendingPickId: 'pick-1',
    playerId: 'p-1',
    idempotencyKey: 'claim-key-456',
    fetchImpl: mockFetch
  });
  assert.equal(calls[4].init.headers['Idempotency-Key'], 'claim-key-456');

  const netErr = await fetchPackOpenerState({
    fetchImpl: async () => {
      throw new Error('Failed to fetch');
    }
  });
  assert.equal(netErr.ok, false);
  assert.equal(netErr.status, 0);
  assert.equal(netErr.code, 'NETWORK_ERROR');
});

test('guestRestoreInventory enforces 10s UNDO_EXPIRED TTL (409)', () => {
  const storage = createMemoryStorage();
  const baseMs = Date.parse('2026-12-23T12:00:00.000Z');
  const baseIso = new Date(baseMs).toISOString();
  const { event, revision, players } = makeFixtureEvent();

  const opened = guestOpenDraftPacks({
    event,
    revision,
    players,
    count: 10,
    now: baseIso,
    randFloat: () => 0.99,
    storage
  });
  assert.equal(opened.ok, true);
  const [itemOk, itemExpired] = opened.data.inventoryItems;

  const del = guestDeleteInventory({
    itemIds: [itemOk.id, itemExpired.id],
    now: baseIso,
    storage
  });
  assert.equal(del.ok, true);
  assert.equal(del.data.activeInventoryCount, 8);

  const restoredAt10s = guestRestoreInventory({
    itemId: itemOk.id,
    now: new Date(baseMs + 10_000),
    storage
  });
  assert.equal(restoredAt10s.ok, true);
  assert.equal(restoredAt10s.data.activeInventoryCount, 9);

  const expiredAt11s = guestRestoreInventory({
    itemId: itemExpired.id,
    now: new Date(baseMs + 11_000),
    storage
  });
  assert.equal(expiredAt11s.ok, false);
  assert.equal(expiredAt11s.status, 409);
  assert.equal(expiredAt11s.code, 'UNDO_EXPIRED');
  assert.equal(expiredAt11s.error, 'Undo window expired (10 seconds).');
  assert.equal(loadGuestState(new Date(baseMs + 11_000), { storage }).activeInventoryCount, 9);
});
