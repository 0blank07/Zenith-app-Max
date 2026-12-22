import {
  WELCOME_VOUCHERS,
  DAILY_VOUCHER_GRANT,
  MAX_VOUCHERS,
  EXTRA_TIME_CONFIG
} from './constants.mjs';

const UTC_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function toValidDate(input, name = 'now') {
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) {
      throw new RangeError(`${name} must be a valid Date`);
    }
    return new Date(input.getTime());
  }

  if (typeof input === 'number' || typeof input === 'string') {
    if (typeof input === 'string' && input.trim() === '') {
      throw new RangeError(`${name} must not be an empty string`);
    }
    const parsed = new Date(input);
    if (Number.isNaN(parsed.getTime())) {
      throw new RangeError(`${name} must be a valid date, timestamp, or ISO string`);
    }
    return parsed;
  }

  throw new RangeError(`${name} must be a Date, timestamp, or ISO string`);
}

function normalizeOptionalUtcDateString(value, name) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (UTC_DATE_RE.test(trimmed)) {
      // Validate calendar correctness (e.g., reject 2026-02-30).
      const parsed = toValidDate(`${trimmed}T00:00:00.000Z`, name);
      const formatted = getUtcDateString(parsed);
      if (formatted !== trimmed) {
        throw new RangeError(`${name} must be a valid calendar date`);
      }
      return trimmed;
    }
  }
  return getUtcDateString(toValidDate(value, name));
}

function validateNonNegativeInt(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative finite number`);
  }
  return Math.floor(value);
}

function clampUsageCount(value, limit, name) {
  if (value === undefined || value === null) {
    return 0;
  }
  const normalized = validateNonNegativeInt(value, name);
  return Math.min(limit, normalized);
}

/**
 * Format a Date, epoch timestamp, or ISO string as a UTC calendar date ('YYYY-MM-DD').
 */
export function getUtcDateString(now = new Date()) {
  const date = toValidDate(now, 'now');
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Return the ISO-8601 timestamp for the next UTC midnight (00:00:00.000Z) strictly after `now`.
 */
export function getNextUtcResetIso(now = new Date()) {
  const date = toValidDate(now, 'now');
  const nextMidnightMs = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() + 1,
    0,
    0,
    0,
    0
  );
  return new Date(nextMidnightMs).toISOString();
}

/**
 * Apply the once-per-UTC-day voucher grant without stacking missed days or wiping unused balance.
 */
export function applyDailyGrant({
  vouchersRemaining,
  lastGrantDateUtc,
  now = new Date(),
  dailyGrant = DAILY_VOUCHER_GRANT,
  maxVouchers = MAX_VOUCHERS
} = {}) {
  const current = validateNonNegativeInt(vouchersRemaining, 'vouchersRemaining');
  const grant = validateNonNegativeInt(dailyGrant, 'dailyGrant');
  const cap = validateNonNegativeInt(maxVouchers, 'maxVouchers');
  const todayUtc = getUtcDateString(now);
  const normalizedLastGrant = normalizeOptionalUtcDateString(lastGrantDateUtc, 'lastGrantDateUtc');

  const cappedCurrent = Math.min(cap, current);

  if (normalizedLastGrant && normalizedLastGrant >= todayUtc) {
    return {
      vouchersRemaining: cappedCurrent,
      grantedAmount: 0,
      lastGrantDateUtc: normalizedLastGrant,
      walletFull: cappedCurrent >= cap
    };
  }

  const nextBalance = Math.min(cap, cappedCurrent + grant);
  const grantedAmount = Math.max(0, nextBalance - cappedCurrent);

  return {
    vouchersRemaining: nextBalance,
    grantedAmount,
    lastGrantDateUtc: todayUtc,
    walletFull: nextBalance >= cap
  };
}

/**
 * Reset Extra Time daily pick counters when the UTC calendar date advances.
 */
export function applyExtraTimeDailyReset({
  pickResetDateUtc,
  top50UsedToday = 0,
  top100UsedToday = 0,
  now = new Date()
} = {}) {
  const todayUtc = getUtcDateString(now);
  const normalizedResetDate = normalizeOptionalUtcDateString(pickResetDateUtc, 'pickResetDateUtc');

  if (!normalizedResetDate || normalizedResetDate < todayUtc) {
    return {
      pickResetDateUtc: todayUtc,
      top50UsedToday: 0,
      top100UsedToday: 0
    };
  }

  return {
    pickResetDateUtc: normalizedResetDate,
    top50UsedToday: clampUsageCount(
      top50UsedToday,
      EXTRA_TIME_CONFIG.top50.dailyLimit,
      'top50UsedToday'
    ),
    top100UsedToday: clampUsageCount(
      top100UsedToday,
      EXTRA_TIME_CONFIG.top100.dailyLimit,
      'top100UsedToday'
    )
  };
}

/**
 * Compute a newly registered user's initial wallet, enforcing a single 250-voucher welcome bonus.
 */
export function computeInitialRegisteredWallet({ verifiedGuestReceipt, now = new Date() } = {}) {
  const todayUtc = getUtcDateString(now);

  if (verifiedGuestReceipt?.welcomeBonusClaimed === true) {
    const rawBalance = Number(verifiedGuestReceipt.vouchersRemaining);
    const safeBalance = Number.isFinite(rawBalance) ? Math.floor(rawBalance) : 0;
    const clampedBalance = Math.min(WELCOME_VOUCHERS, Math.max(0, safeBalance));

    return {
      vouchersRemaining: clampedBalance,
      welcomeBonusClaimed: true,
      lastGrantDateUtc: todayUtc
    };
  }

  return {
    vouchersRemaining: WELCOME_VOUCHERS,
    welcomeBonusClaimed: true,
    lastGrantDateUtc: todayUtc
  };
}
