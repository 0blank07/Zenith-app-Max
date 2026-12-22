export const EXCHANGE_RECIPES = Object.freeze({
  pool_b: Object.freeze({
    requiredC: 10,
    rewardPool: 'B',
    requiresConfirm: false
  }),
  pool_a: Object.freeze({
    requiredBOrHigher: 10,
    rewardPool: 'A',
    requiresConfirm: true
  }),
  max_ovr: Object.freeze({
    requiredA: 2,
    requiredB: 5,
    rewardPool: 'MAX',
    requiresConfirm: true
  })
});

function normalizePool(pool) {
  if (pool === undefined || pool === null) return '';
  return String(pool).trim().toUpperCase();
}

function normalizeTextLower(value) {
  if (value === undefined || value === null) return '';
  return String(value).trim().toLowerCase();
}

function hasValidItemId(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.id === undefined || item.id === null) return false;
  return String(item.id).trim() !== '';
}

function parseTimestampMs(value) {
  if (value instanceof Date) {
    return value.getTime();
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : NaN;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return Date.parse(value);
  }
  return NaN;
}

function compareAscii(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function parseSortableOvr(value) {
  if (value === null || value === undefined || typeof value === 'boolean') {
    return Infinity;
  }
  if (typeof value !== 'number' && typeof value !== 'string') {
    return Infinity;
  }
  if (typeof value === 'string' && value.trim() === '') {
    return Infinity;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : Infinity;
}

function compareFodderPriority(left, right) {
  const leftOvr = parseSortableOvr(left.ovr);
  const rightOvr = parseSortableOvr(right.ovr);
  if (leftOvr !== rightOvr) {
    return leftOvr - rightOvr;
  }

  const leftCreated = parseTimestampMs(left.createdAt);
  const rightCreated = parseTimestampMs(right.createdAt);
  const safeLeftCreated = Number.isFinite(leftCreated) ? leftCreated : Infinity;
  const safeRightCreated = Number.isFinite(rightCreated) ? rightCreated : Infinity;
  if (safeLeftCreated !== safeRightCreated) {
    return safeLeftCreated - safeRightCreated;
  }

  return compareAscii(String(left.id), String(right.id));
}

function validateTargetRevision(recipe, targetRevision, nowMs) {
  if (targetRevision === undefined || targetRevision === null) {
    return null;
  }
  if (typeof targetRevision !== 'object') {
    return { ok: false, code: 'INVALID_TARGET', error: 'Target revision must be an object.' };
  }

  const status = targetRevision.status !== undefined && targetRevision.status !== null
    ? normalizeTextLower(targetRevision.status)
    : null;

  if (
    targetRevision.isPaused === true ||
    targetRevision.paused === true ||
    status === 'paused'
  ) {
    return { ok: false, code: 'DRAFT_PAUSED', error: 'Target event is currently paused.' };
  }

  if (
    targetRevision.isActive === false ||
    targetRevision.active === false ||
    (status !== null && status !== 'active')
  ) {
    return { ok: false, code: 'TARGET_INACTIVE', error: 'Target event is not active.' };
  }

  const rawStart = targetRevision.startAt ?? targetRevision.start_at;
  if (rawStart !== undefined && rawStart !== null) {
    const startMs = parseTimestampMs(rawStart);
    if (!Number.isFinite(startMs) || startMs > nowMs) {
      return { ok: false, code: 'TARGET_NOT_STARTED', error: 'Target event has not started yet.' };
    }
  }

  if (targetRevision.isExpired === true) {
    return { ok: false, code: 'TARGET_EXPIRED', error: 'Target event has expired.' };
  }

  const rawExpires = targetRevision.expiresAt ?? targetRevision.expires_at;
  if (rawExpires !== undefined && rawExpires !== null) {
    const expiresMs = parseTimestampMs(rawExpires);
    if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
      return { ok: false, code: 'TARGET_EXPIRED', error: 'Target event has expired.' };
    }
  }

  if (recipe === 'max_ovr') {
    const hasEmptyMaxOvr =
      targetRevision.maxOvrCount === 0 ||
      targetRevision.hasMaxOvr === false ||
      targetRevision.maxOvrPoolSize === 0 ||
      (Array.isArray(targetRevision.maxOvrPool) && targetRevision.maxOvrPool.length === 0);

    if (hasEmptyMaxOvr) {
      return {
        ok: false,
        code: 'NO_MAX_OVR_POOL',
        error: 'Target event does not have any Max OVR players available.'
      };
    }
  }

  return null;
}

/**
 * Determine whether an inventory card is eligible fodder for the given exchange recipe.
 */
export function isFodderEligible(recipe, item) {
  if (!Object.hasOwn(EXCHANGE_RECIPES, recipe)) {
    return false;
  }
  if (!item || typeof item !== 'object') {
    return false;
  }
  if (item.deletedAt != null || item.isDeleted === true) {
    return false;
  }

  const pool = normalizePool(item.pool);
  if (recipe === 'pool_b') {
    return pool === 'C';
  }
  if (recipe === 'pool_a') {
    return pool === 'B' || pool === 'A';
  }
  if (recipe === 'max_ovr') {
    return pool === 'A' || pool === 'B';
  }
  return false;
}

/**
 * Validate fodder selection and target revision status for a cross-event exchange.
 */
export function validateExchangeSelection({
  recipe,
  selectedItems,
  targetRevision,
  now = new Date()
} = {}) {
  if (!Object.hasOwn(EXCHANGE_RECIPES, recipe)) {
    return { ok: false, code: 'INVALID_RECIPE', error: 'Unknown exchange recipe.' };
  }

  const nowMs = parseTimestampMs(now);
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const targetError = validateTargetRevision(recipe, targetRevision, safeNowMs);
  if (targetError) {
    return targetError;
  }

  if (!Array.isArray(selectedItems)) {
    return { ok: false, code: 'INVALID_SELECTION', error: 'selectedItems must be an array.' };
  }

  const seenIds = new Set();
  let countA = 0;
  let countB = 0;

  for (let i = 0; i < selectedItems.length; i += 1) {
    const item = selectedItems[i];
    if (!hasValidItemId(item)) {
      return { ok: false, code: 'INVALID_ITEM', error: 'Each selected item must have a valid id.' };
    }

    const idKey = String(item.id);
    if (seenIds.has(idKey)) {
      return {
        ok: false,
        code: 'DUPLICATE_ITEMS',
        error: 'Duplicate items cannot be selected for exchange.'
      };
    }
    seenIds.add(idKey);

    if (!isFodderEligible(recipe, item)) {
      return {
        ok: false,
        code: 'INELIGIBLE_FODDER',
        error: 'One or more selected items are not eligible for this exchange recipe.'
      };
    }

    const pool = normalizePool(item.pool);
    if (pool === 'A') {
      countA += 1;
    } else if (pool === 'B') {
      countB += 1;
    }
  }

  const spec = EXCHANGE_RECIPES[recipe];
  if (recipe === 'pool_b' && selectedItems.length !== spec.requiredC) {
    return {
      ok: false,
      code: 'INVALID_COUNT',
      error: `Pool B exchange requires exactly ${spec.requiredC} Pool C items.`
    };
  }

  if (recipe === 'pool_a' && selectedItems.length !== spec.requiredBOrHigher) {
    return {
      ok: false,
      code: 'INVALID_COUNT',
      error: `Pool A exchange requires exactly ${spec.requiredBOrHigher} Pool B or Pool A items.`
    };
  }

  if (
    recipe === 'max_ovr' &&
    (countA !== spec.requiredA || countB !== spec.requiredB)
  ) {
    return {
      ok: false,
      code: 'INVALID_COUNT',
      error: `Max OVR exchange requires exactly ${spec.requiredA} Pool A items and ${spec.requiredB} Pool B items.`
    };
  }

  return { ok: true };
}

/**
 * Auto-select the lowest-OVR eligible fodder item IDs (tie-broken by oldest createdAt).
 */
export function autoSelectLowestFodder({ recipe, inventoryItems } = {}) {
  if (!Object.hasOwn(EXCHANGE_RECIPES, recipe) || !Array.isArray(inventoryItems)) {
    return [];
  }

  const seenIds = new Set();
  const eligible = [];

  for (let i = 0; i < inventoryItems.length; i += 1) {
    const item = inventoryItems[i];
    if (!hasValidItemId(item) || !isFodderEligible(recipe, item)) {
      continue;
    }
    const idKey = String(item.id);
    if (seenIds.has(idKey)) {
      continue;
    }
    seenIds.add(idKey);
    eligible.push(item);
  }

  const spec = EXCHANGE_RECIPES[recipe];
  if (recipe === 'pool_b') {
    return eligible
      .sort(compareFodderPriority)
      .slice(0, spec.requiredC)
      .map((item) => item.id);
  }

  if (recipe === 'pool_a') {
    return eligible
      .sort(compareFodderPriority)
      .slice(0, spec.requiredBOrHigher)
      .map((item) => item.id);
  }

  const poolA = eligible
    .filter((item) => normalizePool(item.pool) === 'A')
    .sort(compareFodderPriority)
    .slice(0, spec.requiredA);

  const poolB = eligible
    .filter((item) => normalizePool(item.pool) === 'B')
    .sort(compareFodderPriority)
    .slice(0, spec.requiredB);

  return [...poolA, ...poolB]
    .sort(compareFodderPriority)
    .map((item) => item.id);
}
