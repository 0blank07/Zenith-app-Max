import { PPM_SCALE, buildCardIdentityKey, getPositionGroupPriority } from './constants.mjs';

const UINT32_RANGE = 0x1_0000_0000;
const POOLS = Object.freeze(['A', 'B', 'C']);
const POOL_PRIORITY = Object.freeze({ A: 3, B: 2, C: 1 });
const SCORE_TIER_LIMIT = 100_000;
const SCORE_TOP3_MULTIPLIER = 100_000n;
const SCORE_POOL_A_MULTIPLIER = 10_000_000_000n;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

function compareAscii(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function sampleRand(randFloat) {
  const value = randFloat();
  if (typeof value !== 'number' || !(value >= 0 && value < 1)) {
    throw new RangeError(`randFloat must return a number in [0, 1), received ${value}`);
  }
  return value;
}

function validatePositiveSafeInt(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer`);
  }
}

function validateProbPpm(value, name) {
  if (!Number.isInteger(value) || value < 0 || value > PPM_SCALE) {
    throw new RangeError(`${name} must be an integer between 0 and ${PPM_SCALE}`);
  }
}

function normalizePlayerId(raw) {
  const value = raw && typeof raw === 'object' ? raw.playerId : raw;
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

function preparePool(entries, poolName, basePoolPpm, effPoolPpm) {
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new RangeError(`Pool ${poolName} must be a non-empty array`);
  }

  let totalWeight = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry || typeof entry !== 'object') {
      throw new TypeError(`Pool ${poolName}[${i}] must be an object`);
    }
    if (!Number.isFinite(entry.weightPpm) || entry.weightPpm <= 0) {
      throw new RangeError(`Pool ${poolName}[${i}].weightPpm must be a positive finite number`);
    }
    totalWeight += entry.weightPpm;
  }

  const normalized = entries.map((entry) => {
    const share = entry.weightPpm / totalWeight;
    return {
      playerId: entry.playerId,
      ovr: entry.ovr,
      position: entry.position,
      weightPpm: entry.weightPpm,
      baseOddsPpm: Number.isFinite(entry.baseOddsPpm)
        ? entry.baseOddsPpm
        : Math.round(basePoolPpm * share),
      effectiveOddsPpm: Number.isFinite(entry.effectiveOddsPpm)
        ? entry.effectiveOddsPpm
        : Math.round(effPoolPpm * share)
    };
  });

  return { entries: normalized, totalWeight };
}

function pickWeightedEntry(poolMeta, randFloat) {
  const { entries, totalWeight } = poolMeta;
  if (entries.length === 1) {
    return entries[0];
  }
  const target = sampleRand(randFloat) * totalWeight;
  let cumulative = 0;
  for (let i = 0; i < entries.length; i += 1) {
    cumulative += entries[i].weightPpm;
    if (target < cumulative) {
      return entries[i];
    }
  }
  return entries[entries.length - 1];
}

function compareWalkoutCandidates(candidate, best) {
  const candOvr = Number(candidate.ovr);
  const bestOvr = Number(best.ovr);
  if (candOvr !== bestOvr) {
    return candOvr - bestOvr;
  }

  const candPos = getPositionGroupPriority(candidate.position);
  const bestPos = getPositionGroupPriority(best.position);
  if (candPos !== bestPos) {
    return candPos - bestPos;
  }

  const candOdds = Number.isFinite(candidate.baseOddsPpm) ? candidate.baseOddsPpm : Infinity;
  const bestOdds = Number.isFinite(best.baseOddsPpm) ? best.baseOddsPpm : Infinity;
  if (candOdds !== bestOdds) {
    return bestOdds - candOdds;
  }

  const candPool = Object.hasOwn(POOL_PRIORITY, candidate.pool) ? POOL_PRIORITY[candidate.pool] : 0;
  const bestPool = Object.hasOwn(POOL_PRIORITY, best.pool) ? POOL_PRIORITY[best.pool] : 0;
  if (candPool !== bestPool) {
    return candPool - bestPool;
  }

  return compareAscii(String(best.playerId ?? ''), String(candidate.playerId ?? ''));
}

function extractScoreBigInt(entry) {
  if (typeof entry === 'bigint') return entry;
  if (typeof entry === 'number') {
    if (!Number.isSafeInteger(entry)) {
      throw new RangeError('score must be a safe integer');
    }
    return BigInt(entry);
  }
  if (typeof entry === 'string' && /^-?\d+$/.test(entry.trim())) {
    return BigInt(entry.trim());
  }
  if (entry && typeof entry === 'object') {
    if (entry.score !== undefined && entry.score !== null) {
      return extractScoreBigInt(entry.score);
    }
    if (Array.isArray(entry.pulls)) {
      return BigInt(scoreBest10xOpening(entry.pulls));
    }
  }
  throw new TypeError('opening entry must provide a score or pulls array');
}

function extractTimestampMs(entry) {
  if (!entry || typeof entry !== 'object' || entry.openedAt === undefined || entry.openedAt === null) {
    return null;
  }
  if (entry.openedAt instanceof Date) {
    const ms = entry.openedAt.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof entry.openedAt === 'number') {
    return Number.isFinite(entry.openedAt) ? entry.openedAt : null;
  }
  const parsed = Date.parse(String(entry.openedAt));
  return Number.isFinite(parsed) ? parsed : null;
}

function createDefaultRandFloat() {
  const webCrypto = globalThis?.crypto;
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    const buffer = new Uint32Array(1);
    return () => {
      webCrypto.getRandomValues(buffer);
      return buffer[0] / UINT32_RANGE;
    };
  }
  throw new Error('Cryptographic RNG (globalThis.crypto.getRandomValues) is unavailable; pass randFloat explicitly.');
}

export function selectWalkoutCard(pulls) {
  if (!Array.isArray(pulls) || pulls.length === 0) {
    throw new RangeError('pulls must be a non-empty array');
  }

  let bestIndex = 0;
  let bestCard = pulls[0];
  for (let i = 1; i < pulls.length; i += 1) {
    const candidate = pulls[i];
    if (compareWalkoutCandidates(candidate, bestCard) > 0) {
      bestIndex = i;
      bestCard = candidate;
    }
  }

  return { index: bestIndex, card: bestCard };
}

export function resolvePackOpening({ revision, pity, count, randFloat = createDefaultRandFloat() }) {
  if (!revision || typeof revision !== 'object') {
    throw new TypeError('revision must be an object');
  }
  if (count !== 1 && count !== 10) {
    throw new RangeError('count must be 1 or 10');
  }
  if (typeof randFloat !== 'function') {
    throw new TypeError('randFloat must be a function');
  }

  const { guaranteeA, guaranteeB, probAPpm, probBPpm } = revision;
  validatePositiveSafeInt(guaranteeA, 'revision.guaranteeA');
  validatePositiveSafeInt(guaranteeB, 'revision.guaranteeB');
  validateProbPpm(probAPpm, 'revision.probAPpm');
  validateProbPpm(probBPpm, 'revision.probBPpm');

  const probCPpm = revision.probCPpm ?? (PPM_SCALE - probAPpm - probBPpm);
  validateProbPpm(probCPpm, 'revision.probCPpm');
  if (probAPpm + probBPpm + probCPpm !== PPM_SCALE) {
    throw new RangeError(`revision pool probabilities must sum to ${PPM_SCALE}`);
  }

  const tradableChancePpm = revision.tradableChancePpm ?? 0;
  validateProbPpm(tradableChancePpm, 'revision.tradableChancePpm');

  const bonusCoins = revision.bonusCoins ?? 0;
  if (!Number.isFinite(bonusCoins) || bonusCoins < 0) {
    throw new RangeError('revision.bonusCoins must be a non-negative finite number');
  }

  const effProbAPpm = Number.isFinite(revision.effectiveProbAPpm) ? revision.effectiveProbAPpm : probAPpm;
  const effProbBPpm = Number.isFinite(revision.effectiveProbBPpm) ? revision.effectiveProbBPpm : probBPpm;
  const effProbCPpm = Number.isFinite(revision.effectiveProbCPpm) ? revision.effectiveProbCPpm : probCPpm;

  if (!revision.pools || typeof revision.pools !== 'object') {
    throw new TypeError('revision.pools must be an object containing A, B, and C arrays');
  }

  const poolMetaByKey = {
    A: preparePool(revision.pools.A, 'A', probAPpm, effProbAPpm),
    B: preparePool(revision.pools.B, 'B', probBPpm, effProbBPpm),
    C: preparePool(revision.pools.C, 'C', probCPpm, effProbCPpm)
  };

  if (!pity || typeof pity !== 'object' || !Number.isFinite(pity.a) || !Number.isFinite(pity.b)) {
    throw new TypeError('pity must contain finite numeric a and b counters');
  }

  let aLeft = Math.min(Math.max(1, Math.trunc(pity.a)), guaranteeA);
  let bLeft = Math.min(Math.max(1, Math.trunc(pity.b)), guaranteeB);
  const probABThresholdPpm = probAPpm + probBPpm;
  const pulls = new Array(count);

  for (let i = 0; i < count; i += 1) {
    let pool;
    let triggerReason;

    if (aLeft <= 1) {
      // Hard Pool A guarantee; defer overdue Pool B at 1 (defer_B).
      pool = 'A';
      triggerReason = 'pity_a';
      aLeft = guaranteeA;
      bLeft = Math.max(1, bLeft - 1);
    } else if (bLeft <= 1) {
      // floor_B_raw_pA: Pool B floor slot never blocks a natural Pool A roll.
      const rollPpm = Math.floor(sampleRand(randFloat) * PPM_SCALE);
      if (rollPpm < probAPpm) {
        pool = 'A';
        triggerReason = 'rng_on_b_floor';
        aLeft = guaranteeA;
        bLeft = Math.max(1, bLeft - 1);
      } else {
        pool = 'B';
        triggerReason = 'pity_b';
        bLeft = guaranteeB;
        aLeft -= 1;
      }
    } else {
      const rollPpm = Math.floor(sampleRand(randFloat) * PPM_SCALE);
      if (rollPpm < probAPpm) {
        pool = 'A';
        triggerReason = 'rng';
        aLeft = guaranteeA;
        bLeft = Math.max(1, bLeft - 1);
      } else if (rollPpm < probABThresholdPpm) {
        pool = 'B';
        triggerReason = 'rng';
        bLeft = guaranteeB;
        aLeft -= 1;
      } else {
        pool = 'C';
        triggerReason = 'rng';
        aLeft -= 1;
        bLeft -= 1;
      }
    }

    const card = pickWeightedEntry(poolMetaByKey[pool], randFloat);
    let isTradable;
    if (tradableChancePpm === 0) {
      isTradable = false;
    } else if (tradableChancePpm === PPM_SCALE) {
      isTradable = true;
    } else {
      isTradable = Math.floor(sampleRand(randFloat) * PPM_SCALE) < tradableChancePpm;
    }

    pulls[i] = {
      slot: i + 1,
      pool,
      triggerReason,
      playerId: card.playerId,
      ovr: card.ovr,
      position: card.position,
      isTradable,
      bonusCoins,
      baseOddsPpm: card.baseOddsPpm,
      effectiveOddsPpm: card.effectiveOddsPpm
    };
  }

  const { index: walkoutIndex } = selectWalkoutCard(pulls);

  return {
    pulls,
    nextPity: { a: aLeft, b: bLeft },
    walkoutIndex
  };
}

export function sampleExtraTimeChoices({ candidates, pickCount = 4, randFloat = createDefaultRandFloat() }) {
  if (!Array.isArray(candidates)) {
    throw new TypeError('candidates must be an array');
  }
  validatePositiveSafeInt(pickCount, 'pickCount');
  if (typeof randFloat !== 'function') {
    throw new TypeError('randFloat must be a function');
  }

  const seenIds = new Set();
  const seenCards = new Set();
  const remaining = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    if (!candidate || typeof candidate !== 'object') {
      throw new TypeError(`candidates[${i}] must be an object`);
    }
    const idKey = normalizePlayerId(candidate.playerId);
    if (!idKey) {
      throw new TypeError(`candidates[${i}].playerId is required`);
    }
    if (!Number.isFinite(candidate.weightPpm) || candidate.weightPpm <= 0) {
      throw new RangeError(`candidates[${i}].weightPpm must be a positive finite number`);
    }
    const cardKey = buildCardIdentityKey(candidate);
    if (seenIds.has(idKey) || (cardKey && seenCards.has(cardKey))) continue;
    seenIds.add(idKey);
    if (cardKey) seenCards.add(cardKey);
    remaining.push(candidate);
  }

  if (remaining.length < pickCount) {
    const error = new Error(`Need at least ${pickCount} unique candidates, received ${remaining.length}`);
    error.code = 'INSUFFICIENT_CANDIDATES';
    throw error;
  }

  let totalWeight = remaining.reduce((sum, entry) => sum + entry.weightPpm, 0);
  const selected = new Array(pickCount);

  for (let k = 0; k < pickCount; k += 1) {
    if (!(totalWeight > 0)) {
      totalWeight = remaining.reduce((sum, entry) => sum + entry.weightPpm, 0);
    }
    const target = sampleRand(randFloat) * totalWeight;
    let cumulative = 0;
    let pickIndex = remaining.length - 1;
    for (let j = 0; j < remaining.length; j += 1) {
      cumulative += remaining[j].weightPpm;
      if (target < cumulative) {
        pickIndex = j;
        break;
      }
    }
    const [picked] = remaining.splice(pickIndex, 1);
    totalWeight -= picked.weightPpm;
    selected[k] = picked;
  }

  return selected;
}

export function scoreBest10xOpening(pulls) {
  if (!Array.isArray(pulls) || pulls.length === 0) {
    throw new RangeError('pulls must be a non-empty array');
  }

  let poolACount = 0;
  let totalOvr = 0;
  const ovrs = new Array(pulls.length);

  for (let i = 0; i < pulls.length; i += 1) {
    const pull = pulls[i];
    if (!pull || typeof pull !== 'object') {
      throw new TypeError(`pulls[${i}] must be an object`);
    }
    const ovr = pull.ovr;
    if (!Number.isSafeInteger(ovr) || ovr < 0) {
      throw new RangeError(`pulls[${i}].ovr must be a non-negative integer`);
    }
    if (pull.pool === 'A') {
      poolACount += 1;
    }
    totalOvr += ovr;
    ovrs[i] = ovr;
  }

  ovrs.sort((left, right) => right - left);
  let sumTop3Ovr = 0;
  const topLimit = Math.min(3, ovrs.length);
  for (let i = 0; i < topLimit; i += 1) {
    sumTop3Ovr += ovrs[i];
  }

  if (sumTop3Ovr >= SCORE_TIER_LIMIT || totalOvr >= SCORE_TIER_LIMIT) {
    throw new RangeError(`OVR sums must stay below ${SCORE_TIER_LIMIT}`);
  }

  const encoded = (
    BigInt(poolACount) * SCORE_POOL_A_MULTIPLIER
    + BigInt(sumTop3Ovr) * SCORE_TOP3_MULTIPLIER
    + BigInt(totalOvr)
  );
  if (encoded > MAX_SAFE_BIGINT) {
    throw new RangeError('Encoded best-10x score exceeds safe integer range');
  }
  return Number(encoded);
}

export function compare10xOpenings(candidate, current) {
  if (candidate === null || candidate === undefined) {
    return false;
  }
  if (current === null || current === undefined) {
    return true;
  }

  const candidateScore = extractScoreBigInt(candidate);
  const currentScore = extractScoreBigInt(current);
  if (candidateScore !== currentScore) {
    return candidateScore > currentScore;
  }

  const candidateTime = extractTimestampMs(candidate);
  const currentTime = extractTimestampMs(current);
  if (candidateTime !== null && currentTime !== null) {
    return candidateTime < currentTime;
  }

  return false;
}

export function detectCmsDuplicateCards({ poolAssignments = {}, earlierSeriesPlayerIds = [] } = {}) {
  if (!poolAssignments || typeof poolAssignments !== 'object') {
    throw new TypeError('poolAssignments must be an object');
  }

  const earlierSet = new Set();
  if (earlierSeriesPlayerIds !== null && earlierSeriesPlayerIds !== undefined) {
    for (const raw of earlierSeriesPlayerIds) {
      const id = normalizePlayerId(raw);
      if (id) earlierSet.add(id);
    }
  }

  const poolKeys = Array.from(new Set([...POOLS.filter((p) => Object.hasOwn(poolAssignments, p)), ...Object.keys(poolAssignments)]));
  const inPoolDuplicates = [];
  const poolsByPlayerId = new Map();

  for (const pool of poolKeys) {
    const entries = poolAssignments[pool];
    if (!Array.isArray(entries)) continue;
    const counts = new Map();

    for (let i = 0; i < entries.length; i += 1) {
      const playerId = normalizePlayerId(entries[i]);
      if (!playerId) continue;
      counts.set(playerId, (counts.get(playerId) || 0) + 1);
      let poolsSet = poolsByPlayerId.get(playerId);
      if (!poolsSet) {
        poolsSet = new Set();
        poolsByPlayerId.set(playerId, poolsSet);
      }
      poolsSet.add(pool);
    }

    for (const [playerId, count] of counts.entries()) {
      if (count > 1) {
        inPoolDuplicates.push({ pool, playerId, count });
      }
    }
  }

  inPoolDuplicates.sort((left, right) => {
    const poolCmp = compareAscii(left.pool, right.pool);
    if (poolCmp !== 0) return poolCmp;
    return compareAscii(left.playerId, right.playerId);
  });

  const crossPoolDuplicates = [];
  const earlierDraftDuplicates = [];

  for (const [playerId, poolsSet] of poolsByPlayerId.entries()) {
    const pools = Array.from(poolsSet).sort(compareAscii);
    if (pools.length > 1) {
      crossPoolDuplicates.push({ playerId, pools });
    }
    if (earlierSet.has(playerId)) {
      earlierDraftDuplicates.push({ playerId, pools });
    }
  }

  crossPoolDuplicates.sort((left, right) => compareAscii(left.playerId, right.playerId));
  earlierDraftDuplicates.sort((left, right) => compareAscii(left.playerId, right.playerId));

  return {
    inPoolDuplicates,
    crossPoolDuplicates,
    earlierDraftDuplicates,
    hasBlockingError: inPoolDuplicates.length > 0 || crossPoolDuplicates.length > 0
  };
}
