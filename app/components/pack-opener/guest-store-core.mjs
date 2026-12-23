import {
  PPM_SCALE,
  WELCOME_VOUCHERS,
  DAILY_VOUCHER_GRANT,
  MAX_VOUCHERS,
  MAX_INVENTORY_ITEMS,
  EXTRA_TIME_CONFIG,
  formatCardSourceLabel
} from '../../../src/lib/pack-opener/constants.mjs';
import {
  resolvePackOpening,
  sampleExtraTimeChoices,
  scoreBest10xOpening,
  compare10xOpenings
} from '../../../src/lib/pack-opener/engine.mjs';
import { computePoolOddsBreakdown } from '../../../src/lib/pack-opener/odds.mjs';
import {
  getUtcDateString,
  getNextUtcResetIso,
  applyDailyGrant,
  applyExtraTimeDailyReset
} from '../../../src/lib/pack-opener/wallet.mjs';
import {
  EXCHANGE_RECIPES,
  validateExchangeSelection
} from '../../../src/lib/pack-opener/exchange.mjs';

export const GUEST_STATE_STORAGE_KEY = 'zenith_pack_opener_guest_state_v1';
const UINT32_RANGE = 0x1_0000_0000;
let fallbackIdCounter = 0;

function getDefaultStorage() {
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function generateId(prefix = 'guest') {
  const webCrypto = globalThis?.crypto;
  if (webCrypto && typeof webCrypto.randomUUID === 'function') {
    return webCrypto.randomUUID();
  }
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    webCrypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  fallbackIdCounter += 1;
  return `${prefix}-${Date.now()}-${fallbackIdCounter}`;
}

function defaultRandFloat() {
  const webCrypto = globalThis?.crypto;
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    const buffer = new Uint32Array(1);
    webCrypto.getRandomValues(buffer);
    return buffer[0] / UINT32_RANGE;
  }
  throw new Error('Cryptographic RNG (globalThis.crypto.getRandomValues) is unavailable; pass randFloat explicitly.');
}

function normalizeNowDate(now) {
  if (now === undefined || now === null) {
    return new Date();
  }
  const date = now instanceof Date ? new Date(now.getTime()) : new Date(now);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function createEmptyStats() {
  return {
    totalPulls: 0,
    totalVouchersSpent: 0,
    top50Openings: 0,
    top100Openings: 0,
    poolAHits: 0,
    poolBHits: 0,
    poolCHits: 0,
    totalDuplicatesReceived: 0,
    bestOvr: 0,
    bestOvrSnapshot: null,
    rarestBaseOddsPpm: null,
    rarestPullSnapshot: null,
    best10xScore: null,
    best10xOpening: null,
    sumPullsToA: 0,
    aCyclesCompleted: 0,
    avgPullsToA: null
  };
}

function createFreshRecord(nowDate) {
  const todayUtc = getUtcDateString(nowDate);
  return {
    wallet: {
      userId: 'guest',
      dailyGrant: DAILY_VOUCHER_GRANT,
      maxVouchers: MAX_VOUCHERS,
      welcomeBonusClaimed: true,
      vouchersRemaining: WELCOME_VOUCHERS,
      lastGrantDateUtc: todayUtc,
      pickResetDateUtc: todayUtc,
      top50UsedToday: 0,
      top100UsedToday: 0,
      guestMigratedAt: null,
      nextGrantAtUtc: getNextUtcResetIso(nowDate)
    },
    stats: createEmptyStats(),
    pityByGroup: {},
    pendingPicks: [],
    inventory: [],
    deletedInventory: [],
    seenPlayerIds: []
  };
}

function toNonNegInt(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : fallback;
}

function toPositiveIntOrNull(value) {
  const num = Number(value);
  return Number.isFinite(num) && num >= 1 ? Math.floor(num) : null;
}

function normalizePityByGroup(rawPityByGroup) {
  if (!rawPityByGroup || typeof rawPityByGroup !== 'object' || Array.isArray(rawPityByGroup)) {
    return { pityByGroup: {}, dirty: rawPityByGroup !== undefined && rawPityByGroup !== null };
  }
  const out = {};
  let dirty = false;
  for (const [groupId, entry] of Object.entries(rawPityByGroup)) {
    const safeGroupId = typeof groupId === 'string' ? groupId.trim() : '';
    if (!safeGroupId || !entry || typeof entry !== 'object' || Array.isArray(entry)) {
      dirty = true;
      continue;
    }
    const pityALeft = toPositiveIntOrNull(entry.pityALeft);
    const pityBLeft = toPositiveIntOrNull(entry.pityBLeft);
    const pullsSinceLastA = toNonNegInt(entry.pullsSinceLastA, 0);
    const totalGroupPulls = toNonNegInt(entry.totalGroupPulls, 0);
    if (pityALeft === null && pityBLeft === null) {
      dirty = true;
      continue;
    }
    if (
      pityALeft !== entry.pityALeft
      || pityBLeft !== entry.pityBLeft
      || pullsSinceLastA !== entry.pullsSinceLastA
      || totalGroupPulls !== entry.totalGroupPulls
      || entry.pityGroupId !== safeGroupId
    ) {
      dirty = true;
    }
    out[safeGroupId] = {
      pityGroupId: safeGroupId,
      pityALeft,
      pityBLeft,
      pullsSinceLastA,
      totalGroupPulls
    };
  }
  return { pityByGroup: out, dirty };
}

function normalizeStats(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const sumPullsToA = toNonNegInt(src.sumPullsToA, 0);
  const aCyclesCompleted = toNonNegInt(src.aCyclesCompleted, 0);
  return {
    totalPulls: toNonNegInt(src.totalPulls, 0),
    totalVouchersSpent: toNonNegInt(src.totalVouchersSpent, 0),
    top50Openings: toNonNegInt(src.top50Openings, 0),
    top100Openings: toNonNegInt(src.top100Openings, 0),
    poolAHits: toNonNegInt(src.poolAHits, 0),
    poolBHits: toNonNegInt(src.poolBHits, 0),
    poolCHits: toNonNegInt(src.poolCHits, 0),
    totalDuplicatesReceived: toNonNegInt(src.totalDuplicatesReceived, 0),
    bestOvr: toNonNegInt(src.bestOvr, 0),
    bestOvrSnapshot: src.bestOvrSnapshot && typeof src.bestOvrSnapshot === 'object' ? src.bestOvrSnapshot : null,
    rarestBaseOddsPpm: Number.isInteger(src.rarestBaseOddsPpm) ? src.rarestBaseOddsPpm : null,
    rarestPullSnapshot: src.rarestPullSnapshot && typeof src.rarestPullSnapshot === 'object' ? src.rarestPullSnapshot : null,
    best10xScore: src.best10xScore === null || src.best10xScore === undefined ? null : String(src.best10xScore),
    best10xOpening: src.best10xOpening && typeof src.best10xOpening === 'object' ? src.best10xOpening : null,
    sumPullsToA,
    aCyclesCompleted,
    avgPullsToA: aCyclesCompleted > 0 ? sumPullsToA / aCyclesCompleted : null
  };
}

function normalizeRecord(raw, nowDate) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { record: createFreshRecord(nowDate), dirty: true };
  }
  const todayUtc = getUtcDateString(nowDate);
  const rawWallet = raw.wallet && typeof raw.wallet === 'object' ? raw.wallet : {};

  let grant;
  let pickReset;
  let dirty = false;
  try {
    grant = applyDailyGrant({
      vouchersRemaining: toNonNegInt(rawWallet.vouchersRemaining, WELCOME_VOUCHERS),
      lastGrantDateUtc: rawWallet.lastGrantDateUtc || todayUtc,
      now: nowDate,
      dailyGrant: DAILY_VOUCHER_GRANT,
      maxVouchers: MAX_VOUCHERS
    });
    pickReset = applyExtraTimeDailyReset({
      pickResetDateUtc: rawWallet.pickResetDateUtc || todayUtc,
      top50UsedToday: toNonNegInt(rawWallet.top50UsedToday, 0),
      top100UsedToday: toNonNegInt(rawWallet.top100UsedToday, 0),
      now: nowDate
    });
  } catch {
    return { record: createFreshRecord(nowDate), dirty: true };
  }

  if (
    grant.vouchersRemaining !== rawWallet.vouchersRemaining
    || grant.lastGrantDateUtc !== rawWallet.lastGrantDateUtc
    || pickReset.pickResetDateUtc !== rawWallet.pickResetDateUtc
    || pickReset.top50UsedToday !== rawWallet.top50UsedToday
    || pickReset.top100UsedToday !== rawWallet.top100UsedToday
  ) {
    dirty = true;
  }

  const inventory = Array.isArray(raw.inventory)
    ? raw.inventory.filter((item) => item && typeof item === 'object' && item.id && item.deletedAt == null)
    : [];
  const deletedInventory = Array.isArray(raw.deletedInventory)
    ? raw.deletedInventory.filter((item) => item && typeof item === 'object' && item.id && item.deletedAt != null)
    : [];
  const activeIds = new Set(inventory.map((i) => String(i.id)));
  const cleanDeleted = deletedInventory.filter((i) => !activeIds.has(String(i.id)));

  const seenSet = new Set(
    Array.isArray(raw.seenPlayerIds)
      ? raw.seenPlayerIds.map((id) => String(id)).filter(Boolean)
      : []
  );
  for (const item of inventory) {
    if (item.playerId !== undefined && item.playerId !== null) {
      seenSet.add(String(item.playerId));
    }
  }

  const { pityByGroup, dirty: pityDirty } = normalizePityByGroup(raw.pityByGroup);
  if (pityDirty) {
    dirty = true;
  }

  const record = {
    wallet: {
      userId: typeof rawWallet.userId === 'string' && rawWallet.userId.trim() ? rawWallet.userId.trim() : 'guest',
      dailyGrant: DAILY_VOUCHER_GRANT,
      maxVouchers: MAX_VOUCHERS,
      welcomeBonusClaimed: true,
      vouchersRemaining: grant.vouchersRemaining,
      lastGrantDateUtc: grant.lastGrantDateUtc,
      pickResetDateUtc: pickReset.pickResetDateUtc,
      top50UsedToday: pickReset.top50UsedToday,
      top100UsedToday: pickReset.top100UsedToday,
      guestMigratedAt: null,
      nextGrantAtUtc: getNextUtcResetIso(nowDate)
    },
    stats: normalizeStats(raw.stats),
    pityByGroup,
    pendingPicks: Array.isArray(raw.pendingPicks)
      ? raw.pendingPicks.filter((p) => p && typeof p === 'object' && p.id && p.claimedAt == null)
      : [],
    inventory,
    deletedInventory: cleanDeleted,
    seenPlayerIds: Array.from(seenSet)
  };

  return { record, dirty };
}

function toPublicState(record, nowDate) {
  return {
    wallet: {
      ...record.wallet,
      nextGrantAtUtc: getNextUtcResetIso(nowDate)
    },
    stats: normalizeStats(record.stats),
    pityByGroup: { ...record.pityByGroup },
    pendingPicks: [...record.pendingPicks],
    inventory: [...record.inventory],
    activeInventoryCount: record.inventory.length,
    maxInventoryItems: MAX_INVENTORY_ITEMS,
    serverNowUtc: nowDate.toISOString(),
    nextGrantAtUtc: getNextUtcResetIso(nowDate)
  };
}

function readRawRecord(storage) {
  if (!storage || typeof storage.getItem !== 'function') {
    return null;
  }
  try {
    const rawText = storage.getItem(GUEST_STATE_STORAGE_KEY);
    if (!rawText) {
      return null;
    }
    return JSON.parse(rawText);
  } catch {
    return null;
  }
}

function writeRawRecord(storage, record) {
  if (!storage || typeof storage.setItem !== 'function') {
    return;
  }
  try {
    storage.setItem(GUEST_STATE_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Ignore quota or private-mode storage errors so gameplay keeps running in-memory.
  }
}

function loadRecord(nowDate, storage) {
  const raw = readRawRecord(storage);
  if (!raw) {
    const fresh = createFreshRecord(nowDate);
    writeRawRecord(storage, fresh);
    return fresh;
  }
  const { record, dirty } = normalizeRecord(raw, nowDate);
  if (dirty) {
    writeRawRecord(storage, record);
  }
  return record;
}

function fail(status, code, error) {
  return { ok: false, status, code, data: null, error };
}

function succeed(data) {
  return { ok: true, status: 200, code: null, data, error: null };
}

function checkEventOpenable(event, nowDate) {
  if (!event || typeof event !== 'object') {
    return fail(404, 'EVENT_NOT_FOUND', 'Pack event was not found.');
  }
  if (event.status === 'paused') {
    return fail(409, 'DRAFT_PAUSED', event.pauseReason || 'This draft is currently paused.');
  }
  if (event.status !== 'active') {
    return fail(409, 'EVENT_NOT_ACTIVE', 'This pack event is not currently active.');
  }
  if (event.startAt && Date.parse(String(event.startAt)) > nowDate.getTime()) {
    return fail(409, 'EVENT_NOT_STARTED', 'This pack event has not started yet.');
  }
  if (event.expiresAt && Date.parse(String(event.expiresAt)) <= nowDate.getTime()) {
    return fail(409, 'EVENT_EXPIRED', 'This pack event has expired.');
  }
  return null;
}

function updateLuckCandidates(stats, snapshot, ovr, baseOddsPpm) {
  if (ovr > stats.bestOvr) {
    stats.bestOvr = ovr;
    stats.bestOvrSnapshot = snapshot;
  }
  if (baseOddsPpm !== null && baseOddsPpm !== undefined && Number.isInteger(baseOddsPpm)) {
    if (stats.rarestBaseOddsPpm === null || baseOddsPpm < stats.rarestBaseOddsPpm) {
      stats.rarestBaseOddsPpm = baseOddsPpm;
      stats.rarestPullSnapshot = snapshot;
    }
  }
}

function pickWeightedPlayer(rows, randFloat) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return null;
  }
  if (rows.length === 1) {
    return rows[0];
  }
  const totalWeight = rows.reduce((sum, r) => sum + Number(r.weightPpm), 0);
  if (!(totalWeight > 0)) {
    return null;
  }
  const roll = randFloat();
  if (typeof roll !== 'number' || !(roll >= 0 && roll < 1)) {
    throw new RangeError(`randFloat must return a number in [0, 1), received ${roll}`);
  }
  const target = roll * totalWeight;
  let cumulative = 0;
  for (let i = 0; i < rows.length; i += 1) {
    cumulative += Number(rows[i].weightPpm);
    if (target < cumulative) {
      return rows[i];
    }
  }
  return rows[rows.length - 1];
}

function buildPoolsAndBreakdown(revision, players) {
  const breakdown = computePoolOddsBreakdown({
    probAPpm: Number(revision.probAPpm),
    probBPpm: Number(revision.probBPpm),
    probCPpm: Number(revision.probCPpm),
    guaranteeA: Number(revision.guaranteeA),
    guaranteeB: Number(revision.guaranteeB),
    players: players.map((p) => ({
      playerId: p.playerId,
      pool: p.pool,
      ovr: Number(p.ovr),
      position: p.position || '',
      weightPpm: Number(p.weightPpm)
    }))
  });

  const oddsByKey = new Map();
  for (const p of breakdown.players) {
    oddsByKey.set(`${p.pool}:${p.playerId}`, p);
  }

  const pools = { A: [], B: [], C: [] };
  const rowByPlayerId = new Map();
  for (const row of players) {
    rowByPlayerId.set(String(row.playerId), row);
    const odds = oddsByKey.get(`${row.pool}:${row.playerId}`);
    pools[row.pool].push({
      playerId: String(row.playerId),
      ovr: Number(row.ovr),
      position: row.position || '',
      weightPpm: Number(row.weightPpm),
      baseOddsPpm: odds ? odds.baseOddsPpm : undefined,
      effectiveOddsPpm: odds ? odds.effectiveOddsPpm : undefined
    });
  }

  return {
    rowByPlayerId,
    revisionForEngine: {
      guaranteeA: Number(revision.guaranteeA),
      guaranteeB: Number(revision.guaranteeB),
      probAPpm: Number(revision.probAPpm),
      probBPpm: Number(revision.probBPpm),
      probCPpm: Number(revision.probCPpm),
      effectiveProbAPpm: Number(revision.effectiveProbAPpm ?? breakdown.effectivePoolRates.poolAPpm),
      effectiveProbBPpm: Number(revision.effectiveProbBPpm ?? breakdown.effectivePoolRates.poolBPpm),
      effectiveProbCPpm: Number(revision.effectiveProbCPpm ?? breakdown.effectivePoolRates.poolCPpm),
      tradableChancePpm: Number(revision.tradableChancePpm ?? 0),
      bonusCoins: Number(revision.bonusCoins ?? 0),
      pools
    }
  };
}

export function loadGuestState(now = new Date(), { storage } = {}) {
  const nowDate = normalizeNowDate(now);
  const resolvedStorage = storage === undefined ? getDefaultStorage() : storage;
  const record = loadRecord(nowDate, resolvedStorage);
  return toPublicState(record, nowDate);
}

export function saveGuestState(state, { storage, now } = {}) {
  const nowDate = normalizeNowDate(now ?? state?.serverNowUtc);
  const resolvedStorage = storage === undefined ? getDefaultStorage() : storage;
  const existingRaw = readRawRecord(resolvedStorage);

  const mergedRaw = {
    ...(state && typeof state === 'object' ? state : {}),
    deletedInventory: Array.isArray(state?.deletedInventory)
      ? state.deletedInventory
      : (Array.isArray(existingRaw?.deletedInventory) ? existingRaw.deletedInventory : []),
    seenPlayerIds: Array.isArray(state?.seenPlayerIds)
      ? state.seenPlayerIds
      : (Array.isArray(existingRaw?.seenPlayerIds) ? existingRaw.seenPlayerIds : [])
  };

  const { record } = normalizeRecord(mergedRaw, nowDate);
  writeRawRecord(resolvedStorage, record);
  return toPublicState(record, nowDate);
}

export function guestOpenDraftPacks({
  event,
  revision,
  players,
  count,
  now = new Date(),
  randFloat = defaultRandFloat,
  storage
} = {}) {
  if (count !== 1 && count !== 10) {
    return fail(400, 'INVALID_COUNT', 'count must be 1 or 10.');
  }
  const nowDate = normalizeNowDate(now);
  const openError = checkEventOpenable(event, nowDate);
  if (openError) {
    return openError;
  }

  const resolvedRevision = revision || event.revision || event.activeRevision;
  const resolvedPlayers = Array.isArray(players) ? players : (Array.isArray(event.players) ? event.players : []);
  if (
    !resolvedRevision
    || resolvedPlayers.length === 0
    || !['A', 'B', 'C'].every((pool) => resolvedPlayers.some((p) => p.pool === pool))
  ) {
    return fail(409, 'EVENT_NOT_READY', 'This pack event has no published player pools.');
  }

  const resolvedStorage = storage === undefined ? getDefaultStorage() : storage;
  const record = loadRecord(nowDate, resolvedStorage);

  if (record.inventory.length + count > MAX_INVENTORY_ITEMS) {
    return fail(
      409,
      'INVENTORY_FULL',
      `Inventory limit reached (${record.inventory.length}/${MAX_INVENTORY_ITEMS}). Delete cards before opening more packs.`
    );
  }
  if (record.wallet.vouchersRemaining < count) {
    return fail(409, 'INSUFFICIENT_VOUCHERS', 'Not enough vouchers remaining.');
  }

  const pityGroupId = event.pityGroupId || event.id;
  const rawPrevPity = record.pityByGroup[pityGroupId];
  const prevPity = rawPrevPity && typeof rawPrevPity === 'object' && !Array.isArray(rawPrevPity)
    ? rawPrevPity
    : null;
  const guaranteeA = Number(resolvedRevision.guaranteeA);
  const guaranteeB = Number(resolvedRevision.guaranteeB);
  const rawPrevA = prevPity ? Number(prevPity.pityALeft) : NaN;
  const rawPrevB = prevPity ? Number(prevPity.pityBLeft) : NaN;
  const startPityA = Number.isFinite(rawPrevA) && rawPrevA >= 1
    ? Math.min(Math.floor(rawPrevA), guaranteeA)
    : guaranteeA;
  const startPityB = Number.isFinite(rawPrevB) && rawPrevB >= 1
    ? Math.min(Math.floor(rawPrevB), guaranteeB)
    : guaranteeB;
  let pullsSinceLastA = prevPity ? toNonNegInt(prevPity.pullsSinceLastA, 0) : 0;
  let totalGroupPulls = prevPity ? toNonNegInt(prevPity.totalGroupPulls, 0) : 0;

  const { rowByPlayerId, revisionForEngine } = buildPoolsAndBreakdown(resolvedRevision, resolvedPlayers);
  const opening = resolvePackOpening({
    revision: revisionForEngine,
    pity: { a: startPityA, b: startPityB },
    count,
    randFloat
  });

  const batchId = generateId('batch');
  const acquiredVia = count === 10 ? 'draft_10x' : 'draft_1x';
  const sourceLabel = formatCardSourceLabel({
    acquiredVia,
    eventName: event.name,
    draftLetter: event.draftLetter
  });
  const nowIso = nowDate.toISOString();
  const seenSet = new Set(record.seenPlayerIds);
  const inventoryItems = [];
  const enrichedPulls = [];

  for (const pull of opening.pulls) {
    const playerIdStr = String(pull.playerId);
    const revRow = rowByPlayerId.get(playerIdStr);
    const cardSnapshot = revRow?.cardSnapshot || null;
    const isDuplicate = seenSet.has(playerIdStr);
    seenSet.add(playerIdStr);

    if (isDuplicate) record.stats.totalDuplicatesReceived += 1;
    if (pull.pool === 'A') record.stats.poolAHits += 1;
    else if (pull.pool === 'B') record.stats.poolBHits += 1;
    else if (pull.pool === 'C') record.stats.poolCHits += 1;

    pullsSinceLastA += 1;
    totalGroupPulls += 1;
    if (pull.pool === 'A') {
      record.stats.sumPullsToA += pullsSinceLastA;
      record.stats.aCyclesCompleted += 1;
      pullsSinceLastA = 0;
    }

    updateLuckCandidates(record.stats, cardSnapshot, Number(pull.ovr), pull.baseOddsPpm);

    const savedItem = {
      id: generateId('inv'),
      sourceEventId: event.id || null,
      sourceRevisionId: resolvedRevision.id || null,
      sourceLabel,
      playerId: playerIdStr,
      pool: pull.pool,
      ovr: Number(pull.ovr),
      position: pull.position || '',
      isTradable: Boolean(pull.isTradable),
      acquiredVia,
      cardSnapshot,
      deletedAt: null,
      createdAt: nowIso
    };
    inventoryItems.push(savedItem);
    enrichedPulls.push({
      ...pull,
      isDuplicate,
      sourceLabel,
      inventoryItemId: savedItem.id,
      cardSnapshot
    });
  }

  if (count === 10) {
    const candidateScore = scoreBest10xOpening(opening.pulls);
    const candidateOpening = {
      score: candidateScore,
      openedAt: nowIso,
      batchId,
      eventId: event.id,
      eventName: event.name,
      draftLetter: event.draftLetter,
      pulls: enrichedPulls.map((p) => ({
        slot: p.slot,
        playerId: p.playerId,
        pool: p.pool,
        ovr: p.ovr,
        position: p.position,
        isTradable: p.isTradable,
        baseOddsPpm: p.baseOddsPpm,
        cardSnapshot: p.cardSnapshot
      }))
    };
    const currentBest = record.stats.best10xOpening
      ? { ...record.stats.best10xOpening, score: record.stats.best10xOpening.score ?? record.stats.best10xScore }
      : (record.stats.best10xScore !== null ? { score: record.stats.best10xScore } : null);

    if (compare10xOpenings(candidateOpening, currentBest)) {
      record.stats.best10xScore = String(candidateScore);
      record.stats.best10xOpening = candidateOpening;
    }
  }

  const nextPity = {
    pityGroupId,
    pityALeft: opening.nextPity.a,
    pityBLeft: opening.nextPity.b,
    pullsSinceLastA,
    totalGroupPulls
  };
  record.pityByGroup[pityGroupId] = nextPity;
  record.inventory = [...inventoryItems.slice().reverse(), ...record.inventory];
  record.seenPlayerIds = Array.from(seenSet);
  record.wallet.vouchersRemaining -= count;
  record.stats.totalPulls += count;
  record.stats.totalVouchersSpent += count;
  record.stats = normalizeStats(record.stats);

  writeRawRecord(resolvedStorage, record);

  return succeed({
    batchId,
    event,
    revisionId: resolvedRevision.id || null,
    count,
    walkoutIndex: opening.walkoutIndex,
    pulls: enrichedPulls,
    inventoryItems,
    nextPity,
    wallet: { ...record.wallet, nextGrantAtUtc: getNextUtcResetIso(nowDate) },
    stats: normalizeStats(record.stats),
    activeInventoryCount: record.inventory.length,
    maxInventoryItems: MAX_INVENTORY_ITEMS,
    serverNowUtc: nowIso,
    nextGrantAtUtc: getNextUtcResetIso(nowDate)
  });
}

export function guestOpenExtraTimePick({
  poolType,
  pool,
  now = new Date(),
  randFloat = defaultRandFloat,
  storage
} = {}) {
  const safePoolType = String(poolType || pool?.poolType || '').trim().toLowerCase();
  if (safePoolType !== 'top50' && safePoolType !== 'top100') {
    return fail(400, 'INVALID_POOL_TYPE', 'poolType must be top50 or top100.');
  }

  const nowDate = normalizeNowDate(now);
  const resolvedStorage = storage === undefined ? getDefaultStorage() : storage;
  const record = loadRecord(nowDate, resolvedStorage);

  if (record.pendingPicks.some((p) => p.poolType === safePoolType && p.claimedAt == null)) {
    return fail(409, 'PENDING_PICK_EXISTS', 'Claim your existing pending Extra Time pick before opening another.');
  }
  if (!pool || !Array.isArray(pool.players) || pool.players.length === 0) {
    return fail(404, 'EXTRA_TIME_POOL_NOT_FOUND', `No active Extra Time ${safePoolType} pool found.`);
  }

  const config = EXTRA_TIME_CONFIG[safePoolType];
  const dailyLimit = Number.isFinite(pool.dailyLimit) ? Number(pool.dailyLimit) : config.dailyLimit;
  const cost = Number.isFinite(pool.costVouchers) ? Number(pool.costVouchers) : config.costVouchers;
  const usedToday = safePoolType === 'top50' ? record.wallet.top50UsedToday : record.wallet.top100UsedToday;

  if (usedToday >= dailyLimit) {
    return fail(409, 'DAILY_LIMIT_REACHED', `Daily limit reached for Extra Time ${safePoolType}.`);
  }
  if (record.wallet.vouchersRemaining < cost) {
    return fail(409, 'INSUFFICIENT_VOUCHERS', 'Not enough vouchers remaining.');
  }

  const totalWeight = pool.players.reduce((sum, r) => sum + Number(r.weightPpm), 0);
  const candidates = pool.players.map((r) => ({
    playerId: String(r.playerId),
    ovr: Number(r.ovr),
    position: r.position || '',
    weightPpm: Number(r.weightPpm),
    baseOddsPpm: totalWeight > 0 ? Math.round((Number(r.weightPpm) / totalWeight) * PPM_SCALE) : 0,
    cardSnapshot: r.cardSnapshot || null
  }));

  let choices;
  try {
    choices = sampleExtraTimeChoices({
      candidates,
      pickCount: config.pickCount,
      randFloat
    });
  } catch (err) {
    if (err?.code === 'INSUFFICIENT_CANDIDATES') {
      return fail(409, 'INSUFFICIENT_CANDIDATES', err.message);
    }
    throw err;
  }

  const nowIso = nowDate.toISOString();
  const pendingPick = {
    id: generateId('pick'),
    poolType: safePoolType,
    poolRevisionId: pool.id || null,
    choices,
    claimedPlayerId: null,
    claimedAt: null,
    createdAt: nowIso
  };

  record.pendingPicks.push(pendingPick);
  record.wallet.vouchersRemaining -= cost;
  record.stats.totalVouchersSpent += cost;
  if (safePoolType === 'top50') {
    record.wallet.top50UsedToday += 1;
    record.stats.top50Openings += 1;
  } else {
    record.wallet.top100UsedToday += 1;
    record.stats.top100Openings += 1;
  }
  record.stats = normalizeStats(record.stats);

  writeRawRecord(resolvedStorage, record);

  return succeed({
    pendingPick,
    wallet: { ...record.wallet, nextGrantAtUtc: getNextUtcResetIso(nowDate) },
    stats: normalizeStats(record.stats),
    serverNowUtc: nowIso,
    nextGrantAtUtc: getNextUtcResetIso(nowDate)
  });
}

export function guestClaimExtraTimePick({
  pendingPickId,
  playerId,
  now = new Date(),
  storage
} = {}) {
  const safePickId = typeof pendingPickId === 'string' ? pendingPickId.trim() : '';
  const safePlayerId = playerId === undefined || playerId === null ? '' : String(playerId).trim();
  if (!safePickId) {
    return fail(400, 'INVALID_PENDING_PICK_ID', 'pendingPickId is required.');
  }
  if (!safePlayerId) {
    return fail(400, 'INVALID_PLAYER_ID', 'playerId is required.');
  }

  const nowDate = normalizeNowDate(now);
  const resolvedStorage = storage === undefined ? getDefaultStorage() : storage;
  const record = loadRecord(nowDate, resolvedStorage);

  if (record.inventory.length + 1 > MAX_INVENTORY_ITEMS) {
    return fail(
      409,
      'INVENTORY_FULL',
      `Inventory limit reached (${record.inventory.length}/${MAX_INVENTORY_ITEMS}). Delete cards before claiming.`
    );
  }

  const pickIndex = record.pendingPicks.findIndex((p) => p.id === safePickId);
  if (pickIndex === -1) {
    return fail(404, 'PENDING_PICK_NOT_FOUND', 'Pending Extra Time pick was not found.');
  }
  const pick = record.pendingPicks[pickIndex];
  if (pick.claimedAt != null) {
    return fail(409, 'PICK_ALREADY_CLAIMED', 'This Extra Time pick has already been claimed.');
  }

  const chosen = (Array.isArray(pick.choices) ? pick.choices : []).find(
    (c) => String(c.playerId) === safePlayerId
  );
  if (!chosen) {
    return fail(400, 'INVALID_PICK_CHOICE', 'Selected player is not in this pick.');
  }

  const nowIso = nowDate.toISOString();
  const seenSet = new Set(record.seenPlayerIds);
  const isDuplicate = seenSet.has(safePlayerId);
  seenSet.add(safePlayerId);

  const acquiredVia = pick.poolType === 'top50' ? 'extra_time_top50' : 'extra_time_top100';
  const sourceLabel = formatCardSourceLabel({ acquiredVia });
  const cardSnapshot = chosen.cardSnapshot || null;
  const baseOddsPpm = Number.isInteger(chosen.baseOddsPpm) ? chosen.baseOddsPpm : null;

  const claimedPick = {
    ...pick,
    claimedPlayerId: safePlayerId,
    claimedAt: nowIso
  };
  const inventoryItem = {
    id: generateId('inv'),
    sourceEventId: null,
    sourceRevisionId: null,
    sourceLabel,
    playerId: safePlayerId,
    pool: 'ET',
    ovr: Number(chosen.ovr),
    position: chosen.position || '',
    isTradable: false,
    acquiredVia,
    cardSnapshot,
    deletedAt: null,
    createdAt: nowIso
  };

  record.pendingPicks.splice(pickIndex, 1);
  record.inventory.unshift(inventoryItem);
  record.seenPlayerIds = Array.from(seenSet);
  record.stats.totalPulls += 1;
  if (isDuplicate) record.stats.totalDuplicatesReceived += 1;
  updateLuckCandidates(record.stats, cardSnapshot, Number(chosen.ovr), baseOddsPpm);
  record.stats = normalizeStats(record.stats);

  writeRawRecord(resolvedStorage, record);

  return succeed({
    claimedPick,
    inventoryItem,
    isDuplicate,
    wallet: { ...record.wallet, nextGrantAtUtc: getNextUtcResetIso(nowDate) },
    stats: normalizeStats(record.stats),
    activeInventoryCount: record.inventory.length,
    maxInventoryItems: MAX_INVENTORY_ITEMS,
    serverNowUtc: nowIso,
    nextGrantAtUtc: getNextUtcResetIso(nowDate)
  });
}

function normalizeUniqueIds(itemIds) {
  if (!Array.isArray(itemIds) || itemIds.length === 0) {
    return { error: fail(400, 'INVALID_ITEM_IDS', 'itemIds must be a non-empty array.') };
  }
  const seen = new Set();
  const out = [];
  for (const raw of itemIds) {
    if (typeof raw !== 'string' || !raw.trim()) {
      return { error: fail(400, 'INVALID_ITEM_IDS', 'Each itemId must be a non-empty string.') };
    }
    const id = raw.trim();
    if (seen.has(id)) {
      return { error: fail(400, 'DUPLICATE_ITEMS', 'Duplicate itemIds are not allowed.') };
    }
    seen.add(id);
    out.push(id);
  }
  return { ids: out };
}

export function guestExecuteExchange({
  targetEvent,
  targetRevision,
  targetPlayers,
  recipe,
  itemIds,
  now = new Date(),
  randFloat = defaultRandFloat,
  storage
} = {}) {
  const safeRecipe = String(recipe || '').trim();
  if (!Object.hasOwn(EXCHANGE_RECIPES, safeRecipe)) {
    return fail(400, 'INVALID_RECIPE', 'Unknown exchange recipe.');
  }
  const idResult = normalizeUniqueIds(itemIds);
  if (idResult.error) {
    return idResult.error;
  }
  const uniqueIds = idResult.ids;
  const nowDate = normalizeNowDate(now);
  const openError = checkEventOpenable(targetEvent, nowDate);
  if (openError) {
    return openError;
  }

  const resolvedRevision = targetRevision || targetEvent.revision || targetEvent.activeRevision;
  const resolvedPlayers = Array.isArray(targetPlayers)
    ? targetPlayers
    : (Array.isArray(targetEvent.players) ? targetEvent.players : []);
  if (!resolvedRevision || resolvedPlayers.length === 0) {
    return fail(409, 'EVENT_NOT_READY', 'Target event has no published player pools.');
  }

  const resolvedStorage = storage === undefined ? getDefaultStorage() : storage;
  const record = loadRecord(nowDate, resolvedStorage);
  const idSet = new Set(uniqueIds);
  const selectedItems = record.inventory.filter((item) => idSet.has(String(item.id)));
  if (selectedItems.length !== uniqueIds.length) {
    return fail(404, 'ITEM_NOT_FOUND', 'One or more selected inventory items were not found.');
  }

  const maxOvrPool = resolvedPlayers.filter((r) => Boolean(r.isMaxOvr));
  const validation = validateExchangeSelection({
    recipe: safeRecipe,
    selectedItems,
    targetRevision: {
      status: targetEvent.status,
      startAt: targetEvent.startAt,
      expiresAt: targetEvent.expiresAt,
      maxOvrCount: maxOvrPool.length
    },
    now: nowDate
  });
  if (!validation.ok) {
    const status = (
      validation.code === 'DRAFT_PAUSED'
      || validation.code === 'TARGET_INACTIVE'
      || validation.code === 'TARGET_NOT_STARTED'
      || validation.code === 'TARGET_EXPIRED'
      || validation.code === 'NO_MAX_OVR_POOL'
    ) ? 409 : 400;
    return fail(status, validation.code, validation.error);
  }

  let rewardPoolRows;
  let rewardPool;
  let acquiredVia;
  if (safeRecipe === 'pool_b') {
    rewardPoolRows = resolvedPlayers.filter((r) => r.pool === 'B');
    rewardPool = 'B';
    acquiredVia = 'exchange_pool_b';
  } else if (safeRecipe === 'pool_a') {
    rewardPoolRows = resolvedPlayers.filter((r) => r.pool === 'A');
    rewardPool = 'A';
    acquiredVia = 'exchange_pool_a';
  } else {
    rewardPoolRows = maxOvrPool;
    rewardPool = 'MAX';
    acquiredVia = 'exchange_max_ovr';
  }

  const rewardRow = pickWeightedPlayer(rewardPoolRows, randFloat);
  if (!rewardRow) {
    return fail(409, 'EMPTY_POOL', 'Selected reward pool has no players.');
  }

  const nowIso = nowDate.toISOString();
  const consumed = selectedItems.map((item) => ({ ...item, deletedAt: nowIso }));
  record.deletedInventory = [...consumed, ...record.deletedInventory];
  record.inventory = record.inventory.filter((item) => !idSet.has(String(item.id)));

  const rewardPlayerId = String(rewardRow.playerId);
  const seenSet = new Set(record.seenPlayerIds);
  const isDuplicate = seenSet.has(rewardPlayerId);
  seenSet.add(rewardPlayerId);

  const sourceLabel = formatCardSourceLabel({ acquiredVia });
  const cardSnapshot = rewardRow.cardSnapshot || null;
  const rewardItem = {
    id: generateId('inv'),
    sourceEventId: targetEvent.id || null,
    sourceRevisionId: resolvedRevision.id || null,
    sourceLabel,
    playerId: rewardPlayerId,
    pool: rewardPool,
    ovr: Number(rewardRow.ovr),
    position: rewardRow.position || '',
    isTradable: false,
    acquiredVia,
    cardSnapshot,
    deletedAt: null,
    createdAt: nowIso
  };

  record.inventory.unshift(rewardItem);
  record.seenPlayerIds = Array.from(seenSet);
  record.stats.totalPulls += 1;
  if (rewardPool === 'A') record.stats.poolAHits += 1;
  else if (rewardPool === 'B') record.stats.poolBHits += 1;
  if (isDuplicate) record.stats.totalDuplicatesReceived += 1;
  updateLuckCandidates(record.stats, cardSnapshot, Number(rewardRow.ovr), null);
  record.stats = normalizeStats(record.stats);

  writeRawRecord(resolvedStorage, record);

  return succeed({
    recipe: safeRecipe,
    consumedItemIds: uniqueIds,
    rewardItem,
    isDuplicate,
    wallet: { ...record.wallet, nextGrantAtUtc: getNextUtcResetIso(nowDate) },
    stats: normalizeStats(record.stats),
    activeInventoryCount: record.inventory.length,
    maxInventoryItems: MAX_INVENTORY_ITEMS,
    serverNowUtc: nowIso,
    nextGrantAtUtc: getNextUtcResetIso(nowDate)
  });
}

export function guestDeleteInventory({ itemIds, now = new Date(), storage } = {}) {
  const idResult = normalizeUniqueIds(itemIds);
  if (idResult.error) {
    return idResult.error;
  }
  const uniqueIds = idResult.ids;
  const nowDate = normalizeNowDate(now);
  const resolvedStorage = storage === undefined ? getDefaultStorage() : storage;
  const record = loadRecord(nowDate, resolvedStorage);

  const idSet = new Set(uniqueIds);
  const found = record.inventory.filter((item) => idSet.has(String(item.id)));
  if (found.length !== uniqueIds.length) {
    return fail(404, 'ITEM_NOT_FOUND', 'One or more inventory items were not found or already deleted.');
  }

  const nowIso = nowDate.toISOString();
  const softDeleted = found.map((item) => ({ ...item, deletedAt: nowIso }));
  record.deletedInventory = [...softDeleted, ...record.deletedInventory];
  record.inventory = record.inventory.filter((item) => !idSet.has(String(item.id)));

  writeRawRecord(resolvedStorage, record);

  return succeed({
    deletedIds: uniqueIds,
    deletedCount: uniqueIds.length,
    activeInventoryCount: record.inventory.length,
    maxInventoryItems: MAX_INVENTORY_ITEMS
  });
}

const UNDO_TTL_MS = 10_000;

export function guestRestoreInventory({ itemId, now = new Date(), storage } = {}) {
  const safeId = typeof itemId === 'string' ? itemId.trim() : '';
  if (!safeId) {
    return fail(400, 'INVALID_ITEM_ID', 'itemId is required.');
  }
  const nowDate = normalizeNowDate(now);
  const resolvedStorage = storage === undefined ? getDefaultStorage() : storage;
  const record = loadRecord(nowDate, resolvedStorage);

  if (record.inventory.some((item) => String(item.id) === safeId)) {
    return fail(409, 'ITEM_NOT_DELETED', 'Inventory item is already active.');
  }
  const idx = record.deletedInventory.findIndex((item) => String(item.id) === safeId);
  if (idx === -1) {
    return fail(404, 'ITEM_NOT_FOUND', 'Inventory item was not found.');
  }
  const deletedAtMs = Date.parse(String(record.deletedInventory[idx].deletedAt || ''));
  if (!Number.isFinite(deletedAtMs) || nowDate.getTime() - deletedAtMs > UNDO_TTL_MS) {
    return fail(409, 'UNDO_EXPIRED', 'Undo window expired (10 seconds).');
  }
  if (record.inventory.length >= MAX_INVENTORY_ITEMS) {
    return fail(
      409,
      'INVENTORY_FULL',
      `Inventory limit reached (${record.inventory.length}/${MAX_INVENTORY_ITEMS}). Delete cards before restoring.`
    );
  }

  const [deletedItem] = record.deletedInventory.splice(idx, 1);
  const restored = { ...deletedItem, deletedAt: null };
  record.inventory.push(restored);
  record.inventory.sort((a, b) => {
    const tDiff = (Date.parse(String(b.createdAt)) || 0) - (Date.parse(String(a.createdAt)) || 0);
    if (tDiff !== 0) return tDiff;
    return String(a.id).localeCompare(String(b.id));
  });

  writeRawRecord(resolvedStorage, record);

  return succeed({
    item: restored,
    activeInventoryCount: record.inventory.length,
    maxInventoryItems: MAX_INVENTORY_ITEMS
  });
}

export async function syncGuestReceiptWithServer({
  fetchImpl,
  vouchersRemaining,
  storage,
  now = new Date()
} = {}) {
  const fetchFn = fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return { ok: false, synced: false, error: 'Fetch is unavailable.' };
  }

  const nowDate = normalizeNowDate(now);
  const resolvedStorage = storage === undefined ? getDefaultStorage() : storage;
  const record = loadRecord(nowDate, resolvedStorage);
  const reportedVouchers = typeof vouchersRemaining === 'number' && Number.isFinite(vouchersRemaining)
    ? Math.max(0, Math.floor(vouchersRemaining))
    : record.wallet.vouchersRemaining;

  try {
    const response = await fetchFn('/api/pack-opener/guest-session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ vouchersRemaining: reportedVouchers })
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.receipt) {
      return {
        ok: false,
        synced: false,
        status: response.status,
        error: payload?.error || 'Guest session sync failed.'
      };
    }

    const receipt = payload.receipt;
    // Re-read storage after await so pulls/claims/exchanges/deletes made in flight are preserved.
    const freshRecord = loadRecord(nowDate, resolvedStorage);
    if (typeof receipt.gid === 'string' && receipt.gid.trim()) {
      freshRecord.wallet.userId = receipt.gid.trim();
    }
    const serverDate = typeof receipt.lastGrantDateUtc === 'string' ? receipt.lastGrantDateUtc.trim() : '';
    const serverIsNewerGrant = Boolean(serverDate) && serverDate > freshRecord.wallet.lastGrantDateUtc;
    if (typeof receipt.vouchersRemaining === 'number' && Number.isFinite(receipt.vouchersRemaining)) {
      const serverVouchers = Math.min(MAX_VOUCHERS, Math.max(0, Math.floor(receipt.vouchersRemaining)));
      if (serverIsNewerGrant || serverVouchers < freshRecord.wallet.vouchersRemaining) {
        freshRecord.wallet.vouchersRemaining = serverVouchers;
      }
    }
    if (serverIsNewerGrant || (!freshRecord.wallet.lastGrantDateUtc && serverDate)) {
      freshRecord.wallet.lastGrantDateUtc = serverDate;
    }
    freshRecord.wallet.welcomeBonusClaimed = Boolean(receipt.welcomeBonusClaimed);
    writeRawRecord(resolvedStorage, freshRecord);

    return { ok: true, synced: true, data: payload };
  } catch (err) {
    // Offline or temporarily unavailable guest-session endpoint must never block guest play.
    return { ok: false, synced: false, error: err?.message || 'Guest session sync unavailable.' };
  }
}
