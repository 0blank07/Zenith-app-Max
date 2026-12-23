import { PPM_SCALE } from './constants.mjs';

const POOLS = Object.freeze(['A', 'B', 'C']);
const MAX_MARKOV_ITERATIONS = 5000;
const MARKOV_TOLERANCE = 1e-12;

function roundLargestRemainder(rawShares, totalTarget, compareTie) {
  const count = rawShares.length;
  const totalRaw = rawShares.reduce((acc, value) => acc + value, 0);
  if (!(totalRaw > 0) || !Number.isFinite(totalRaw)) {
    throw new RangeError('rawShares must have a positive finite sum');
  }

  const rounded = new Array(count);
  const remainders = new Array(count);
  let floorSum = 0;

  for (let i = 0; i < count; i += 1) {
    const exact = (rawShares[i] / totalRaw) * totalTarget;
    const floored = Math.floor(exact);
    rounded[i] = floored;
    floorSum += floored;
    remainders[i] = { index: i, remainder: exact - floored };
  }

  const leftover = totalTarget - floorSum;
  remainders.sort((left, right) => {
    if (right.remainder !== left.remainder) {
      return right.remainder - left.remainder;
    }
    if (compareTie) {
      return compareTie(left.index, right.index);
    }
    return left.index - right.index;
  });

  for (let i = 0; i < leftover; i += 1) {
    rounded[remainders[i].index] += 1;
  }

  return rounded;
}

function enforcePositiveWeightsPpm(weightsPpm) {
  // Preserve the schema invariant weight_ppm > 0 on extreme OVR spreads and manual ratios.
  if (weightsPpm.length <= PPM_SCALE) {
    for (let i = 0; i < weightsPpm.length; i += 1) {
      if (weightsPpm[i] > 0) continue;
      let donorIdx = -1;
      for (let j = 0; j < weightsPpm.length; j += 1) {
        if (weightsPpm[j] > 1 && (donorIdx === -1 || weightsPpm[j] > weightsPpm[donorIdx])) {
          donorIdx = j;
        }
      }
      if (donorIdx === -1) break;
      weightsPpm[donorIdx] -= 1;
      weightsPpm[i] = 1;
    }
  }
  return weightsPpm;
}

function validateGuarantee(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer`);
  }
}

function validateProbPpm(value, name) {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0 || value > PPM_SCALE) {
    throw new RangeError(`${name} must be an integer between 0 and ${PPM_SCALE}`);
  }
}

export function computeOvrWeightsPpm(cards, decay) {
  if (!Array.isArray(cards) || cards.length === 0) {
    throw new TypeError('cards must be a non-empty array');
  }
  if (!Number.isFinite(decay) || decay <= 0 || decay > 1) {
    throw new RangeError('decay must be a finite number in (0, 1]');
  }

  let minOvr = Infinity;
  const normalized = cards.map((card, index) => {
    if (!card || typeof card !== 'object') {
      throw new TypeError(`cards[${index}] must be an object`);
    }
    const playerId = card.playerId;
    if (playerId === undefined || playerId === null || String(playerId).trim() === '') {
      throw new TypeError(`cards[${index}].playerId is required`);
    }
    const ovr = Number(card.ovr);
    if (!Number.isFinite(ovr)) {
      throw new RangeError(`cards[${index}].ovr must be a finite number`);
    }
    if (ovr < minOvr) minOvr = ovr;
    return { playerId, ovr };
  });

  const rawWeights = normalized.map((card) => decay ** (card.ovr - minOvr));
  const weightsPpm = enforcePositiveWeightsPpm(
    roundLargestRemainder(rawWeights, PPM_SCALE, (leftIdx, rightIdx) => {
      // Prefer lower OVR on exact fractional ties so monotonicity stays intact.
      if (normalized[leftIdx].ovr !== normalized[rightIdx].ovr) {
        return normalized[leftIdx].ovr - normalized[rightIdx].ovr;
      }
      const leftId = String(normalized[leftIdx].playerId);
      const rightId = String(normalized[rightIdx].playerId);
      if (leftId !== rightId) return leftId.localeCompare(rightId);
      return leftIdx - rightIdx;
    })
  );

  return normalized.map((card, index) => ({
    playerId: card.playerId,
    ovr: card.ovr,
    weightPpm: weightsPpm[index]
  }));
}

export function normalizeRelativeWeightsToPpm(rawEntries) {
  if (!Array.isArray(rawEntries) || rawEntries.length === 0) {
    throw new TypeError('rawEntries must be a non-empty array');
  }

  let totalRaw = 0;
  let allExactPositiveInts = true;
  const rawWeights = new Array(rawEntries.length);

  for (let i = 0; i < rawEntries.length; i += 1) {
    const entry = rawEntries[i];
    const rawWeight = Number(entry?.rawWeight);
    if (!Number.isFinite(rawWeight) || rawWeight <= 0) {
      throw new RangeError(`rawEntries[${i}].rawWeight must be a positive finite number`);
    }
    rawWeights[i] = rawWeight;
    totalRaw += rawWeight;
    if (!Number.isSafeInteger(rawWeight) || rawWeight < 1) {
      allExactPositiveInts = false;
    }
  }

  if (!(totalRaw > 0) || !Number.isFinite(totalRaw)) {
    throw new RangeError('Pool weights must have a positive finite sum.');
  }

  // Short-circuit already-normalized integer vectors so edit-mode round-trips avoid float drift.
  if (allExactPositiveInts && totalRaw === PPM_SCALE) {
    return rawWeights;
  }

  const weightsPpm = roundLargestRemainder(rawWeights, PPM_SCALE, (leftIdx, rightIdx) => {
    const leftOvr = Number(rawEntries[leftIdx]?.ovr);
    const rightOvr = Number(rawEntries[rightIdx]?.ovr);
    if (Number.isFinite(leftOvr) && Number.isFinite(rightOvr) && leftOvr !== rightOvr) {
      return leftOvr - rightOvr;
    }
    const leftId = String(rawEntries[leftIdx]?.playerId ?? '');
    const rightId = String(rawEntries[rightIdx]?.playerId ?? '');
    if (leftId !== rightId) return leftId.localeCompare(rightId);
    return leftIdx - rightIdx;
  });

  return enforcePositiveWeightsPpm(weightsPpm);
}

export function solveEffectivePoolRates({ probAPpm, probBPpm, guaranteeA, guaranteeB }) {
  validateProbPpm(probAPpm, 'probAPpm');
  validateProbPpm(probBPpm, 'probBPpm');
  if (probAPpm + probBPpm > PPM_SCALE) {
    throw new RangeError(`probAPpm + probBPpm must not exceed ${PPM_SCALE}`);
  }
  validateGuarantee(guaranteeA, 'guaranteeA');
  validateGuarantee(guaranteeB, 'guaranteeB');

  const pA = probAPpm / PPM_SCALE;
  const pB = probBPpm / PPM_SCALE;
  const pC = Math.max(0, 1 - pA - pB);

  const stateCount = guaranteeA * guaranteeB;
  let current = new Float64Array(stateCount);
  let next = new Float64Array(stateCount);
  current.fill(1 / stateCount);

  for (let step = 0; step < MAX_MARKOV_ITERATIONS; step += 1) {
    next.fill(0);

    for (let aLeft = 1; aLeft <= guaranteeA; aLeft += 1) {
      const rowOffset = (aLeft - 1) * guaranteeB;
      for (let bLeft = 1; bLeft <= guaranteeB; bLeft += 1) {
        const mass = current[rowOffset + (bLeft - 1)];
        if (mass === 0) continue;

        if (aLeft === 1) {
          // Hard Pool A guarantee; defer overdue Pool B at 1.
          const nextB = bLeft > 1 ? bLeft - 1 : 1;
          next[(guaranteeA - 1) * guaranteeB + (nextB - 1)] += mass;
        } else if (bLeft === 1) {
          // floor_B_raw_pA + defer_B: natural Pool A roll still fires before Pool B floor.
          if (pA > 0) {
            next[(guaranteeA - 1) * guaranteeB] += mass * pA;
          }
          const nonA = 1 - pA;
          if (nonA > 0) {
            next[(aLeft - 2) * guaranteeB + (guaranteeB - 1)] += mass * nonA;
          }
        } else {
          if (pA > 0) {
            next[(guaranteeA - 1) * guaranteeB + (bLeft - 2)] += mass * pA;
          }
          if (pB > 0) {
            next[(aLeft - 2) * guaranteeB + (guaranteeB - 1)] += mass * pB;
          }
          if (pC > 0) {
            next[(aLeft - 2) * guaranteeB + (bLeft - 2)] += mass * pC;
          }
        }
      }
    }

    let maxDiff = 0;
    let totalMass = 0;
    for (let i = 0; i < stateCount; i += 1) {
      totalMass += next[i];
    }
    const invTotal = totalMass > 0 ? 1 / totalMass : 1;
    for (let i = 0; i < stateCount; i += 1) {
      const normalized = next[i] * invTotal;
      next[i] = normalized;
      const diff = Math.abs(normalized - current[i]);
      if (diff > maxDiff) maxDiff = diff;
    }

    const swap = current;
    current = next;
    next = swap;

    if (maxDiff < MARKOV_TOLERANCE) {
      break;
    }
  }

  let effA = 0;
  let effB = 0;
  let effC = 0;

  for (let aLeft = 1; aLeft <= guaranteeA; aLeft += 1) {
    const rowOffset = (aLeft - 1) * guaranteeB;
    for (let bLeft = 1; bLeft <= guaranteeB; bLeft += 1) {
      const mass = current[rowOffset + (bLeft - 1)];
      if (mass === 0) continue;

      if (aLeft === 1) {
        effA += mass;
      } else if (bLeft === 1) {
        effA += mass * pA;
        effB += mass * (1 - pA);
      } else {
        effA += mass * pA;
        effB += mass * pB;
        effC += mass * pC;
      }
    }
  }

  const [poolAPpm, poolBPpm, poolCPpm] = roundLargestRemainder([effA, effB, effC], PPM_SCALE);

  return {
    poolAPpm,
    poolBPpm,
    poolCPpm,
    poolAPct: effA * 100,
    poolBPct: effB * 100,
    poolCPct: effC * 100
  };
}

function toOneIn(rate) {
  return rate > 0 ? Math.round(1 / rate) : null;
}

export function computePoolOddsBreakdown({
  probAPpm,
  probBPpm,
  probCPpm,
  guaranteeA,
  guaranteeB,
  players
}) {
  validateProbPpm(probAPpm, 'probAPpm');
  validateProbPpm(probBPpm, 'probBPpm');
  validateProbPpm(probCPpm, 'probCPpm');
  if (probAPpm + probBPpm + probCPpm !== PPM_SCALE) {
    throw new RangeError(`probAPpm + probBPpm + probCPpm must equal ${PPM_SCALE}`);
  }
  if (!Array.isArray(players) || players.length === 0) {
    throw new TypeError('players must be a non-empty array');
  }

  const poolCounts = { A: 0, B: 0, C: 0 };
  const poolWeightTotals = { A: 0, B: 0, C: 0 };
  const poolOvrMap = { A: new Map(), B: new Map(), C: new Map() };

  for (let i = 0; i < players.length; i += 1) {
    const player = players[i];
    if (!player || typeof player !== 'object') {
      throw new TypeError(`players[${i}] must be an object`);
    }
    if (!POOLS.includes(player.pool)) {
      throw new RangeError(`players[${i}].pool must be one of A, B, C`);
    }
    const ovr = Number(player.ovr);
    if (!Number.isFinite(ovr)) {
      throw new RangeError(`players[${i}].ovr must be a finite number`);
    }
    const weightPpm = Number(player.weightPpm);
    if (!Number.isFinite(weightPpm) || weightPpm <= 0) {
      throw new RangeError(`players[${i}].weightPpm must be a positive finite number`);
    }

    poolCounts[player.pool] += 1;
    poolWeightTotals[player.pool] += weightPpm;

    const ovrEntry = poolOvrMap[player.pool].get(ovr) || { ovr, count: 0, weightPpm: 0 };
    ovrEntry.count += 1;
    ovrEntry.weightPpm += weightPpm;
    poolOvrMap[player.pool].set(ovr, ovrEntry);
  }

  for (const pool of POOLS) {
    if (poolCounts[pool] === 0) {
      throw new RangeError(`Pool ${pool} must contain at least one player`);
    }
  }

  const effectivePoolRates = solveEffectivePoolRates({
    probAPpm,
    probBPpm,
    guaranteeA,
    guaranteeB
  });

  const basePoolPpmMap = { A: probAPpm, B: probBPpm, C: probCPpm };
  const effPoolPpmMap = {
    A: effectivePoolRates.poolAPpm,
    B: effectivePoolRates.poolBPpm,
    C: effectivePoolRates.poolCPpm
  };
  const effPoolPctMap = {
    A: effectivePoolRates.poolAPct,
    B: effectivePoolRates.poolBPct,
    C: effectivePoolRates.poolCPct
  };

  const pools = {};
  for (const pool of POOLS) {
    const basePoolRate = basePoolPpmMap[pool] / PPM_SCALE;
    const effPoolRate = effPoolPctMap[pool] / 100;
    const totalWeightPpm = poolWeightTotals[pool];

    const byOvr = Array.from(poolOvrMap[pool].values())
      .sort((left, right) => right.ovr - left.ovr)
      .map((entry) => {
        const share = entry.weightPpm / totalWeightPpm;
        const baseRate = basePoolRate * share;
        const effRate = effPoolRate * share;
        return {
          ovr: entry.ovr,
          count: entry.count,
          weightPpm: entry.weightPpm,
          sharePct: share * 100,
          baseOddsPpm: Math.round(baseRate * PPM_SCALE),
          effectiveOddsPpm: Math.round(effRate * PPM_SCALE),
          baseOddsPct: baseRate * 100,
          effectiveOddsPct: effRate * 100,
          oneInBase: toOneIn(baseRate),
          oneInEffective: toOneIn(effRate)
        };
      });

    pools[pool] = {
      pool,
      count: poolCounts[pool],
      totalWeightPpm,
      baseOddsPpm: basePoolPpmMap[pool],
      effectiveOddsPpm: effPoolPpmMap[pool],
      baseOddsPct: basePoolRate * 100,
      effectiveOddsPct: effPoolPctMap[pool],
      oneInBase: toOneIn(basePoolRate),
      oneInEffective: toOneIn(effPoolRate),
      byOvr
    };
  }

  const playerBreakdowns = players.map((player) => {
    const share = Number(player.weightPpm) / poolWeightTotals[player.pool];
    const baseRate = (basePoolPpmMap[player.pool] / PPM_SCALE) * share;
    const effRate = (effPoolPctMap[player.pool] / 100) * share;

    return {
      playerId: player.playerId,
      pool: player.pool,
      ovr: Number(player.ovr),
      weightPpm: Number(player.weightPpm),
      baseOddsPpm: Math.round(baseRate * PPM_SCALE),
      effectiveOddsPpm: Math.round(effRate * PPM_SCALE),
      baseOddsPct: baseRate * 100,
      effectiveOddsPct: effRate * 100,
      oneInBase: toOneIn(baseRate),
      oneInEffective: toOneIn(effRate)
    };
  });

  return {
    pools,
    players: playerBreakdowns,
    effectivePoolRates
  };
}
