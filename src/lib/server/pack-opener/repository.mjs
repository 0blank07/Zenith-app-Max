import { randomUUID } from 'node:crypto';
import {
  PPM_SCALE,
  DAILY_VOUCHER_GRANT,
  MAX_VOUCHERS,
  MAX_INVENTORY_ITEMS,
  EXTRA_TIME_CONFIG,
  buildCardIdentityKey,
  formatCardSourceLabel,
  getSourceBadgeMeta
} from '../../pack-opener/constants.mjs';
import {
  computeOvrWeightsPpm,
  normalizeRelativeWeightsToPpm,
  solveEffectivePoolRates,
  computePoolOddsBreakdown
} from '../../pack-opener/odds.mjs';
import { createCryptoRandFloat } from '../../pack-opener/crypto-rng.mjs';
import {
  resolvePackOpening,
  sampleExtraTimeChoices,
  scoreBest10xOpening,
  compare10xOpenings,
  detectCmsDuplicateCards
} from '../../pack-opener/engine.mjs';
import {
  getUtcDateString,
  getNextUtcResetIso,
  applyDailyGrant,
  applyExtraTimeDailyReset,
  computeInitialRegisteredWallet
} from '../../pack-opener/wallet.mjs';
import { EXCHANGE_RECIPES, validateExchangeSelection } from '../../pack-opener/exchange.mjs';
import { getBlogPool, withBlogTransaction } from '../blog/db.mjs';
import {
  computeRequestHash,
  checkIdempotencyKey,
  saveIdempotencyKey
} from './idempotency.mjs';
import { buildCardSnapshot } from './card-snapshot.mjs';
import {
  enrichRecordsWithCardSnapshot,
  shouldResolveEntityNames
} from './entity-names.mjs';
import { loadTopRankedPlayers, loadPlayersByIds } from './source-events.mjs';

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DRAFT_LETTERS = new Set(['A', 'B', 'C', 'D', 'SPECIAL']);
const EVENT_SOURCES = new Set(['fc_mobile_event', 'community', 'zenith_sim']);
const EVENT_STATUSES = new Set(['draft', 'upcoming', 'active', 'paused', 'archived']);
const PUBLISHABLE_STATUSES = new Set(['draft', 'upcoming', 'active']);
const PITY_POLICIES = new Set(['preserve_clamped', 'reset_to_new_guarantee']);
const VALID_POOLS = new Set(['A', 'B', 'C', 'MAX', 'ET']);
const PUBLIC_VIEWS = new Set(['latest', 'upcoming', 'old', 'all']);
const MAX_GUARANTEE = 500;
const MAX_CURSOR_BYTES = 512;
const REVISION_POOL_PRIORITY = Object.freeze({ A: 3, B: 2, C: 1 });
const CARD_IDENTITY_SQL_EXPR = `COALESCE(NULLIF(lower(regexp_replace(btrim(COALESCE(card_snapshot_json->>'name', '')), '\\s+', ' ', 'g')), '') || '|' || ovr::text || '|' || lower(regexp_replace(btrim(COALESCE(card_snapshot_json->>'eventName', '')), '\\s+', ' ', 'g')), player_id)`;

function hasSnapshotArtwork(snapshot) {
  return Boolean(snapshot && snapshot.cardBackground && snapshot.playerImage);
}

function preferRevisionPlayerRow(existing, candidate) {
  const existingPool = REVISION_POOL_PRIORITY[String(existing.pool || '').toUpperCase()] || 0;
  const candidatePool = REVISION_POOL_PRIORITY[String(candidate.pool || '').toUpperCase()] || 0;
  if (candidatePool !== existingPool) {
    return candidatePool > existingPool ? candidate : existing;
  }

  const existingSnap = existing.card_snapshot_json && typeof existing.card_snapshot_json === 'object'
    ? existing.card_snapshot_json
    : null;
  const candidateSnap = candidate.card_snapshot_json && typeof candidate.card_snapshot_json === 'object'
    ? candidate.card_snapshot_json
    : null;

  const existingArt = hasSnapshotArtwork(existingSnap);
  const candidateArt = hasSnapshotArtwork(candidateSnap);
  if (existingArt !== candidateArt) {
    return candidateArt ? candidate : existing;
  }

  const existingUntradable = Boolean(existingSnap?.isUntradable);
  const candidateUntradable = Boolean(candidateSnap?.isUntradable);
  if (existingUntradable !== candidateUntradable) {
    return !candidateUntradable ? candidate : existing;
  }

  return String(candidate.player_id || '').localeCompare(String(existing.player_id || '')) < 0
    ? candidate
    : existing;
}

/**
 * Collapse Tradable + Untradable twin rows (same name, OVR, event) inside a
 * published revision so display, pool counts, odds, and pulls never duplicate cards.
 */
function dedupeRevisionPlayerRows(rows) {
  if (!Array.isArray(rows) || rows.length <= 1) {
    return Array.isArray(rows) ? rows : [];
  }
  const byKey = new Map();
  const order = [];
  for (const row of rows) {
    if (!row) continue;
    const snap = row.card_snapshot_json && typeof row.card_snapshot_json === 'object'
      ? row.card_snapshot_json
      : null;
    const key = buildCardIdentityKey({
      name: snap?.name ?? row.name,
      ovr: row.ovr ?? snap?.ovr,
      eventName: snap?.eventName ?? row.event_name ?? row.event
    }) || `id:${String(row.player_id || '')}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, row);
      order.push(key);
    } else {
      const winner = preferRevisionPlayerRow(existing, row);
      const mergedMaxOvr = Boolean(existing.is_max_ovr || row.is_max_ovr);
      byKey.set(key, winner.is_max_ovr === mergedMaxOvr ? winner : { ...winner, is_max_ovr: mergedMaxOvr });
    }
  }
  return order.map((key) => byKey.get(key));
}

function dedupePoolAssignmentsByIdentity(rawAssignments) {
  const bestByKey = new Map();
  for (const pool of ['A', 'B', 'C']) {
    for (const entry of rawAssignments[pool]) {
      const snapshot = buildCardSnapshot(entry);
      const isMaxOvr = Boolean(entry?.isMaxOvr ?? entry?.is_max_ovr ?? false);
      const candidate = { entry, snapshot, pool, isMaxOvr };
      const key = buildCardIdentityKey(snapshot) || `id:${snapshot.playerId}`;
      const existing = bestByKey.get(key);
      if (!existing) {
        bestByKey.set(key, candidate);
        continue;
      }
      const existingArt = hasSnapshotArtwork(existing.snapshot);
      const candidateArt = hasSnapshotArtwork(snapshot);
      let winner = existing;
      if (existingArt !== candidateArt) {
        winner = candidateArt ? candidate : existing;
      } else if (existing.snapshot.isUntradable !== snapshot.isUntradable) {
        winner = !snapshot.isUntradable ? candidate : existing;
      }
      // Always keep the higher-tier pool (A > B > C) since we iterate A -> B -> C.
      const mergedMaxOvr = existing.isMaxOvr || isMaxOvr;
      bestByKey.set(key, {
        ...winner,
        pool: existing.pool,
        isMaxOvr: mergedMaxOvr
      });
    }
  }

  const deduped = { A: [], B: [], C: [] };
  for (const item of bestByKey.values()) {
    const entry = item.isMaxOvr && !(item.entry?.isMaxOvr ?? item.entry?.is_max_ovr)
      ? { ...item.entry, isMaxOvr: true }
      : item.entry;
    deduped[item.pool].push(entry);
  }
  return deduped;
}
const WALLET_SELECT_COLUMNS = `
  user_id,
  daily_grant,
  max_vouchers,
  welcome_bonus_claimed,
  vouchers_remaining,
  last_grant_date_utc::text AS last_grant_date_utc,
  pick_reset_date_utc::text AS pick_reset_date_utc,
  top50_used_today,
  top100_used_today,
  guest_migrated_at,
  total_pulls,
  total_vouchers_spent,
  top50_openings,
  top100_openings,
  pool_a_hits,
  pool_b_hits,
  pool_c_hits,
  total_duplicates_received,
  best_ovr,
  best_ovr_snapshot,
  rarest_base_odds_ppm,
  rarest_pull_snapshot,
  best_10x_score,
  best_10x_opening_json,
  sum_pulls_to_a,
  a_cycles_completed,
  created_at,
  updated_at
`;

export class PackOpenerError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.name = 'PackOpenerError';
    this.status = status;
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

function mapDbError(err) {
  if (err instanceof PackOpenerError) {
    return err;
  }
  if (err && typeof err.status === 'number' && typeof err.code === 'string') {
    return new PackOpenerError(err.status, err.code, err.message, err.details);
  }
  const pgCode = err?.code;
  if (pgCode === '22P02') {
    return new PackOpenerError(400, 'INVALID_ID', 'Invalid identifier or input syntax.');
  }
  if (pgCode === '23505') {
    return new PackOpenerError(409, 'CONFLICT', 'Resource conflicts with an existing record.');
  }
  if (pgCode === '23503') {
    return new PackOpenerError(400, 'INVALID_REFERENCE', 'Referenced record does not exist.');
  }
  return err;
}

function resolveWithTransaction(options = {}) {
  const fn = options.withTransaction || withBlogTransaction;
  return async (callback) => {
    try {
      return await fn(callback);
    } catch (err) {
      throw mapDbError(err);
    }
  };
}

function resolveQuery(options = {}) {
  if (typeof options.query === 'function') {
    return async (text, values = []) => {
      try {
        return await options.query(text, values);
      } catch (err) {
        throw mapDbError(err);
      }
    };
  }
  return async (text, values = []) => {
    try {
      return await getBlogPool().query(text, values);
    } catch (err) {
      throw mapDbError(err);
    }
  };
}

function normalizeNowDate(now) {
  if (now === undefined || now === null) {
    return new Date();
  }
  const date = now instanceof Date ? new Date(now.getTime()) : new Date(now);
  if (Number.isNaN(date.getTime())) {
    throw new PackOpenerError(400, 'INVALID_TIMESTAMP', 'Invalid timestamp provided.');
  }
  return date;
}

function requireNonEmptyString(value, code, message) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new PackOpenerError(400, code, message);
  }
  return value.trim();
}

function toIsoString(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : String(value);
}

function toDateOnlyString(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return value.trim();
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return getUtcDateString(date);
}

function normalizeOptionalTimestamp(value, fieldName) {
  if (value === undefined || value === null || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new PackOpenerError(400, 'INVALID_DATE', `${fieldName} must be a valid timestamp.`);
  }
  return date.toISOString();
}

function normalizeIdList(itemIds) {
  if (!Array.isArray(itemIds) || itemIds.length === 0) {
    throw new PackOpenerError(400, 'INVALID_ITEM_IDS', 'itemIds must be a non-empty array.');
  }
  const seen = new Set();
  const out = [];
  for (const raw of itemIds) {
    const id = requireNonEmptyString(raw, 'INVALID_ITEM_IDS', 'Each itemId must be a non-empty string.');
    if (seen.has(id)) {
      throw new PackOpenerError(400, 'DUPLICATE_ITEMS', 'Duplicate itemIds are not allowed.');
    }
    seen.add(id);
    out.push(id);
  }
  return out;
}

const UNLIMITED_VOUCHER_EMAILS = new Set(['zenithfcmofficial@gmail.com']);

async function isUnlimitedVoucherUser(client, userId) {
  try {
    const res = await client.query(
      `SELECT LOWER(email) AS email FROM users WHERE id = $1 LIMIT 1`,
      [userId]
    );
    const email = String(res.rows?.[0]?.email || '').trim().toLowerCase();
    return Boolean(email && UNLIMITED_VOUCHER_EMAILS.has(email));
  } catch {
    return false;
  }
}

function formatWallet(row, nowDate, isUnlimited = false) {
  const unlimited = Boolean(isUnlimited);
  return {
    userId: row.user_id,
    dailyGrant: Number(row.daily_grant),
    maxVouchers: Number(row.max_vouchers),
    welcomeBonusClaimed: Boolean(row.welcome_bonus_claimed),
    vouchersRemaining: unlimited ? Number(row.max_vouchers) : Number(row.vouchers_remaining),
    isUnlimitedVouchers: unlimited,
    lastGrantDateUtc: toDateOnlyString(row.last_grant_date_utc),
    pickResetDateUtc: toDateOnlyString(row.pick_reset_date_utc),
    top50UsedToday: Number(row.top50_used_today),
    top100UsedToday: Number(row.top100_used_today),
    guestMigratedAt: toIsoString(row.guest_migrated_at),
    nextGrantAtUtc: getNextUtcResetIso(nowDate)
  };
}

function formatLuckStats(row) {
  const aCycles = Number(row.a_cycles_completed) || 0;
  const sumPullsToA = Number(row.sum_pulls_to_a) || 0;
  return {
    totalPulls: Number(row.total_pulls) || 0,
    totalVouchersSpent: Number(row.total_vouchers_spent) || 0,
    top50Openings: Number(row.top50_openings) || 0,
    top100Openings: Number(row.top100_openings) || 0,
    poolAHits: Number(row.pool_a_hits) || 0,
    poolBHits: Number(row.pool_b_hits) || 0,
    poolCHits: Number(row.pool_c_hits) || 0,
    totalDuplicatesReceived: Number(row.total_duplicates_received) || 0,
    bestOvr: Number(row.best_ovr) || 0,
    bestOvrSnapshot: row.best_ovr_snapshot || null,
    rarestBaseOddsPpm: row.rarest_base_odds_ppm === null || row.rarest_base_odds_ppm === undefined
      ? null
      : Number(row.rarest_base_odds_ppm),
    rarestPullSnapshot: row.rarest_pull_snapshot || null,
    best10xScore: row.best_10x_score === null || row.best_10x_score === undefined
      ? null
      : String(row.best_10x_score),
    best10xOpening: row.best_10x_opening_json || null,
    sumPullsToA,
    aCyclesCompleted: aCycles,
    avgPullsToA: aCycles > 0 ? sumPullsToA / aCycles : null
  };
}

function formatInventoryRow(row) {
  return {
    id: row.id,
    sourceEventId: row.source_event_id || null,
    sourceRevisionId: row.source_revision_id || null,
    sourceLabel: row.source_label || '',
    playerId: row.player_id,
    pool: row.pool,
    ovr: Number(row.ovr),
    position: row.position || '',
    isTradable: Boolean(row.is_tradable),
    acquiredVia: row.acquired_via,
    cardSnapshot: row.card_snapshot_json,
    deletedAt: toIsoString(row.deleted_at),
    createdAt: toIsoString(row.created_at)
  };
}

function formatPendingPickRow(row) {
  return {
    id: row.id,
    poolType: row.pool_type,
    poolRevisionId: row.pool_revision_id,
    choices: Array.isArray(row.choices_json) ? row.choices_json : [],
    claimedPlayerId: row.claimed_player_id || null,
    claimedAt: toIsoString(row.claimed_at),
    createdAt: toIsoString(row.created_at)
  };
}

function formatEventSummaryRow(row) {
  const sourceMeta = getSourceBadgeMeta(row.source);
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    sourcePlayerEvent: row.source_player_event || null,
    eventSeriesKey: row.event_series_key,
    draftLetter: row.draft_letter,
    draftType: row.draft_type,
    pityGroupId: row.pity_group_id,
    source: row.source,
    sourceBadge: sourceMeta,
    status: row.status,
    pauseReason: row.pause_reason || null,
    pausedAt: toIsoString(row.paused_at),
    activeRevisionId: row.active_revision_id || null,
    themeGradient: row.theme_gradient || null,
    packImageUrl: row.pack_image_url || null,
    startAt: toIsoString(row.start_at),
    expiresAt: toIsoString(row.expires_at),
    sortPriority: Number(row.sort_priority) || 0,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
    activeRevision: row.revision_number !== undefined && row.revision_number !== null
      ? {
          id: row.active_revision_id,
          revisionNumber: Number(row.revision_number),
          probAPpm: Number(row.prob_a_ppm),
          probBPpm: Number(row.prob_b_ppm),
          probCPpm: Number(row.prob_c_ppm),
          effectiveProbAPpm: Number(row.effective_prob_a_ppm),
          effectiveProbBPpm: Number(row.effective_prob_b_ppm),
          effectiveProbCPpm: Number(row.effective_prob_c_ppm),
          guaranteeA: Number(row.guarantee_a),
          guaranteeB: Number(row.guarantee_b),
          tradableChancePpm: Number(row.tradable_chance_ppm),
          bonusCoins: Number(row.bonus_coins || 0)
        }
      : null,
    ...(row.count_a !== undefined
      ? {
          poolCounts: {
            A: Number(row.count_a) || 0,
            B: Number(row.count_b) || 0,
            C: Number(row.count_c) || 0,
            maxOvr: Number(row.max_ovr_count) || 0
          }
        }
      : {})
  };
}

function formatRevisionRow(row) {
  return {
    id: row.id,
    eventId: row.event_id,
    revisionNumber: Number(row.revision_number),
    probAPpm: Number(row.prob_a_ppm),
    probBPpm: Number(row.prob_b_ppm),
    probCPpm: Number(row.prob_c_ppm),
    guaranteeA: Number(row.guarantee_a),
    guaranteeB: Number(row.guarantee_b),
    ovrDecayA: Number(row.ovr_decay_a),
    ovrDecayB: Number(row.ovr_decay_b),
    ovrDecayC: Number(row.ovr_decay_c),
    tradableChancePpm: Number(row.tradable_chance_ppm),
    bonusCoins: Number(row.bonus_coins || 0),
    pityMigrationPolicy: row.pity_migration_policy,
    effectiveProbAPpm: Number(row.effective_prob_a_ppm),
    effectiveProbBPpm: Number(row.effective_prob_b_ppm),
    effectiveProbCPpm: Number(row.effective_prob_c_ppm),
    publishedBy: row.published_by || null,
    publishedAt: toIsoString(row.published_at),
    createdAt: toIsoString(row.created_at)
  };
}

function formatRevisionPlayerRow(row) {
  return {
    id: row.id,
    revisionId: row.revision_id,
    playerId: row.player_id,
    pool: row.pool,
    ovr: Number(row.ovr),
    position: row.position || '',
    isMaxOvr: Boolean(row.is_max_ovr),
    weightPpm: Number(row.weight_ppm),
    cardSnapshot: row.card_snapshot_json
  };
}

const CURSOR_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/i;

function encodeHistoryCursor(row) {
  const rawCreatedAt = typeof row.cursor_created_at === 'string' && row.cursor_created_at.trim()
    ? row.cursor_created_at.trim()
    : (typeof row.created_at === 'string' ? row.created_at.trim() : toIsoString(row.created_at));
  return Buffer.from(
    JSON.stringify({ createdAt: rawCreatedAt, id: row.id }),
    'utf8'
  ).toString('base64url');
}

function decodeHistoryCursor(cursor) {
  if (typeof cursor !== 'string' || !cursor.trim() || cursor.length > MAX_CURSOR_BYTES) {
    throw new PackOpenerError(400, 'INVALID_CURSOR', 'Invalid history pagination cursor.');
  }
  try {
    const parsed = JSON.parse(Buffer.from(cursor.trim(), 'base64url').toString('utf8'));
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Not an object');
    }
    const rawCreatedAt = requireNonEmptyString(
      parsed.createdAt,
      'INVALID_CURSOR',
      'Invalid cursor timestamp.'
    );
    const isoForParse = rawCreatedAt.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
    if (!CURSOR_TIMESTAMP_RE.test(rawCreatedAt) || Number.isNaN(Date.parse(isoForParse))) {
      throw new PackOpenerError(400, 'INVALID_CURSOR', 'Invalid cursor timestamp.');
    }
    const id = requireNonEmptyString(parsed.id, 'INVALID_CURSOR', 'Invalid cursor id.');
    // Preserve the exact Postgres timestamptz text so microsecond ties do not truncate to ms.
    return { createdAt: rawCreatedAt, id };
  } catch (err) {
    if (err instanceof PackOpenerError) throw err;
    throw new PackOpenerError(400, 'INVALID_CURSOR', 'Invalid history pagination cursor.');
  }
}

function pickWeightedRow(rows, randFloat) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new PackOpenerError(409, 'EMPTY_POOL', 'Selected reward pool has no players.');
  }
  if (rows.length === 1) {
    return rows[0];
  }
  const totalWeight = rows.reduce((sum, r) => sum + Number(r.weight_ppm), 0);
  if (!(totalWeight > 0)) {
    throw new PackOpenerError(409, 'INVALID_POOL_WEIGHTS', 'Reward pool weights are invalid.');
  }
  const roll = randFloat();
  if (typeof roll !== 'number' || !(roll >= 0 && roll < 1)) {
    throw new RangeError(`randFloat must return a number in [0, 1), received ${roll}`);
  }
  const target = roll * totalWeight;
  let cumulative = 0;
  for (let i = 0; i < rows.length; i += 1) {
    cumulative += Number(rows[i].weight_ppm);
    if (target < cumulative) {
      return rows[i];
    }
  }
  return rows[rows.length - 1];
}

function assertEventIsOpenable(event, nowDate) {
  if (!event) {
    throw new PackOpenerError(404, 'EVENT_NOT_FOUND', 'Pack event was not found.');
  }
  if (event.status === 'paused') {
    throw new PackOpenerError(
      409,
      'DRAFT_PAUSED',
      event.pause_reason || 'This draft is currently paused.'
    );
  }
  if (event.status !== 'active') {
    throw new PackOpenerError(409, 'EVENT_NOT_ACTIVE', 'This pack event is not currently active.');
  }
  if (event.start_at && Date.parse(toIsoString(event.start_at)) > nowDate.getTime()) {
    throw new PackOpenerError(409, 'EVENT_NOT_STARTED', 'This pack event has not started yet.');
  }
  if (event.expires_at && Date.parse(toIsoString(event.expires_at)) <= nowDate.getTime()) {
    throw new PackOpenerError(409, 'EVENT_EXPIRED', 'This pack event has expired.');
  }
  if (!event.active_revision_id) {
    throw new PackOpenerError(409, 'EVENT_NOT_READY', 'This pack event has no published revision.');
  }
}

async function countActiveInventory(client, userId) {
  const result = await client.query(
    `SELECT COUNT(*)::int AS count FROM pack_inventory_items WHERE user_id = $1 AND deleted_at IS NULL`,
    [userId]
  );
  return Number(result.rows[0]?.count) || 0;
}

async function checkHistoricalDuplicate(client, userId, playerId) {
  const result = await client.query(
    `SELECT EXISTS (SELECT 1 FROM pack_pull_history WHERE user_id = $1 AND player_id = $2) AS exists`,
    [userId, String(playerId)]
  );
  return Boolean(result.rows[0]?.exists);
}

async function loadEventAndActiveRevision(client, eventId, { lockEventShare = false } = {}) {
  const eventSql = lockEventShare
    ? `SELECT * FROM pack_events WHERE id = $1 LIMIT 1 FOR SHARE`
    : `SELECT * FROM pack_events WHERE id = $1 LIMIT 1`;
  const eventRes = await client.query(eventSql, [eventId]);
  const event = eventRes.rows[0] || null;
  if (!event) {
    return { event: null, revision: null, revisionPlayers: [] };
  }
  if (!event.active_revision_id) {
    return { event, revision: null, revisionPlayers: [] };
  }
  const revRes = await client.query(
    `SELECT * FROM pack_event_revisions WHERE id = $1 AND event_id = $2 LIMIT 1`,
    [event.active_revision_id, event.id]
  );
  const revision = revRes.rows[0] || null;
  if (!revision) {
    return { event, revision: null, revisionPlayers: [] };
  }
  const playersRes = await client.query(
    `
      SELECT *
      FROM pack_event_revision_players
      WHERE revision_id = $1
      ORDER BY pool ASC, ovr DESC, player_id ASC
    `,
    [revision.id]
  );
  return {
    event,
    revision,
    revisionPlayers: dedupeRevisionPlayerRows(playersRes.rows || [])
  };
}

function buildEnginePoolsAndBreakdown(revision, revisionPlayers) {
  const playersForBreakdown = revisionPlayers.map((row) => ({
    playerId: row.player_id,
    pool: row.pool,
    ovr: Number(row.ovr),
    position: row.position || '',
    weightPpm: Number(row.weight_ppm)
  }));

  const breakdown = computePoolOddsBreakdown({
    probAPpm: Number(revision.prob_a_ppm),
    probBPpm: Number(revision.prob_b_ppm),
    probCPpm: Number(revision.prob_c_ppm),
    guaranteeA: Number(revision.guarantee_a),
    guaranteeB: Number(revision.guarantee_b),
    players: playersForBreakdown
  });

  const oddsByKey = new Map();
  for (const p of breakdown.players) {
    oddsByKey.set(`${p.pool}:${p.playerId}`, p);
  }

  const pools = { A: [], B: [], C: [] };
  const rowByPlayerId = new Map();

  for (const row of revisionPlayers) {
    rowByPlayerId.set(row.player_id, row);
    const playerOdds = oddsByKey.get(`${row.pool}:${row.player_id}`);
    pools[row.pool].push({
      playerId: row.player_id,
      ovr: Number(row.ovr),
      position: row.position || '',
      weightPpm: Number(row.weight_ppm),
      baseOddsPpm: playerOdds ? playerOdds.baseOddsPpm : undefined,
      effectiveOddsPpm: playerOdds ? playerOdds.effectiveOddsPpm : undefined
    });
  }

  return {
    breakdown,
    pools,
    rowByPlayerId,
    revisionForEngine: {
      guaranteeA: Number(revision.guarantee_a),
      guaranteeB: Number(revision.guarantee_b),
      probAPpm: Number(revision.prob_a_ppm),
      probBPpm: Number(revision.prob_b_ppm),
      probCPpm: Number(revision.prob_c_ppm),
      effectiveProbAPpm: Number(revision.effective_prob_a_ppm),
      effectiveProbBPpm: Number(revision.effective_prob_b_ppm),
      effectiveProbCPpm: Number(revision.effective_prob_c_ppm),
      tradableChancePpm: Number(revision.tradable_chance_ppm),
      bonusCoins: Number(revision.bonus_coins || 0),
      pools
    }
  };
}

function updateLuckSnapshotCandidates(wallet, snapshot, ovr, baseOddsPpm) {
  let bestOvr = Number(wallet.best_ovr) || 0;
  let bestOvrSnapshot = wallet.best_ovr_snapshot || null;
  if (ovr > bestOvr) {
    bestOvr = ovr;
    bestOvrSnapshot = snapshot;
  }

  let rarestBaseOddsPpm = wallet.rarest_base_odds_ppm === null || wallet.rarest_base_odds_ppm === undefined
    ? null
    : Number(wallet.rarest_base_odds_ppm);
  let rarestPullSnapshot = wallet.rarest_pull_snapshot || null;
  if (baseOddsPpm !== null && baseOddsPpm !== undefined && Number.isInteger(baseOddsPpm)) {
    if (rarestBaseOddsPpm === null || baseOddsPpm < rarestBaseOddsPpm) {
      rarestBaseOddsPpm = baseOddsPpm;
      rarestPullSnapshot = snapshot;
    }
  }

  return { bestOvr, bestOvrSnapshot, rarestBaseOddsPpm, rarestPullSnapshot };
}

function parseOptionalManualWeightPpm(entry, pool) {
  const raw = entry?.weightPpm ?? entry?.weight_ppm;
  if (raw === undefined || raw === null || raw === '') {
    return null;
  }
  let parsed = NaN;
  if (typeof raw === 'number') {
    parsed = raw;
  } else if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    parsed = Number(raw.trim());
  }
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new PackOpenerError(
      400,
      'INVALID_WEIGHT',
      `Manual weightPpm for card ${entry?.playerId || '(unknown)'} in Pool ${pool} must be a positive integer.`
    );
  }
  return parsed;
}

function validateAndPrepareRevisionPayload(payload = {}) {
  const probAPpm = Number(payload.probAPpm ?? payload.prob_a_ppm ?? 15_000);
  const probBPpm = Number(payload.probBPpm ?? payload.prob_b_ppm ?? 180_000);
  const probCPpm = payload.probCPpm !== undefined || payload.prob_c_ppm !== undefined
    ? Number(payload.probCPpm ?? payload.prob_c_ppm)
    : PPM_SCALE - probAPpm - probBPpm;

  for (const [name, value] of [['probAPpm', probAPpm], ['probBPpm', probBPpm], ['probCPpm', probCPpm]]) {
    if (!Number.isSafeInteger(value) || value < 0 || value > PPM_SCALE) {
      throw new PackOpenerError(400, 'INVALID_PROBABILITIES', `${name} must be an integer between 0 and ${PPM_SCALE}.`);
    }
  }
  if (probAPpm + probBPpm + probCPpm !== PPM_SCALE) {
    throw new PackOpenerError(400, 'INVALID_PROBABILITIES', `Pool probabilities must sum to ${PPM_SCALE}.`);
  }

  const guaranteeA = Number(payload.guaranteeA ?? payload.guarantee_a ?? 70);
  const guaranteeB = Number(payload.guaranteeB ?? payload.guarantee_b ?? 10);
  if (!Number.isSafeInteger(guaranteeA) || guaranteeA < 1 || guaranteeA > MAX_GUARANTEE) {
    throw new PackOpenerError(400, 'INVALID_GUARANTEE', `guaranteeA must be an integer between 1 and ${MAX_GUARANTEE}.`);
  }
  if (!Number.isSafeInteger(guaranteeB) || guaranteeB < 1 || guaranteeB > MAX_GUARANTEE) {
    throw new PackOpenerError(400, 'INVALID_GUARANTEE', `guaranteeB must be an integer between 1 and ${MAX_GUARANTEE}.`);
  }
  if (guaranteeB > guaranteeA) {
    throw new PackOpenerError(400, 'INVALID_GUARANTEE', 'guaranteeB must be less than or equal to guaranteeA.');
  }

  const ovrDecayA = Number(payload.ovrDecayA ?? payload.ovr_decay_a ?? 0.5);
  const ovrDecayB = Number(payload.ovrDecayB ?? payload.ovr_decay_b ?? 0.5);
  const ovrDecayC = Number(payload.ovrDecayC ?? payload.ovr_decay_c ?? 0.5);
  for (const [name, value] of [['ovrDecayA', ovrDecayA], ['ovrDecayB', ovrDecayB], ['ovrDecayC', ovrDecayC]]) {
    if (!Number.isFinite(value) || value <= 0 || value >= 1) {
      throw new PackOpenerError(400, 'INVALID_DECAY', `${name} must be strictly between 0 and 1.`);
    }
  }

  const tradableChancePpm = Number(payload.tradableChancePpm ?? payload.tradable_chance_ppm ?? 0);
  if (!Number.isSafeInteger(tradableChancePpm) || tradableChancePpm < 0 || tradableChancePpm > PPM_SCALE) {
    throw new PackOpenerError(400, 'INVALID_TRADABLE_CHANCE', `tradableChancePpm must be between 0 and ${PPM_SCALE}.`);
  }

  const bonusCoins = Number(payload.bonusCoins ?? payload.bonus_coins ?? 0);
  if (!Number.isSafeInteger(bonusCoins) || bonusCoins < 0) {
    throw new PackOpenerError(400, 'INVALID_BONUS_COINS', 'bonusCoins must be a non-negative integer.');
  }

  const rawAssignments = payload.poolAssignments && typeof payload.poolAssignments === 'object'
    ? {
        A: Array.isArray(payload.poolAssignments.A) ? payload.poolAssignments.A : [],
        B: Array.isArray(payload.poolAssignments.B) ? payload.poolAssignments.B : [],
        C: Array.isArray(payload.poolAssignments.C) ? payload.poolAssignments.C : []
      }
    : { A: [], B: [], C: [] };

  if (!payload.poolAssignments && Array.isArray(payload.players)) {
    for (const p of payload.players) {
      const pool = String(p?.pool || '').trim().toUpperCase();
      if (pool === 'A' || pool === 'B' || pool === 'C') {
        rawAssignments[pool].push(p);
      } else {
        throw new PackOpenerError(400, 'INVALID_POOL', `Invalid player pool: ${pool || '(empty)'}.`);
      }
    }
  }

  for (const pool of ['A', 'B', 'C']) {
    if (rawAssignments[pool].length === 0) {
      throw new PackOpenerError(400, 'EMPTY_POOL', `Pool ${pool} must contain at least one player.`);
    }
  }

  const dupes = detectCmsDuplicateCards({
    poolAssignments: {
      A: rawAssignments.A.map((p) => buildCardSnapshot(p).playerId),
      B: rawAssignments.B.map((p) => buildCardSnapshot(p).playerId),
      C: rawAssignments.C.map((p) => buildCardSnapshot(p).playerId)
    }
  });
  if (dupes.hasBlockingError) {
    throw new PackOpenerError(400, 'DUPLICATE_CARDS', 'Duplicate player cards found within or across pools.', dupes);
  }

  const dedupedAssignments = dedupePoolAssignmentsByIdentity(rawAssignments);
  for (const pool of ['A', 'B', 'C']) {
    if (dedupedAssignments[pool].length === 0) {
      throw new PackOpenerError(400, 'EMPTY_POOL', `Pool ${pool} must contain at least one unique player.`);
    }
  }

  const decayByPool = { A: ovrDecayA, B: ovrDecayB, C: ovrDecayC };
  const preparedPlayers = [];
  let explicitMaxOvrFound = false;

  for (const pool of ['A', 'B', 'C']) {
    const snapshots = dedupedAssignments[pool].map((entry) => {
      const snap = buildCardSnapshot(entry);
      if (!snap.playerId || !(snap.ovr > 0) || !snap.cardBackground || !snap.playerImage) {
        throw new PackOpenerError(
          400,
          'MISSING_ARTWORK',
          `Card ${snap.playerId || '(unknown)'} in Pool ${pool} is missing valid artwork or OVR.`
        );
      }
      const isMaxOvr = Boolean(entry?.isMaxOvr ?? entry?.is_max_ovr ?? false);
      if (isMaxOvr) explicitMaxOvrFound = true;
      const manualWeightPpm = parseOptionalManualWeightPpm(entry, pool);
      return { snapshot: snap, isMaxOvr, manualWeightPpm };
    });

    const hasManualOverride = snapshots.some((item) => item.manualWeightPpm !== null);
    const weights = computeOvrWeightsPpm(
      snapshots.map((item) => ({ playerId: item.snapshot.playerId, ovr: item.snapshot.ovr })),
      decayByPool[pool]
    );
    const weightById = new Map(weights.map((w) => [String(w.playerId), w.weightPpm]));

    let resolvedWeights = null;
    if (hasManualOverride) {
      try {
        resolvedWeights = normalizeRelativeWeightsToPpm(
          snapshots.map((item) => ({
            playerId: item.snapshot.playerId,
            ovr: item.snapshot.ovr,
            rawWeight: item.manualWeightPpm !== null
              ? item.manualWeightPpm
              : weightById.get(item.snapshot.playerId)
          }))
        );
      } catch (err) {
        if (err instanceof RangeError || err instanceof TypeError) {
          throw new PackOpenerError(400, 'INVALID_WEIGHT', err.message);
        }
        throw err;
      }
    }

    for (let i = 0; i < snapshots.length; i += 1) {
      const item = snapshots[i];
      preparedPlayers.push({
        playerId: item.snapshot.playerId,
        pool,
        ovr: item.snapshot.ovr,
        position: item.snapshot.position || '',
        isMaxOvr: item.isMaxOvr,
        weightPpm: resolvedWeights ? resolvedWeights[i] : weightById.get(item.snapshot.playerId),
        cardSnapshot: item.snapshot
      });
    }
  }

  // If no card was explicitly flagged as Max OVR, flag the top OVR card(s) in Pool A.
  if (!explicitMaxOvrFound) {
    const maxPoolAOvr = preparedPlayers
      .filter((p) => p.pool === 'A')
      .reduce((max, p) => Math.max(max, p.ovr), 0);
    for (const p of preparedPlayers) {
      if (p.pool === 'A' && p.ovr === maxPoolAOvr) {
        p.isMaxOvr = true;
      }
    }
  }

  const effective = solveEffectivePoolRates({
    probAPpm,
    probBPpm,
    guaranteeA,
    guaranteeB
  });

  return {
    probAPpm,
    probBPpm,
    probCPpm,
    guaranteeA,
    guaranteeB,
    ovrDecayA,
    ovrDecayB,
    ovrDecayC,
    tradableChancePpm,
    bonusCoins,
    effectiveProbAPpm: effective.poolAPpm,
    effectiveProbBPpm: effective.poolBPpm,
    effectiveProbCPpm: effective.poolCPpm,
    players: preparedPlayers
  };
}

/**
 * Lock ordering invariant for every user transaction:
 *   1. INSERT pack_user_wallets ... ON CONFLICT (user_id) DO NOTHING
 *   2. SELECT ... FROM pack_user_wallets WHERE user_id = $1 FOR UPDATE
 *   3. Apply one-time welcome grant (unless skipped for guest import), daily +70 UTC grant,
 *      and UTC midnight Extra Time counter resets.
 */
export async function lockAndRefreshWallet(client, userId, now = new Date(), options = {}) {
  const safeUserId = requireNonEmptyString(userId, 'INVALID_USER_ID', 'userId is required.');
  const nowDate = normalizeNowDate(now);
  const skipWelcomeGrant = Boolean(options.skipWelcomeGrant);

  await client.query(
    `
      INSERT INTO pack_user_wallets (
        user_id,
        daily_grant,
        max_vouchers,
        welcome_bonus_claimed,
        vouchers_remaining,
        last_grant_date_utc,
        pick_reset_date_utc,
        top50_used_today,
        top100_used_today
      )
      VALUES ($1, $2, $3, FALSE, 0, NULL, NULL, 0, 0)
      ON CONFLICT (user_id) DO NOTHING
    `,
    [safeUserId, DAILY_VOUCHER_GRANT, MAX_VOUCHERS]
  );

  const lockResult = await client.query(
    `
      SELECT ${WALLET_SELECT_COLUMNS}
      FROM pack_user_wallets
      WHERE user_id = $1
      FOR UPDATE
    `,
    [safeUserId]
  );

  const row = lockResult.rows[0];
  if (!row) {
    throw new PackOpenerError(500, 'WALLET_LOCK_FAILED', 'Unable to lock user wallet.');
  }

  let nextWelcomeClaimed = Boolean(row.welcome_bonus_claimed);
  let nextVouchers = Number(row.vouchers_remaining);
  let nextLastGrantDate = toDateOnlyString(row.last_grant_date_utc);
  const currentPickResetDate = toDateOnlyString(row.pick_reset_date_utc);
  const currentTop50Used = Number(row.top50_used_today) || 0;
  const currentTop100Used = Number(row.top100_used_today) || 0;

  if (!nextWelcomeClaimed && !skipWelcomeGrant) {
    const initial = computeInitialRegisteredWallet({ now: nowDate });
    nextWelcomeClaimed = initial.welcomeBonusClaimed;
    nextVouchers = initial.vouchersRemaining;
    nextLastGrantDate = initial.lastGrantDateUtc;
  } else if (nextWelcomeClaimed) {
    const grant = applyDailyGrant({
      vouchersRemaining: nextVouchers,
      lastGrantDateUtc: nextLastGrantDate,
      now: nowDate,
      dailyGrant: Number(row.daily_grant) || DAILY_VOUCHER_GRANT,
      maxVouchers: Number(row.max_vouchers) || MAX_VOUCHERS
    });
    nextVouchers = grant.vouchersRemaining;
    nextLastGrantDate = grant.lastGrantDateUtc;
  }

  const pickReset = applyExtraTimeDailyReset({
    pickResetDateUtc: currentPickResetDate,
    top50UsedToday: currentTop50Used,
    top100UsedToday: currentTop100Used,
    now: nowDate
  });

  const changed = (
    nextWelcomeClaimed !== Boolean(row.welcome_bonus_claimed)
    || nextVouchers !== Number(row.vouchers_remaining)
    || nextLastGrantDate !== toDateOnlyString(row.last_grant_date_utc)
    || pickReset.pickResetDateUtc !== currentPickResetDate
    || pickReset.top50UsedToday !== currentTop50Used
    || pickReset.top100UsedToday !== currentTop100Used
  );

  if (!changed) {
    return row;
  }

  const updated = await client.query(
    `
      UPDATE pack_user_wallets
      SET
        welcome_bonus_claimed = $1,
        vouchers_remaining = $2,
        last_grant_date_utc = $3,
        pick_reset_date_utc = $4,
        top50_used_today = $5,
        top100_used_today = $6
      WHERE user_id = $7
      RETURNING ${WALLET_SELECT_COLUMNS}
    `,
    [
      nextWelcomeClaimed,
      nextVouchers,
      nextLastGrantDate,
      pickReset.pickResetDateUtc,
      pickReset.top50UsedToday,
      pickReset.top100UsedToday,
      safeUserId
    ]
  );

  return updated.rows[0] || {
    ...row,
    welcome_bonus_claimed: nextWelcomeClaimed,
    vouchers_remaining: nextVouchers,
    last_grant_date_utc: nextLastGrantDate,
    pick_reset_date_utc: pickReset.pickResetDateUtc,
    top50_used_today: pickReset.top50UsedToday,
    top100_used_today: pickReset.top100UsedToday
  };
}

// ---------------------------------------------------------------------------
// Public read operations
// ---------------------------------------------------------------------------

export async function listPublicPackEvents({ view = 'latest', now } = {}, options = {}) {
  const normalizedView = String(view || 'latest').trim().toLowerCase();
  if (!PUBLIC_VIEWS.has(normalizedView)) {
    throw new PackOpenerError(400, 'INVALID_VIEW', 'view must be latest, upcoming, old, or all.');
  }

  const nowDate = normalizeNowDate(now);
  const nowIso = nowDate.toISOString();
  const runQuery = resolveQuery(options);

  let whereClause = `pe.status <> 'draft'`;
  let params = [];
  if (normalizedView === 'latest') {
    whereClause = `pe.status IN ('active', 'paused') AND (pe.start_at IS NULL OR pe.start_at <= $1) AND (pe.expires_at IS NULL OR pe.expires_at > $1)`;
    params = [nowIso];
  } else if (normalizedView === 'upcoming') {
    whereClause = `pe.status = 'upcoming' OR (pe.status IN ('active', 'paused') AND pe.start_at > $1)`;
    params = [nowIso];
  } else if (normalizedView === 'old') {
    whereClause = `pe.status = 'archived' OR (pe.status IN ('active', 'paused') AND pe.expires_at IS NOT NULL AND pe.expires_at <= $1)`;
    params = [nowIso];
  }

  const result = await runQuery(
    `
      SELECT
        pe.*,
        per.revision_number,
        per.prob_a_ppm,
        per.prob_b_ppm,
        per.prob_c_ppm,
        per.effective_prob_a_ppm,
        per.effective_prob_b_ppm,
        per.effective_prob_c_ppm,
        per.guarantee_a,
        per.guarantee_b,
        per.tradable_chance_ppm,
        per.bonus_coins,
        COALESCE(counts.count_a, 0)::int AS count_a,
        COALESCE(counts.count_b, 0)::int AS count_b,
        COALESCE(counts.count_c, 0)::int AS count_c,
        COALESCE(counts.max_ovr_count, 0)::int AS max_ovr_count
      FROM pack_events pe
      LEFT JOIN pack_event_revisions per ON per.id = pe.active_revision_id
      LEFT JOIN (
        SELECT
          revision_id,
          COUNT(DISTINCT CASE WHEN pool = 'A' THEN ${CARD_IDENTITY_SQL_EXPR} END)::int AS count_a,
          COUNT(DISTINCT CASE WHEN pool = 'B' THEN ${CARD_IDENTITY_SQL_EXPR} END)::int AS count_b,
          COUNT(DISTINCT CASE WHEN pool = 'C' THEN ${CARD_IDENTITY_SQL_EXPR} END)::int AS count_c,
          COUNT(DISTINCT CASE WHEN is_max_ovr = TRUE THEN ${CARD_IDENTITY_SQL_EXPR} END)::int AS max_ovr_count
        FROM pack_event_revision_players
        GROUP BY revision_id
      ) counts ON counts.revision_id = pe.active_revision_id
      WHERE ${whereClause}
      ORDER BY pe.sort_priority DESC, pe.start_at DESC NULLS LAST, pe.created_at DESC
    `,
    params
  );

  return {
    events: (result.rows || []).map(formatEventSummaryRow),
    serverNowUtc: nowIso,
    nextGrantAtUtc: getNextUtcResetIso(nowDate)
  };
}

export async function getPublicPackEventBySlug(slug, options = {}) {
  const safeSlug = requireNonEmptyString(slug, 'INVALID_SLUG', 'Event slug is required.').toLowerCase();
  const nowDate = normalizeNowDate(options.now);
  const runQuery = resolveQuery(options);

  const eventRes = await runQuery(
    `SELECT * FROM pack_events WHERE slug = $1 AND status <> 'draft' LIMIT 1`,
    [safeSlug]
  );
  const event = eventRes.rows[0] || null;
  if (!event) {
    return null;
  }

  let revision = null;
  let players = [];
  let odds = null;

  if (event.active_revision_id) {
    const revRes = await runQuery(
      `SELECT * FROM pack_event_revisions WHERE id = $1 AND event_id = $2 LIMIT 1`,
      [event.active_revision_id, event.id]
    );
    revision = revRes.rows[0] || null;
    if (revision) {
      const playersRes = await runQuery(
        `
          SELECT *
          FROM pack_event_revision_players
          WHERE revision_id = $1
          ORDER BY pool ASC, ovr DESC, player_id ASC
        `,
        [revision.id]
      );
      const revPlayers = dedupeRevisionPlayerRows(playersRes.rows || []);
      players = revPlayers.map(formatRevisionPlayerRow);
      if (revPlayers.length > 0) {
        const hasAllPools = ['A', 'B', 'C'].every((p) => revPlayers.some((r) => r.pool === p));
        if (hasAllPools) {
          odds = buildEnginePoolsAndBreakdown(revision, revPlayers).breakdown;
        }
      }
    }
  }

  if (players.length > 0 && shouldResolveEntityNames(options)) {
    players = await enrichRecordsWithCardSnapshot(players, { maxWaitMs: 3000, ...options });
  }

  return {
    event: formatEventSummaryRow(event),
    revision: revision ? formatRevisionRow(revision) : null,
    players,
    odds,
    serverNowUtc: nowDate.toISOString(),
    nextGrantAtUtc: getNextUtcResetIso(nowDate)
  };
}

export async function getActiveExtraTimePools(options = {}) {
  const nowDate = normalizeNowDate(options.now);
  const runQuery = resolveQuery(options);

  const revRes = await runQuery(
    `SELECT * FROM extra_time_pool_revisions WHERE is_active = TRUE ORDER BY pool_size ASC`,
    []
  );

  const pools = [];
  for (const rev of revRes.rows || []) {
    const playersRes = await runQuery(
      `
        SELECT *
        FROM extra_time_pool_revision_players
        WHERE pool_revision_id = $1
        ORDER BY ovr DESC, rank_order ASC
      `,
      [rev.id]
    );
    const rows = dedupeRevisionPlayerRows(playersRes.rows || []);
    const totalWeight = rows.reduce((sum, r) => sum + Number(r.weight_ppm), 0);
    pools.push({
      id: rev.id,
      poolType: rev.pool_type,
      revisionNumber: Number(rev.revision_number),
      poolSize: Number(rev.pool_size),
      costVouchers: Number(rev.cost_vouchers),
      dailyLimit: Number(rev.daily_limit),
      ovrDecay: Number(rev.ovr_decay),
      publishedAt: toIsoString(rev.published_at),
      players: rows.map((r) => {
        const rate = totalWeight > 0 ? Number(r.weight_ppm) / totalWeight : 0;
        return {
          playerId: r.player_id,
          rankOrder: Number(r.rank_order),
          ovr: Number(r.ovr),
          position: r.position || '',
          weightPpm: Number(r.weight_ppm),
          oddsPpm: Math.round(rate * PPM_SCALE),
          oddsPct: rate * 100,
          oneIn: rate > 0 ? Math.round(1 / rate) : null,
          cardSnapshot: r.card_snapshot_json
        };
      })
    });
  }

  if (shouldResolveEntityNames(options)) {
    for (const pool of pools) {
      if (Array.isArray(pool.players) && pool.players.length > 0) {
        pool.players = await enrichRecordsWithCardSnapshot(pool.players, { maxWaitMs: 3000, ...options });
      }
    }
  }

  return {
    pools,
    serverNowUtc: nowDate.toISOString(),
    nextGrantAtUtc: getNextUtcResetIso(nowDate)
  };
}

// ---------------------------------------------------------------------------
// Authenticated user read operations
// ---------------------------------------------------------------------------

export async function getUserPackOpenerState(userId, now = new Date(), options = {}) {
  const safeUserId = requireNonEmptyString(userId, 'INVALID_USER_ID', 'userId is required.');
  const nowDate = normalizeNowDate(now);
  const runTx = resolveWithTransaction(options);

  const state = await runTx(async (client) => {
    const wallet = await lockAndRefreshWallet(client, safeUserId, nowDate);
    const pityRes = await client.query(
      `SELECT * FROM pack_user_pity WHERE user_id = $1`,
      [safeUserId]
    );
    const pendingRes = await client.query(
      `SELECT * FROM pack_pending_picks WHERE user_id = $1 AND claimed_at IS NULL`,
      [safeUserId]
    );
    const invRes = await client.query(
      `
        SELECT *
        FROM pack_inventory_items
        WHERE user_id = $1 AND deleted_at IS NULL
        ORDER BY created_at DESC, id ASC
      `,
      [safeUserId]
    );

    const pityByGroup = {};
    for (const row of pityRes.rows || []) {
      pityByGroup[row.pity_group_id] = {
        pityGroupId: row.pity_group_id,
        pityALeft: Number(row.pity_a_left),
        pityBLeft: Number(row.pity_b_left),
        pullsSinceLastA: Number(row.pulls_since_last_a),
        totalGroupPulls: Number(row.total_group_pulls)
      };
    }

    const inventory = (invRes.rows || []).map(formatInventoryRow);
    const isUnlimited = await isUnlimitedVoucherUser(client, safeUserId);
    return {
      wallet: formatWallet(wallet, nowDate, isUnlimited),
      stats: formatLuckStats(wallet),
      pityByGroup,
      pendingPicks: (pendingRes.rows || []).map(formatPendingPickRow),
      inventory,
      activeInventoryCount: inventory.length,
      maxInventoryItems: MAX_INVENTORY_ITEMS,
      serverNowUtc: nowDate.toISOString(),
      nextGrantAtUtc: getNextUtcResetIso(nowDate)
    };
  });

  if (shouldResolveEntityNames(options)) {
    const readOpts = { maxWaitMs: 3000, ...options };
    state.inventory = await enrichRecordsWithCardSnapshot(state.inventory, readOpts);
    if (Array.isArray(state.pendingPicks) && state.pendingPicks.length > 0) {
      for (const pick of state.pendingPicks) {
        if (Array.isArray(pick.choices) && pick.choices.length > 0) {
          pick.choices = await enrichRecordsWithCardSnapshot(pick.choices, readOpts);
        }
      }
    }
  }

  return state;
}

export async function getUserPackPullHistory(userId, { limit = 50, cursor = null } = {}, options = {}) {
  const safeUserId = requireNonEmptyString(userId, 'INVALID_USER_ID', 'userId is required.');
  const safeLimit = Number.isSafeInteger(Number(limit))
    ? Math.min(100, Math.max(1, Number(limit)))
    : 50;
  const runQuery = resolveQuery(options);

  let result;
  if (cursor) {
    const decoded = decodeHistoryCursor(cursor);
    result = await runQuery(
      `
        SELECT *, created_at::text AS cursor_created_at
        FROM pack_pull_history
        WHERE user_id = $1
          AND (created_at < $2::timestamptz OR (created_at = $2::timestamptz AND id < $3))
        ORDER BY created_at DESC, id DESC
        LIMIT $4
      `,
      [safeUserId, decoded.createdAt, decoded.id, safeLimit + 1]
    );
  } else {
    result = await runQuery(
      `
        SELECT *, created_at::text AS cursor_created_at
        FROM pack_pull_history
        WHERE user_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT $2
      `,
      [safeUserId, safeLimit + 1]
    );
  }

  const rows = result.rows || [];
  const hasMore = rows.length > safeLimit;
  const pageRows = hasMore ? rows.slice(0, safeLimit) : rows;
  const nextCursor = hasMore ? encodeHistoryCursor(pageRows[pageRows.length - 1]) : null;

  const items = pageRows.map((row) => ({
    id: row.id,
    eventId: row.event_id || null,
    eventRevisionId: row.event_revision_id || null,
    poolRevisionId: row.pool_revision_id || null,
    batchId: row.batch_id || null,
    slotIndex: Number(row.slot_index),
    playerId: row.player_id,
    pool: row.pool,
    ovr: Number(row.ovr),
    isTradable: Boolean(row.is_tradable),
    triggerReason: row.trigger_reason,
    isDuplicate: Boolean(row.is_duplicate),
    baseOddsPpm: row.base_odds_ppm === null || row.base_odds_ppm === undefined ? null : Number(row.base_odds_ppm),
    effectiveOddsPpm: row.effective_odds_ppm === null || row.effective_odds_ppm === undefined ? null : Number(row.effective_odds_ppm),
    acquiredVia: row.acquired_via,
    cardSnapshot: row.card_snapshot_json,
    createdAt: toIsoString(row.created_at)
  }));

  return {
    items: shouldResolveEntityNames(options)
      ? await enrichRecordsWithCardSnapshot(items, { maxWaitMs: 3000, ...options })
      : items,
    nextCursor
  };
}

// ---------------------------------------------------------------------------
// Authenticated user mutating operations
// ---------------------------------------------------------------------------

export async function openDraftPacks(
  { userId, eventId, count, idempotencyKey, now } = {},
  options = {}
) {
  const safeUserId = requireNonEmptyString(userId, 'INVALID_USER_ID', 'userId is required.');
  const safeEventId = requireNonEmptyString(eventId, 'INVALID_EVENT_ID', 'eventId is required.');
  const safeKey = requireNonEmptyString(idempotencyKey, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required.');
  if (count !== 1 && count !== 10) {
    throw new PackOpenerError(400, 'INVALID_COUNT', 'count must be 1 or 10.');
  }
  const nowDate = normalizeNowDate(now);
  const randFloat = options.randFloat || createCryptoRandFloat();
  const requestHash = computeRequestHash({ action: 'open_draft_packs', eventId: safeEventId, count });
  const runTx = resolveWithTransaction(options);

  const result = await runTx(async (client) => {
    const wallet = await lockAndRefreshWallet(client, safeUserId, nowDate);
    const idem = await checkIdempotencyKey(client, { userId: safeUserId, key: safeKey, requestHash });
    if (idem.conflict) {
      throw new PackOpenerError(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'Idempotency key was already used with a different request payload.'
      );
    }
    if (idem.hit) {
      return idem.responseJson;
    }

    // Acquire FOR SHARE on pack_events (after wallet FOR UPDATE) so concurrent
    // publishNewPackEventRevision (pack_events FOR UPDATE) cannot interleave pity clamps/resets.
    const { event, revision, revisionPlayers } = await loadEventAndActiveRevision(
      client,
      safeEventId,
      { lockEventShare: true }
    );
    assertEventIsOpenable(event, nowDate);
    if (!revision || revisionPlayers.length === 0) {
      throw new PackOpenerError(409, 'EVENT_NOT_READY', 'This pack event has no published player pools.');
    }

    const activeCount = await countActiveInventory(client, safeUserId);
    if (activeCount + count > MAX_INVENTORY_ITEMS) {
      throw new PackOpenerError(
        409,
        'INVENTORY_FULL',
        `Inventory limit reached (${activeCount}/${MAX_INVENTORY_ITEMS}). Delete cards before opening more packs.`
      );
    }

    const isUnlimited = await isUnlimitedVoucherUser(client, safeUserId);
    if (!isUnlimited && Number(wallet.vouchers_remaining) < count) {
      throw new PackOpenerError(409, 'INSUFFICIENT_VOUCHERS', 'Not enough vouchers remaining.');
    }

    const pityRes = await client.query(
      `SELECT * FROM pack_user_pity WHERE user_id = $1 AND pity_group_id = $2 LIMIT 1`,
      [safeUserId, event.pity_group_id]
    );
    const pityRow = pityRes.rows[0] || null;
    const guaranteeA = Number(revision.guarantee_a);
    const guaranteeB = Number(revision.guarantee_b);
    const startPityA = pityRow ? Math.min(Math.max(1, Number(pityRow.pity_a_left)), guaranteeA) : guaranteeA;
    const startPityB = pityRow ? Math.min(Math.max(1, Number(pityRow.pity_b_left)), guaranteeB) : guaranteeB;
    let pullsSinceLastA = pityRow ? Number(pityRow.pulls_since_last_a) || 0 : 0;
    let totalGroupPulls = pityRow ? Number(pityRow.total_group_pulls) || 0 : 0;

    const { revisionForEngine, rowByPlayerId } = buildEnginePoolsAndBreakdown(revision, revisionPlayers);
    const opening = resolvePackOpening({
      revision: revisionForEngine,
      pity: { a: startPityA, b: startPityB },
      count,
      randFloat
    });

    const batchId = randomUUID();
    const acquiredVia = count === 10 ? 'draft_10x' : 'draft_1x';
    const sourceLabel = formatCardSourceLabel({
      acquiredVia,
      eventName: event.name,
      draftLetter: event.draft_letter
    });

    const seenInBatch = new Set();
    let poolAHitsDelta = 0;
    let poolBHitsDelta = 0;
    let poolCHitsDelta = 0;
    let duplicateDelta = 0;
    let sumPullsToADelta = 0;
    let aCyclesDelta = 0;
    let luckState = {
      bestOvr: Number(wallet.best_ovr) || 0,
      bestOvrSnapshot: wallet.best_ovr_snapshot || null,
      rarestBaseOddsPpm: wallet.rarest_base_odds_ppm === null || wallet.rarest_base_odds_ppm === undefined
        ? null
        : Number(wallet.rarest_base_odds_ppm),
      rarestPullSnapshot: wallet.rarest_pull_snapshot || null
    };

    const inventoryItems = [];
    const enrichedPulls = [];

    for (const pull of opening.pulls) {
      const playerIdStr = String(pull.playerId);
      const revRow = rowByPlayerId.get(playerIdStr);
      const cardSnapshot = revRow?.card_snapshot_json || null;

      // Check historical duplicate BEFORE inserting this pull into pack_pull_history.
      const isDuplicate = seenInBatch.has(playerIdStr)
        ? true
        : await checkHistoricalDuplicate(client, safeUserId, playerIdStr);
      seenInBatch.add(playerIdStr);

      if (isDuplicate) duplicateDelta += 1;
      if (pull.pool === 'A') poolAHitsDelta += 1;
      else if (pull.pool === 'B') poolBHitsDelta += 1;
      else if (pull.pool === 'C') poolCHitsDelta += 1;

      pullsSinceLastA += 1;
      totalGroupPulls += 1;
      if (pull.pool === 'A') {
        sumPullsToADelta += pullsSinceLastA;
        aCyclesDelta += 1;
        pullsSinceLastA = 0;
      }

      luckState = updateLuckSnapshotCandidates(
        {
          best_ovr: luckState.bestOvr,
          best_ovr_snapshot: luckState.bestOvrSnapshot,
          rarest_base_odds_ppm: luckState.rarestBaseOddsPpm,
          rarest_pull_snapshot: luckState.rarestPullSnapshot
        },
        cardSnapshot,
        Number(pull.ovr),
        pull.baseOddsPpm
      );

      const invRes = await client.query(
        `
          INSERT INTO pack_inventory_items (
            user_id,
            source_event_id,
            source_revision_id,
            source_label,
            player_id,
            pool,
            ovr,
            position,
            is_tradable,
            acquired_via,
            card_snapshot_json
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
          RETURNING *
        `,
        [
          safeUserId,
          event.id,
          revision.id,
          sourceLabel,
          playerIdStr,
          pull.pool,
          Number(pull.ovr),
          pull.position || '',
          Boolean(pull.isTradable),
          acquiredVia,
          JSON.stringify(cardSnapshot)
        ]
      );
      const savedItem = formatInventoryRow(invRes.rows[0]);
      inventoryItems.push(savedItem);

      await client.query(
        `
          INSERT INTO pack_pull_history (
            user_id,
            event_id,
            event_revision_id,
            pool_revision_id,
            batch_id,
            slot_index,
            player_id,
            pool,
            ovr,
            is_tradable,
            trigger_reason,
            is_duplicate,
            base_odds_ppm,
            effective_odds_ppm,
            acquired_via,
            card_snapshot_json
          )
          VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb)
        `,
        [
          safeUserId,
          event.id,
          revision.id,
          batchId,
          pull.slot,
          playerIdStr,
          pull.pool,
          Number(pull.ovr),
          Boolean(pull.isTradable),
          pull.triggerReason,
          isDuplicate,
          pull.baseOddsPpm,
          pull.effectiveOddsPpm,
          acquiredVia,
          JSON.stringify(cardSnapshot)
        ]
      );

      enrichedPulls.push({
        ...pull,
        isDuplicate,
        sourceLabel,
        inventoryItemId: savedItem.id,
        cardSnapshot
      });
    }

    let nextBest10xScore = wallet.best_10x_score === null || wallet.best_10x_score === undefined
      ? null
      : String(wallet.best_10x_score);
    let nextBest10xOpening = wallet.best_10x_opening_json || null;

    if (count === 10) {
      const candidateScore = scoreBest10xOpening(opening.pulls);
      const candidateOpening = {
        score: candidateScore,
        openedAt: nowDate.toISOString(),
        batchId,
        eventId: event.id,
        eventName: event.name,
        draftLetter: event.draft_letter,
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
      const currentBest = nextBest10xOpening
        ? { ...nextBest10xOpening, score: nextBest10xOpening.score ?? nextBest10xScore }
        : (nextBest10xScore !== null ? { score: nextBest10xScore } : null);

      if (compare10xOpenings(candidateOpening, currentBest)) {
        nextBest10xScore = String(candidateScore);
        nextBest10xOpening = candidateOpening;
      }
    }

    await client.query(
      `
        INSERT INTO pack_user_pity (
          user_id,
          pity_group_id,
          pity_a_left,
          pity_b_left,
          pulls_since_last_a,
          total_group_pulls
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (user_id, pity_group_id)
        DO UPDATE SET
          pity_a_left = EXCLUDED.pity_a_left,
          pity_b_left = EXCLUDED.pity_b_left,
          pulls_since_last_a = EXCLUDED.pulls_since_last_a,
          total_group_pulls = EXCLUDED.total_group_pulls
      `,
      [
        safeUserId,
        event.pity_group_id,
        opening.nextPity.a,
        opening.nextPity.b,
        pullsSinceLastA,
        totalGroupPulls
      ]
    );

    const nextVouchers = isUnlimited ? Number(wallet.max_vouchers) || MAX_VOUCHERS : Number(wallet.vouchers_remaining) - count;
    const updatedWalletRes = await client.query(
      `
        UPDATE pack_user_wallets
        SET
          vouchers_remaining = $1,
          total_pulls = total_pulls + $2,
          total_vouchers_spent = total_vouchers_spent + $3,
          pool_a_hits = pool_a_hits + $4,
          pool_b_hits = pool_b_hits + $5,
          pool_c_hits = pool_c_hits + $6,
          total_duplicates_received = total_duplicates_received + $7,
          best_ovr = $8,
          best_ovr_snapshot = $9::jsonb,
          rarest_base_odds_ppm = $10,
          rarest_pull_snapshot = $11::jsonb,
          best_10x_score = $12,
          best_10x_opening_json = $13::jsonb,
          sum_pulls_to_a = sum_pulls_to_a + $14,
          a_cycles_completed = a_cycles_completed + $15
        WHERE user_id = $16
        RETURNING ${WALLET_SELECT_COLUMNS}
      `,
      [
        nextVouchers,
        count,
        count,
        poolAHitsDelta,
        poolBHitsDelta,
        poolCHitsDelta,
        duplicateDelta,
        luckState.bestOvr,
        luckState.bestOvrSnapshot ? JSON.stringify(luckState.bestOvrSnapshot) : null,
        luckState.rarestBaseOddsPpm,
        luckState.rarestPullSnapshot ? JSON.stringify(luckState.rarestPullSnapshot) : null,
        nextBest10xScore,
        nextBest10xOpening ? JSON.stringify(nextBest10xOpening) : null,
        sumPullsToADelta,
        aCyclesDelta,
        safeUserId
      ]
    );
    const updatedWallet = updatedWalletRes.rows[0];

    const responseJson = {
      batchId,
      event: formatEventSummaryRow(event),
      revisionId: revision.id,
      count,
      walkoutIndex: opening.walkoutIndex,
      pulls: enrichedPulls,
      inventoryItems,
      nextPity: {
        pityGroupId: event.pity_group_id,
        pityALeft: opening.nextPity.a,
        pityBLeft: opening.nextPity.b,
        pullsSinceLastA,
        totalGroupPulls
      },
      wallet: formatWallet(updatedWallet, nowDate, isUnlimited),
      stats: formatLuckStats(updatedWallet),
      activeInventoryCount: activeCount + count,
      maxInventoryItems: MAX_INVENTORY_ITEMS,
      serverNowUtc: nowDate.toISOString(),
      nextGrantAtUtc: getNextUtcResetIso(nowDate)
    };

    await saveIdempotencyKey(client, {
      userId: safeUserId,
      key: safeKey,
      action: 'open_draft_packs',
      requestHash,
      responseJson
    });

    return responseJson;
  });

  if (result && shouldResolveEntityNames(options)) {
    const pulls = Array.isArray(result.pulls) ? await enrichRecordsWithCardSnapshot(result.pulls, options) : result.pulls;
    const inventoryItems = Array.isArray(result.inventoryItems)
      ? await enrichRecordsWithCardSnapshot(result.inventoryItems, options)
      : result.inventoryItems;
    return { ...result, pulls, inventoryItems };
  }
  return result;
}

export async function openExtraTimePick(
  { userId, poolType, idempotencyKey, now } = {},
  options = {}
) {
  const safeUserId = requireNonEmptyString(userId, 'INVALID_USER_ID', 'userId is required.');
  const safePoolType = String(poolType || '').trim().toLowerCase();
  if (safePoolType !== 'top50' && safePoolType !== 'top100') {
    throw new PackOpenerError(400, 'INVALID_POOL_TYPE', 'poolType must be top50 or top100.');
  }
  const safeKey = requireNonEmptyString(idempotencyKey, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required.');
  const nowDate = normalizeNowDate(now);
  const randFloat = options.randFloat || createCryptoRandFloat();
  const requestHash = computeRequestHash({ action: 'open_extra_time_pick', poolType: safePoolType });
  const runTx = resolveWithTransaction(options);

  const result = await runTx(async (client) => {
    const wallet = await lockAndRefreshWallet(client, safeUserId, nowDate);
    const idem = await checkIdempotencyKey(client, { userId: safeUserId, key: safeKey, requestHash });
    if (idem.conflict) {
      throw new PackOpenerError(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'Idempotency key was already used with a different request payload.'
      );
    }
    if (idem.hit) {
      return idem.responseJson;
    }

    const pendingRes = await client.query(
      `
        SELECT id
        FROM pack_pending_picks
        WHERE user_id = $1 AND pool_type = $2 AND claimed_at IS NULL
        LIMIT 1
      `,
      [safeUserId, safePoolType]
    );
    if (pendingRes.rows[0]) {
      throw new PackOpenerError(
        409,
        'PENDING_PICK_EXISTS',
        'Claim your existing pending Extra Time pick before opening another.'
      );
    }

    const revRes = await client.query(
      `
        SELECT *
        FROM extra_time_pool_revisions
        WHERE pool_type = $1 AND is_active = TRUE
        LIMIT 1
      `,
      [safePoolType]
    );
    const poolRev = revRes.rows[0];
    if (!poolRev) {
      throw new PackOpenerError(404, 'EXTRA_TIME_POOL_NOT_FOUND', `No active Extra Time ${safePoolType} pool found.`);
    }

    const isUnlimited = await isUnlimitedVoucherUser(client, safeUserId);
    const usedToday = safePoolType === 'top50'
      ? Number(wallet.top50_used_today) || 0
      : Number(wallet.top100_used_today) || 0;
    if (!isUnlimited && usedToday >= Number(poolRev.daily_limit)) {
      throw new PackOpenerError(
        409,
        'DAILY_LIMIT_REACHED',
        `Daily limit reached for Extra Time ${safePoolType}.`
      );
    }

    const cost = Number(poolRev.cost_vouchers);
    if (!isUnlimited && Number(wallet.vouchers_remaining) < cost) {
      throw new PackOpenerError(409, 'INSUFFICIENT_VOUCHERS', 'Not enough vouchers remaining.');
    }

    const playersRes = await client.query(
      `
        SELECT *
        FROM extra_time_pool_revision_players
        WHERE pool_revision_id = $1
        ORDER BY ovr DESC, rank_order ASC
      `,
      [poolRev.id]
    );
    const rows = dedupeRevisionPlayerRows(playersRes.rows || []);
    const totalWeight = rows.reduce((sum, r) => sum + Number(r.weight_ppm), 0);
    const candidates = rows.map((r) => ({
      playerId: r.player_id,
      ovr: Number(r.ovr),
      position: r.position || '',
      weightPpm: Number(r.weight_ppm),
      baseOddsPpm: totalWeight > 0 ? Math.round((Number(r.weight_ppm) / totalWeight) * PPM_SCALE) : 0,
      cardSnapshot: r.card_snapshot_json
    }));

    let choices;
    try {
      choices = sampleExtraTimeChoices({
        candidates,
        pickCount: EXTRA_TIME_CONFIG[safePoolType].pickCount,
        randFloat
      });
    } catch (err) {
      if (err?.code === 'INSUFFICIENT_CANDIDATES') {
        throw new PackOpenerError(409, 'INSUFFICIENT_CANDIDATES', err.message);
      }
      throw err;
    }

    const insertPickRes = await client.query(
      `
        INSERT INTO pack_pending_picks (
          user_id,
          pool_type,
          pool_revision_id,
          choices_json
        )
        VALUES ($1, $2, $3, $4::jsonb)
        RETURNING *
      `,
      [safeUserId, safePoolType, poolRev.id, JSON.stringify(choices)]
    );

    const nextVouchers = isUnlimited ? Number(wallet.max_vouchers) || MAX_VOUCHERS : Number(wallet.vouchers_remaining) - cost;
    const nextTop50Used = safePoolType === 'top50' ? usedToday + 1 : Number(wallet.top50_used_today) || 0;
    const nextTop100Used = safePoolType === 'top100' ? usedToday + 1 : Number(wallet.top100_used_today) || 0;
    const top50OpeningsDelta = safePoolType === 'top50' ? 1 : 0;
    const top100OpeningsDelta = safePoolType === 'top100' ? 1 : 0;

    const updatedWalletRes = await client.query(
      `
        UPDATE pack_user_wallets
        SET
          vouchers_remaining = $1,
          total_vouchers_spent = total_vouchers_spent + $2,
          top50_used_today = $3,
          top50_openings = top50_openings + $4,
          top100_used_today = $5,
          top100_openings = top100_openings + $6
        WHERE user_id = $7
        RETURNING ${WALLET_SELECT_COLUMNS}
      `,
      [
        nextVouchers,
        cost,
        nextTop50Used,
        top50OpeningsDelta,
        nextTop100Used,
        top100OpeningsDelta,
        safeUserId
      ]
    );
    const updatedWallet = updatedWalletRes.rows[0];

    const responseJson = {
      pendingPick: formatPendingPickRow(insertPickRes.rows[0]),
      wallet: formatWallet(updatedWallet, nowDate, isUnlimited),
      stats: formatLuckStats(updatedWallet),
      serverNowUtc: nowDate.toISOString(),
      nextGrantAtUtc: getNextUtcResetIso(nowDate)
    };

    await saveIdempotencyKey(client, {
      userId: safeUserId,
      key: safeKey,
      action: 'open_extra_time_pick',
      requestHash,
      responseJson
    });

    return responseJson;
  });

  if (result?.pendingPick?.choices && shouldResolveEntityNames(options)) {
    const choices = await enrichRecordsWithCardSnapshot(result.pendingPick.choices, options);
    return { ...result, pendingPick: { ...result.pendingPick, choices } };
  }
  return result;
}

export async function claimExtraTimePick(
  { userId, pendingPickId, playerId, idempotencyKey, now } = {},
  options = {}
) {
  const safeUserId = requireNonEmptyString(userId, 'INVALID_USER_ID', 'userId is required.');
  const safePickId = requireNonEmptyString(pendingPickId, 'INVALID_PENDING_PICK_ID', 'pendingPickId is required.');
  const safePlayerId = requireNonEmptyString(String(playerId ?? ''), 'INVALID_PLAYER_ID', 'playerId is required.');
  const safeKey = requireNonEmptyString(idempotencyKey, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required.');
  const nowDate = normalizeNowDate(now);
  const requestHash = computeRequestHash({
    action: 'claim_extra_time_pick',
    pendingPickId: safePickId,
    playerId: safePlayerId
  });
  const runTx = resolveWithTransaction(options);

  // Claiming an already-paid pending pick intentionally bypasses Draft pause checks.
  const result = await runTx(async (client) => {
    const wallet = await lockAndRefreshWallet(client, safeUserId, nowDate);
    const idem = await checkIdempotencyKey(client, { userId: safeUserId, key: safeKey, requestHash });
    if (idem.conflict) {
      throw new PackOpenerError(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'Idempotency key was already used with a different request payload.'
      );
    }
    if (idem.hit) {
      return idem.responseJson;
    }

    const activeCount = await countActiveInventory(client, safeUserId);
    if (activeCount + 1 > MAX_INVENTORY_ITEMS) {
      throw new PackOpenerError(
        409,
        'INVENTORY_FULL',
        `Inventory limit reached (${activeCount}/${MAX_INVENTORY_ITEMS}). Delete cards before claiming.`
      );
    }

    const pickRes = await client.query(
      `SELECT * FROM pack_pending_picks WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [safePickId, safeUserId]
    );
    const pick = pickRes.rows[0];
    if (!pick) {
      throw new PackOpenerError(404, 'PENDING_PICK_NOT_FOUND', 'Pending Extra Time pick was not found.');
    }
    if (pick.claimed_at !== null) {
      throw new PackOpenerError(409, 'PICK_ALREADY_CLAIMED', 'This Extra Time pick has already been claimed.');
    }

    const choices = Array.isArray(pick.choices_json) ? pick.choices_json : [];
    const chosen = choices.find((c) => String(c.playerId) === safePlayerId);
    if (!chosen) {
      throw new PackOpenerError(400, 'INVALID_PICK_CHOICE', 'Selected player is not in this pick.');
    }

    const isDuplicate = await checkHistoricalDuplicate(client, safeUserId, safePlayerId);
    const acquiredVia = pick.pool_type === 'top50' ? 'extra_time_top50' : 'extra_time_top100';
    const sourceLabel = formatCardSourceLabel({ acquiredVia });
    const cardSnapshot = chosen.cardSnapshot || null;
    const baseOddsPpm = Number.isInteger(chosen.baseOddsPpm) ? chosen.baseOddsPpm : null;

    const claimedPickRes = await client.query(
      `
        UPDATE pack_pending_picks
        SET claimed_player_id = $1, claimed_at = $2
        WHERE id = $3 AND user_id = $4
        RETURNING *
      `,
      [safePlayerId, nowDate.toISOString(), safePickId, safeUserId]
    );

    const invRes = await client.query(
      `
        INSERT INTO pack_inventory_items (
          user_id,
          source_event_id,
          source_revision_id,
          source_label,
          player_id,
          pool,
          ovr,
          position,
          is_tradable,
          acquired_via,
          card_snapshot_json
        )
        VALUES ($1, NULL, NULL, $2, $3, 'ET', $4, $5, FALSE, $6, $7::jsonb)
        RETURNING *
      `,
      [
        safeUserId,
        sourceLabel,
        safePlayerId,
        Number(chosen.ovr),
        chosen.position || '',
        acquiredVia,
        JSON.stringify(cardSnapshot)
      ]
    );

    await client.query(
      `
        INSERT INTO pack_pull_history (
          user_id,
          event_id,
          event_revision_id,
          pool_revision_id,
          batch_id,
          slot_index,
          player_id,
          pool,
          ovr,
          is_tradable,
          trigger_reason,
          is_duplicate,
          base_odds_ppm,
          effective_odds_ppm,
          acquired_via,
          card_snapshot_json
        )
        VALUES ($1, NULL, NULL, $2, NULL, 1, $3, 'ET', $4, FALSE, 'extra_time_pick', $5, $6, $6, $7, $8::jsonb)
      `,
      [
        safeUserId,
        pick.pool_revision_id,
        safePlayerId,
        Number(chosen.ovr),
        isDuplicate,
        baseOddsPpm,
        acquiredVia,
        JSON.stringify(cardSnapshot)
      ]
    );

    const luckState = updateLuckSnapshotCandidates(wallet, cardSnapshot, Number(chosen.ovr), baseOddsPpm);
    const updatedWalletRes = await client.query(
      `
        UPDATE pack_user_wallets
        SET
          total_pulls = total_pulls + $1,
          pool_a_hits = pool_a_hits + $2,
          pool_b_hits = pool_b_hits + $3,
          pool_c_hits = pool_c_hits + $4,
          total_duplicates_received = total_duplicates_received + $5,
          best_ovr = $6,
          best_ovr_snapshot = $7::jsonb,
          rarest_base_odds_ppm = $8,
          rarest_pull_snapshot = $9::jsonb
        WHERE user_id = $10
        RETURNING ${WALLET_SELECT_COLUMNS}
      `,
      [
        1,
        0,
        0,
        0,
        isDuplicate ? 1 : 0,
        luckState.bestOvr,
        luckState.bestOvrSnapshot ? JSON.stringify(luckState.bestOvrSnapshot) : null,
        luckState.rarestBaseOddsPpm,
        luckState.rarestPullSnapshot ? JSON.stringify(luckState.rarestPullSnapshot) : null,
        safeUserId
      ]
    );
    const updatedWallet = updatedWalletRes.rows[0];
    const isUnlimited = await isUnlimitedVoucherUser(client, safeUserId);

    const responseJson = {
      claimedPick: formatPendingPickRow(claimedPickRes.rows[0]),
      inventoryItem: formatInventoryRow(invRes.rows[0]),
      isDuplicate,
      wallet: formatWallet(updatedWallet, nowDate, isUnlimited),
      stats: formatLuckStats(updatedWallet),
      activeInventoryCount: activeCount + 1,
      maxInventoryItems: MAX_INVENTORY_ITEMS,
      serverNowUtc: nowDate.toISOString(),
      nextGrantAtUtc: getNextUtcResetIso(nowDate)
    };

    await saveIdempotencyKey(client, {
      userId: safeUserId,
      key: safeKey,
      action: 'claim_extra_time_pick',
      requestHash,
      responseJson
    });

    return responseJson;
  });

  if (result?.inventoryItem && shouldResolveEntityNames(options)) {
    const [inventoryItem] = await enrichRecordsWithCardSnapshot([result.inventoryItem], options);
    return { ...result, inventoryItem };
  }
  return result;
}

export async function executeExchange(
  { userId, targetEventId, recipe, itemIds, idempotencyKey, now } = {},
  options = {}
) {
  const safeUserId = requireNonEmptyString(userId, 'INVALID_USER_ID', 'userId is required.');
  const safeTargetId = requireNonEmptyString(targetEventId, 'INVALID_EVENT_ID', 'targetEventId is required.');
  const safeRecipe = String(recipe || '').trim();
  if (!Object.hasOwn(EXCHANGE_RECIPES, safeRecipe)) {
    throw new PackOpenerError(400, 'INVALID_RECIPE', 'Unknown exchange recipe.');
  }
  const uniqueItemIds = normalizeIdList(itemIds);
  const safeKey = requireNonEmptyString(idempotencyKey, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required.');
  const nowDate = normalizeNowDate(now);
  const randFloat = options.randFloat || createCryptoRandFloat();
  const requestHash = computeRequestHash({
    action: 'execute_exchange',
    targetEventId: safeTargetId,
    recipe: safeRecipe,
    itemIds: uniqueItemIds
  });
  const runTx = resolveWithTransaction(options);

  const result = await runTx(async (client) => {
    const wallet = await lockAndRefreshWallet(client, safeUserId, nowDate);
    const idem = await checkIdempotencyKey(client, { userId: safeUserId, key: safeKey, requestHash });
    if (idem.conflict) {
      throw new PackOpenerError(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'Idempotency key was already used with a different request payload.'
      );
    }
    if (idem.hit) {
      return idem.responseJson;
    }

    const { event, revision, revisionPlayers } = await loadEventAndActiveRevision(client, safeTargetId);
    assertEventIsOpenable(event, nowDate);
    if (!revision || revisionPlayers.length === 0) {
      throw new PackOpenerError(409, 'EVENT_NOT_READY', 'Target event has no published player pools.');
    }

    const selectedRes = await client.query(
      `
        SELECT *
        FROM pack_inventory_items
        WHERE id = ANY($1::uuid[]) AND user_id = $2 AND deleted_at IS NULL
        FOR UPDATE
      `,
      [uniqueItemIds, safeUserId]
    );
    const selectedRows = selectedRes.rows || [];
    if (selectedRows.length !== uniqueItemIds.length) {
      throw new PackOpenerError(
        404,
        'ITEM_NOT_FOUND',
        'One or more selected inventory items were not found or belong to another account.'
      );
    }

    const maxOvrPool = revisionPlayers.filter((r) => Boolean(r.is_max_ovr));
    const validation = validateExchangeSelection({
      recipe: safeRecipe,
      selectedItems: selectedRows.map((r) => ({
        id: r.id,
        pool: r.pool,
        ovr: Number(r.ovr),
        deletedAt: r.deleted_at
      })),
      targetRevision: {
        status: event.status,
        startAt: event.start_at,
        expiresAt: event.expires_at,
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
      throw new PackOpenerError(status, validation.code, validation.error);
    }

    let rewardPoolRows;
    let rewardPool;
    let acquiredVia;
    if (safeRecipe === 'pool_b') {
      rewardPoolRows = revisionPlayers.filter((r) => r.pool === 'B');
      rewardPool = 'B';
      acquiredVia = 'exchange_pool_b';
    } else if (safeRecipe === 'pool_a') {
      rewardPoolRows = revisionPlayers.filter((r) => r.pool === 'A');
      rewardPool = 'A';
      acquiredVia = 'exchange_pool_a';
    } else {
      rewardPoolRows = maxOvrPool;
      rewardPool = 'MAX';
      acquiredVia = 'exchange_max_ovr';
    }

    const rewardRow = pickWeightedRow(rewardPoolRows, randFloat);
    const deleteRes = await client.query(
      `
        UPDATE pack_inventory_items
        SET deleted_at = $1
        WHERE user_id = $2 AND id = ANY($3::uuid[]) AND deleted_at IS NULL
      `,
      [nowDate.toISOString(), safeUserId, uniqueItemIds]
    );
    if (deleteRes.rowCount !== uniqueItemIds.length) {
      throw new PackOpenerError(409, 'ITEM_CONFLICT', 'Selected inventory items changed concurrently.');
    }

    const isDuplicate = await checkHistoricalDuplicate(client, safeUserId, rewardRow.player_id);
    const sourceLabel = formatCardSourceLabel({ acquiredVia });
    const cardSnapshot = rewardRow.card_snapshot_json || null;

    const invRes = await client.query(
      `
        INSERT INTO pack_inventory_items (
          user_id,
          source_event_id,
          source_revision_id,
          source_label,
          player_id,
          pool,
          ovr,
          position,
          is_tradable,
          acquired_via,
          card_snapshot_json
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, FALSE, $9, $10::jsonb)
        RETURNING *
      `,
      [
        safeUserId,
        event.id,
        revision.id,
        sourceLabel,
        rewardRow.player_id,
        rewardPool,
        Number(rewardRow.ovr),
        rewardRow.position || '',
        acquiredVia,
        JSON.stringify(cardSnapshot)
      ]
    );

    await client.query(
      `
        INSERT INTO pack_pull_history (
          user_id,
          event_id,
          event_revision_id,
          pool_revision_id,
          batch_id,
          slot_index,
          player_id,
          pool,
          ovr,
          is_tradable,
          trigger_reason,
          is_duplicate,
          base_odds_ppm,
          effective_odds_ppm,
          acquired_via,
          card_snapshot_json
        )
        VALUES ($1, $2, $3, NULL, NULL, 1, $4, $5, $6, FALSE, 'exchange', $7, NULL, NULL, $8, $9::jsonb)
      `,
      [
        safeUserId,
        event.id,
        revision.id,
        rewardRow.player_id,
        rewardPool,
        Number(rewardRow.ovr),
        isDuplicate,
        acquiredVia,
        JSON.stringify(cardSnapshot)
      ]
    );

    const luckState = updateLuckSnapshotCandidates(wallet, cardSnapshot, Number(rewardRow.ovr), null);
    const updatedWalletRes = await client.query(
      `
        UPDATE pack_user_wallets
        SET
          total_pulls = total_pulls + $1,
          pool_a_hits = pool_a_hits + $2,
          pool_b_hits = pool_b_hits + $3,
          pool_c_hits = pool_c_hits + $4,
          total_duplicates_received = total_duplicates_received + $5,
          best_ovr = $6,
          best_ovr_snapshot = $7::jsonb,
          rarest_base_odds_ppm = $8,
          rarest_pull_snapshot = $9::jsonb
        WHERE user_id = $10
        RETURNING ${WALLET_SELECT_COLUMNS}
      `,
      [
        1,
        rewardPool === 'A' ? 1 : 0,
        rewardPool === 'B' ? 1 : 0,
        0,
        isDuplicate ? 1 : 0,
        luckState.bestOvr,
        luckState.bestOvrSnapshot ? JSON.stringify(luckState.bestOvrSnapshot) : null,
        luckState.rarestBaseOddsPpm,
        luckState.rarestPullSnapshot ? JSON.stringify(luckState.rarestPullSnapshot) : null,
        safeUserId
      ]
    );
    const updatedWallet = updatedWalletRes.rows[0];
    const activeCount = await countActiveInventory(client, safeUserId);
    const isUnlimited = await isUnlimitedVoucherUser(client, safeUserId);

    const responseJson = {
      recipe: safeRecipe,
      consumedItemIds: uniqueItemIds,
      rewardItem: formatInventoryRow(invRes.rows[0]),
      isDuplicate,
      wallet: formatWallet(updatedWallet, nowDate, isUnlimited),
      stats: formatLuckStats(updatedWallet),
      activeInventoryCount: activeCount,
      maxInventoryItems: MAX_INVENTORY_ITEMS,
      serverNowUtc: nowDate.toISOString(),
      nextGrantAtUtc: getNextUtcResetIso(nowDate)
    };

    await saveIdempotencyKey(client, {
      userId: safeUserId,
      key: safeKey,
      action: 'execute_exchange',
      requestHash,
      responseJson
    });

    return responseJson;
  });

  if (result?.rewardItem && shouldResolveEntityNames(options)) {
    const [rewardItem] = await enrichRecordsWithCardSnapshot([result.rewardItem], options);
    return { ...result, rewardItem };
  }
  return result;
}

export async function softDeleteInventoryItems({ userId, itemIds, now } = {}, options = {}) {
  const safeUserId = requireNonEmptyString(userId, 'INVALID_USER_ID', 'userId is required.');
  const uniqueItemIds = normalizeIdList(itemIds);
  const nowDate = normalizeNowDate(now);
  const runTx = resolveWithTransaction(options);

  return runTx(async (client) => {
    await lockAndRefreshWallet(client, safeUserId, nowDate);
    const foundRes = await client.query(
      `
        SELECT id
        FROM pack_inventory_items
        WHERE id = ANY($1::uuid[]) AND user_id = $2 AND deleted_at IS NULL
        FOR UPDATE
      `,
      [uniqueItemIds, safeUserId]
    );
    if ((foundRes.rows || []).length !== uniqueItemIds.length) {
      throw new PackOpenerError(
        404,
        'ITEM_NOT_FOUND',
        'One or more inventory items were not found or already deleted.'
      );
    }

    const updateRes = await client.query(
      `
        UPDATE pack_inventory_items
        SET deleted_at = $1
        WHERE user_id = $2 AND id = ANY($3::uuid[]) AND deleted_at IS NULL
      `,
      [nowDate.toISOString(), safeUserId, uniqueItemIds]
    );
    if (updateRes.rowCount !== uniqueItemIds.length) {
      throw new PackOpenerError(409, 'ITEM_CONFLICT', 'Inventory items changed concurrently.');
    }

    const activeInventoryCount = await countActiveInventory(client, safeUserId);
    return {
      deletedIds: uniqueItemIds,
      deletedCount: uniqueItemIds.length,
      activeInventoryCount,
      maxInventoryItems: MAX_INVENTORY_ITEMS
    };
  });
}

const UNDO_TTL_MS = 10_000;

export async function restoreInventoryItem({ userId, itemId, now } = {}, options = {}) {
  const safeUserId = requireNonEmptyString(userId, 'INVALID_USER_ID', 'userId is required.');
  const safeItemId = requireNonEmptyString(itemId, 'INVALID_ITEM_ID', 'itemId is required.');
  const nowDate = normalizeNowDate(now);
  const runTx = resolveWithTransaction(options);

  return runTx(async (client) => {
    await lockAndRefreshWallet(client, safeUserId, nowDate);
    const itemRes = await client.query(
      `SELECT id, deleted_at FROM pack_inventory_items WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [safeItemId, safeUserId]
    );
    const item = itemRes.rows[0];
    if (!item) {
      throw new PackOpenerError(404, 'ITEM_NOT_FOUND', 'Inventory item was not found.');
    }
    if (item.deleted_at === null) {
      throw new PackOpenerError(409, 'ITEM_NOT_DELETED', 'Inventory item is already active.');
    }

    const deletedAtMs = Date.parse(toIsoString(item.deleted_at));
    if (!Number.isFinite(deletedAtMs) || nowDate.getTime() - deletedAtMs > UNDO_TTL_MS) {
      throw new PackOpenerError(409, 'UNDO_EXPIRED', 'Undo window expired (10 seconds).');
    }

    const activeCount = await countActiveInventory(client, safeUserId);
    if (activeCount >= MAX_INVENTORY_ITEMS) {
      throw new PackOpenerError(
        409,
        'INVENTORY_FULL',
        `Inventory limit reached (${activeCount}/${MAX_INVENTORY_ITEMS}). Delete cards before restoring.`
      );
    }

    const restoreRes = await client.query(
      `
        UPDATE pack_inventory_items
        SET deleted_at = NULL
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NOT NULL
        RETURNING *
      `,
      [safeItemId, safeUserId]
    );
    if (!restoreRes.rows[0]) {
      throw new PackOpenerError(409, 'ITEM_CONFLICT', 'Inventory item could not be restored.');
    }

    return {
      item: formatInventoryRow(restoreRes.rows[0]),
      activeInventoryCount: activeCount + 1,
      maxInventoryItems: MAX_INVENTORY_ITEMS
    };
  });
}

export async function importGuestCollection(
  { userId, verifiedGuestReceipt = null, guestItems = [], guestPity = {}, now } = {},
  options = {}
) {
  const safeUserId = requireNonEmptyString(userId, 'INVALID_USER_ID', 'userId is required.');
  const nowDate = normalizeNowDate(now);
  const runTx = resolveWithTransaction(options);

  const boundedGuestItems = Array.isArray(guestItems)
    ? guestItems.slice(0, MAX_INVENTORY_ITEMS)
    : [];
  const candidatePlayerIds = boundedGuestItems
    .map((entry) => (entry && entry.playerId !== undefined && entry.playerId !== null ? String(entry.playerId).trim() : ''))
    .filter(Boolean);

  // Rebuild card snapshots strictly from player_stats — never trust client snapshots.
  const dbSnapshotMap = candidatePlayerIds.length > 0
    ? await loadPlayersByIds(candidatePlayerIds, { playerPool: options.playerPool })
    : new Map();

  return runTx(async (client) => {
    const wallet = await lockAndRefreshWallet(client, safeUserId, nowDate, { skipWelcomeGrant: true });
    if (wallet.guest_migrated_at !== null) {
      throw new PackOpenerError(
        409,
        'ALREADY_MIGRATED',
        'Guest collection has already been imported for this account.'
      );
    }

    let nextVouchers = Number(wallet.vouchers_remaining);
    let nextWelcomeClaimed = Boolean(wallet.welcome_bonus_claimed);
    let nextLastGrantDate = toDateOnlyString(wallet.last_grant_date_utc);

    if (!nextWelcomeClaimed) {
      const initial = computeInitialRegisteredWallet({ verifiedGuestReceipt, now: nowDate });
      nextVouchers = initial.vouchersRemaining;
      nextWelcomeClaimed = initial.welcomeBonusClaimed;
      nextLastGrantDate = initial.lastGrantDateUtc;
    }

    const activeCount = await countActiveInventory(client, safeUserId);
    let remainingSlots = Math.max(0, MAX_INVENTORY_ITEMS - activeCount);
    const importedItems = [];
    let skippedCount = 0;

    for (const rawItem of boundedGuestItems) {
      const pid = rawItem && rawItem.playerId !== undefined && rawItem.playerId !== null
        ? String(rawItem.playerId).trim()
        : '';
      const snapshot = pid ? dbSnapshotMap.get(pid) : null;
      if (!snapshot || !(snapshot.ovr > 0) || remainingSlots <= 0) {
        skippedCount += 1;
        continue;
      }

      const rawPool = String(rawItem?.pool || 'C').trim().toUpperCase();
      const safePool = VALID_POOLS.has(rawPool) ? rawPool : 'C';
      const sourceLabel = snapshot.eventName || 'ZenithFCM Simulation';
      const isDuplicate = await checkHistoricalDuplicate(client, safeUserId, snapshot.playerId);

      const invRes = await client.query(
        `
          INSERT INTO pack_inventory_items (
            user_id,
            source_event_id,
            source_revision_id,
            source_label,
            player_id,
            pool,
            ovr,
            position,
            is_tradable,
            acquired_via,
            card_snapshot_json
          )
          VALUES ($1, NULL, NULL, $2, $3, $4, $5, $6, FALSE, 'guest_import', $7::jsonb)
          RETURNING *
        `,
        [
          safeUserId,
          sourceLabel,
          snapshot.playerId,
          safePool,
          snapshot.ovr,
          snapshot.position || '',
          JSON.stringify(snapshot)
        ]
      );
      importedItems.push(formatInventoryRow(invRes.rows[0]));
      remainingSlots -= 1;

      await client.query(
        `
          INSERT INTO pack_pull_history (
            user_id,
            event_id,
            event_revision_id,
            pool_revision_id,
            batch_id,
            slot_index,
            player_id,
            pool,
            ovr,
            is_tradable,
            trigger_reason,
            is_duplicate,
            base_odds_ppm,
            effective_odds_ppm,
            acquired_via,
            card_snapshot_json
          )
          VALUES ($1, NULL, NULL, NULL, NULL, 1, $2, $3, $4, FALSE, 'guest_import', $5, NULL, NULL, 'guest_import', $6::jsonb)
        `,
        [
          safeUserId,
          snapshot.playerId,
          safePool,
          snapshot.ovr,
          isDuplicate,
          JSON.stringify(snapshot)
        ]
      );
    }

    if (guestPity && typeof guestPity === 'object' && !Array.isArray(guestPity)) {
      const groupIds = Object.keys(guestPity).map((k) => k.trim()).filter(Boolean);
      if (groupIds.length > 0) {
        const groupRes = await client.query(
          `
            SELECT DISTINCT ON (pe.pity_group_id)
              pe.pity_group_id,
              per.guarantee_a,
              per.guarantee_b
            FROM pack_events pe
            JOIN pack_event_revisions per ON per.id = pe.active_revision_id
            WHERE pe.pity_group_id = ANY($1::text[])
            ORDER BY pe.pity_group_id ASC, pe.updated_at DESC
          `,
          [groupIds]
        );
        for (const group of groupRes.rows || []) {
          const rawEntry = guestPity[group.pity_group_id];
          if (!rawEntry || typeof rawEntry !== 'object') continue;
          const gA = Number(group.guarantee_a);
          const gB = Number(group.guarantee_b);
          const rawA = Number(rawEntry.pityALeft ?? rawEntry.a ?? gA);
          const rawB = Number(rawEntry.pityBLeft ?? rawEntry.b ?? gB);
          if (!Number.isFinite(rawA) || !Number.isFinite(rawB)) continue;
          const clampedA = Math.min(Math.max(1, Math.trunc(rawA)), gA);
          const clampedB = Math.min(Math.max(1, Math.trunc(rawB)), gB);
          await client.query(
            `
              INSERT INTO pack_user_pity (user_id, pity_group_id, pity_a_left, pity_b_left, pulls_since_last_a, total_group_pulls)
              VALUES ($1, $2, $3, $4, 0, 0)
              ON CONFLICT (user_id, pity_group_id) DO NOTHING
            `,
            [safeUserId, group.pity_group_id, clampedA, clampedB]
          );
        }
      }
    }

    const updatedWalletRes = await client.query(
      `
        UPDATE pack_user_wallets
        SET
          vouchers_remaining = $1,
          welcome_bonus_claimed = $2,
          last_grant_date_utc = $3,
          guest_migrated_at = $4
        WHERE user_id = $5
        RETURNING ${WALLET_SELECT_COLUMNS}
      `,
      [nextVouchers, nextWelcomeClaimed, nextLastGrantDate, nowDate.toISOString(), safeUserId]
    );
    const updatedWallet = updatedWalletRes.rows[0];
    const isUnlimited = await isUnlimitedVoucherUser(client, safeUserId);

    return {
      importedCount: importedItems.length,
      skippedCount,
      importedItems,
      wallet: formatWallet(updatedWallet, nowDate, isUnlimited),
      stats: formatLuckStats(updatedWallet),
      activeInventoryCount: activeCount + importedItems.length,
      maxInventoryItems: MAX_INVENTORY_ITEMS,
      serverNowUtc: nowDate.toISOString(),
      nextGrantAtUtc: getNextUtcResetIso(nowDate)
    };
  });
}

// ---------------------------------------------------------------------------
// Admin / Editor operations
// ---------------------------------------------------------------------------

async function insertRevisionAndPlayers(client, { eventId, revisionNumber, rev, policy, userId }) {
  const revRes = await client.query(
    `
      INSERT INTO pack_event_revisions (
        event_id,
        revision_number,
        prob_a_ppm,
        prob_b_ppm,
        prob_c_ppm,
        guarantee_a,
        guarantee_b,
        ovr_decay_a,
        ovr_decay_b,
        ovr_decay_c,
        tradable_chance_ppm,
        bonus_coins,
        pity_migration_policy,
        effective_prob_a_ppm,
        effective_prob_b_ppm,
        effective_prob_c_ppm,
        published_by
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
      RETURNING *
    `,
    [
      eventId,
      revisionNumber,
      rev.probAPpm,
      rev.probBPpm,
      rev.probCPpm,
      rev.guaranteeA,
      rev.guaranteeB,
      rev.ovrDecayA,
      rev.ovrDecayB,
      rev.ovrDecayC,
      rev.tradableChancePpm,
      rev.bonusCoins,
      policy,
      rev.effectiveProbAPpm,
      rev.effectiveProbBPpm,
      rev.effectiveProbCPpm,
      userId || null
    ]
  );
  const revision = revRes.rows[0];

  for (const player of rev.players) {
    await client.query(
      `
        INSERT INTO pack_event_revision_players (
          revision_id,
          player_id,
          pool,
          ovr,
          position,
          is_max_ovr,
          weight_ppm,
          card_snapshot_json
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
      `,
      [
        revision.id,
        player.playerId,
        player.pool,
        player.ovr,
        player.position,
        player.isMaxOvr,
        player.weightPpm,
        JSON.stringify(player.cardSnapshot)
      ]
    );
  }

  return revision;
}

export async function createPackEventWithRevision({ payload = {}, userId = null, now } = {}, options = {}) {
  const slug = requireNonEmptyString(payload.slug, 'INVALID_SLUG', 'Event slug is required.').toLowerCase();
  if (!SLUG_RE.test(slug)) {
    throw new PackOpenerError(400, 'INVALID_SLUG', 'slug must be lowercase alphanumeric kebab-case.');
  }
  const name = requireNonEmptyString(payload.name, 'INVALID_NAME', 'Event name is required.');
  const eventSeriesKey = requireNonEmptyString(
    payload.eventSeriesKey ?? payload.event_series_key ?? slug,
    'INVALID_SERIES_KEY',
    'eventSeriesKey is required.'
  );
  const draftLetter = String(payload.draftLetter ?? payload.draft_letter ?? 'SPECIAL').trim().toUpperCase();
  if (!DRAFT_LETTERS.has(draftLetter)) {
    throw new PackOpenerError(400, 'INVALID_DRAFT_LETTER', 'draftLetter must be A, B, C, D, or SPECIAL.');
  }
  const draftType = String(payload.draftType ?? payload.draft_type ?? 'standard').trim() || 'standard';
  const pityGroupId = requireNonEmptyString(
    payload.pityGroupId ?? payload.pity_group_id ?? `${eventSeriesKey}:${draftLetter}`,
    'INVALID_PITY_GROUP',
    'pityGroupId is required.'
  );
  const source = String(payload.source || 'fc_mobile_event').trim().toLowerCase();
  if (!EVENT_SOURCES.has(source)) {
    throw new PackOpenerError(400, 'INVALID_SOURCE', 'Invalid event source badge.');
  }
  const status = String(payload.status || 'draft').trim().toLowerCase();
  if (!EVENT_STATUSES.has(status)) {
    throw new PackOpenerError(400, 'INVALID_STATUS', 'Invalid event status.');
  }
  const startAt = normalizeOptionalTimestamp(payload.startAt ?? payload.start_at, 'startAt');
  const expiresAt = normalizeOptionalTimestamp(payload.expiresAt ?? payload.expires_at, 'expiresAt');
  if (startAt && expiresAt && Date.parse(expiresAt) <= Date.parse(startAt)) {
    throw new PackOpenerError(400, 'INVALID_DATES', 'expiresAt must be strictly after startAt.');
  }
  const sortPriority = Number.isSafeInteger(Number(payload.sortPriority ?? payload.sort_priority ?? 0))
    ? Number(payload.sortPriority ?? payload.sort_priority ?? 0)
    : 0;
  const policy = String(payload.pityMigrationPolicy ?? payload.pity_migration_policy ?? 'preserve_clamped').trim();
  if (!PITY_POLICIES.has(policy)) {
    throw new PackOpenerError(400, 'INVALID_PITY_POLICY', 'Invalid pity migration policy.');
  }

  const rev = validateAndPrepareRevisionPayload(payload);
  normalizeNowDate(now);
  const runTx = resolveWithTransaction(options);

  return runTx(async (client) => {
    const evRes = await client.query(
      `
        INSERT INTO pack_events (
          slug,
          name,
          source_player_event,
          event_series_key,
          draft_letter,
          draft_type,
          pity_group_id,
          source,
          status,
          theme_gradient,
          pack_image_url,
          start_at,
          expires_at,
          sort_priority,
          created_by
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
        RETURNING *
      `,
      [
        slug,
        name,
        payload.sourcePlayerEvent ?? payload.source_player_event ?? null,
        eventSeriesKey,
        draftLetter,
        draftType,
        pityGroupId,
        source,
        status,
        payload.themeGradient ?? payload.theme_gradient ?? null,
        payload.packImageUrl ?? payload.pack_image_url ?? null,
        startAt,
        expiresAt,
        sortPriority,
        userId || null
      ]
    );
    const createdEvent = evRes.rows[0];
    const revision = await insertRevisionAndPlayers(client, {
      eventId: createdEvent.id,
      revisionNumber: 1,
      rev,
      policy,
      userId
    });

    const updatedRes = await client.query(
      `
        UPDATE pack_events
        SET active_revision_id = $1
        WHERE id = $2
          AND EXISTS (SELECT 1 FROM pack_event_revisions WHERE id = $1 AND event_id = $2)
        RETURNING *
      `,
      [revision.id, createdEvent.id]
    );
    if (!updatedRes.rows[0]) {
      throw new PackOpenerError(500, 'REVISION_LINK_FAILED', 'Failed to activate created revision.');
    }

    return {
      event: updatedRes.rows[0],
      revision,
      playerCount: rev.players.length
    };
  });
}

export async function publishNewPackEventRevision(
  { eventId, payload = {}, pityMigrationPolicy, userId = null, now } = {},
  options = {}
) {
  const safeEventId = requireNonEmptyString(eventId, 'INVALID_EVENT_ID', 'eventId is required.');
  const policy = String(
    pityMigrationPolicy ?? payload?.pityMigrationPolicy ?? payload?.pity_migration_policy ?? 'preserve_clamped'
  ).trim();
  if (!PITY_POLICIES.has(policy)) {
    throw new PackOpenerError(400, 'INVALID_PITY_POLICY', 'Invalid pity migration policy.');
  }

  let requestedStatus = null;
  if (payload?.status !== undefined && payload?.status !== null && payload?.status !== '') {
    const candidateStatus = String(payload.status).trim().toLowerCase();
    if (candidateStatus !== 'paused' && !PUBLISHABLE_STATUSES.has(candidateStatus)) {
      throw new PackOpenerError(400, 'INVALID_STATUS', 'Publish status must be draft, upcoming, or active.');
    }
    requestedStatus = candidateStatus;
  }

  const rev = validateAndPrepareRevisionPayload(payload);
  normalizeNowDate(now);
  const runTx = resolveWithTransaction(options);

  return runTx(async (client) => {
    const eventRes = await client.query(
      `SELECT * FROM pack_events WHERE id = $1 FOR UPDATE`,
      [safeEventId]
    );
    const event = eventRes.rows[0];
    if (!event) {
      throw new PackOpenerError(404, 'EVENT_NOT_FOUND', 'Pack event was not found.');
    }

    if (event.status === 'paused' && requestedStatus !== null && requestedStatus !== 'paused') {
      throw new PackOpenerError(
        403,
        'ADMIN_ONLY_UNPAUSE',
        'Only admins can resume or change the status of a paused draft.'
      );
    }
    if (event.status !== 'paused' && requestedStatus === 'paused') {
      throw new PackOpenerError(
        400,
        'INVALID_STATUS',
        'Publish status must be draft, upcoming, or active.'
      );
    }
    const nextStatus = requestedStatus;

    const revNumRes = await client.query(
      `SELECT COALESCE(MAX(revision_number), 0)::int + 1 AS next_rev FROM pack_event_revisions WHERE event_id = $1`,
      [safeEventId]
    );
    const nextRevNumber = Number(revNumRes.rows[0]?.next_rev) || 1;

    const revision = await insertRevisionAndPlayers(client, {
      eventId: safeEventId,
      revisionNumber: nextRevNumber,
      rev,
      policy,
      userId
    });

    const updatedEventRes = await client.query(
      `
        UPDATE pack_events
        SET active_revision_id = $1,
            status = COALESCE($3, status)
        WHERE id = $2
          AND EXISTS (SELECT 1 FROM pack_event_revisions WHERE id = $1 AND event_id = $2)
        RETURNING *
      `,
      [revision.id, safeEventId, nextStatus]
    );
    if (!updatedEventRes.rows[0]) {
      throw new PackOpenerError(500, 'REVISION_LINK_FAILED', 'Failed to activate published revision.');
    }

    let pityUpdateRes;
    if (policy === 'preserve_clamped') {
      pityUpdateRes = await client.query(
        `
          UPDATE pack_user_pity
          SET pity_a_left = LEAST(pity_a_left, $2),
              pity_b_left = LEAST(pity_b_left, $3)
          WHERE pity_group_id = $1
            AND (pity_a_left > $2 OR pity_b_left > $3)
        `,
        [event.pity_group_id, rev.guaranteeA, rev.guaranteeB]
      );
    } else {
      pityUpdateRes = await client.query(
        `
          UPDATE pack_user_pity
          SET pity_a_left = $2,
              pity_b_left = $3,
              pulls_since_last_a = 0
          WHERE pity_group_id = $1
        `,
        [event.pity_group_id, rev.guaranteeA, rev.guaranteeB]
      );
    }

    return {
      event: updatedEventRes.rows[0],
      revision,
      playerCount: rev.players.length,
      pityMigrationPolicy: policy,
      affectedPityRows: Number(pityUpdateRes.rowCount) || 0
    };
  });
}

export async function setPackEventPauseState(
  { eventId, paused, reason = null, userId = null, now } = {},
  options = {}
) {
  const safeEventId = requireNonEmptyString(eventId, 'INVALID_EVENT_ID', 'eventId is required.');
  if (typeof paused !== 'boolean') {
    throw new PackOpenerError(400, 'INVALID_PAUSE_STATE', 'paused must be a boolean.');
  }
  const nowDate = normalizeNowDate(now);
  const runTx = resolveWithTransaction(options);

  return runTx(async (client) => {
    const eventRes = await client.query(
      `SELECT * FROM pack_events WHERE id = $1 FOR UPDATE`,
      [safeEventId]
    );
    const event = eventRes.rows[0];
    if (!event) {
      throw new PackOpenerError(404, 'EVENT_NOT_FOUND', 'Pack event was not found.');
    }

    if (!paused && event.status !== 'paused') {
      throw new PackOpenerError(
        409,
        'INVALID_STATE_TRANSITION',
        `Cannot resume event with status '${event.status}'. Only paused events can be resumed.`
      );
    }

    const isExpired = Boolean(
      event.expires_at && Date.parse(toIsoString(event.expires_at)) <= nowDate.getTime()
    );
    const nextStatus = paused ? 'paused' : (isExpired ? 'archived' : 'active');
    const nextReason = paused && reason !== null && reason !== undefined && String(reason).trim()
      ? String(reason).trim()
      : null;
    const nextPausedAt = paused ? nowDate.toISOString() : null;
    const nextPausedBy = paused ? (userId || null) : null;

    const updatedRes = await client.query(
      `
        UPDATE pack_events
        SET status = $1,
            pause_reason = $2,
            paused_at = $3,
            paused_by = $4
        WHERE id = $5
        RETURNING *
      `,
      [nextStatus, nextReason, nextPausedAt, nextPausedBy, safeEventId]
    );

    return {
      event: updatedRes.rows[0]
    };
  });
}

export async function refreshExtraTimePoolRevision(
  { poolType, decay, userId = null, now } = {},
  options = {}
) {
  const safePoolType = String(poolType || '').trim().toLowerCase();
  if (safePoolType !== 'top50' && safePoolType !== 'top100') {
    throw new PackOpenerError(400, 'INVALID_POOL_TYPE', 'poolType must be top50 or top100.');
  }

  const config = EXTRA_TIME_CONFIG[safePoolType];
  const ovrDecay = decay === undefined || decay === null ? config.defaultDecay : Number(decay);
  if (!Number.isFinite(ovrDecay) || ovrDecay <= 0 || ovrDecay >= 1) {
    throw new PackOpenerError(400, 'INVALID_DECAY', 'decay must be strictly between 0 and 1.');
  }
  normalizeNowDate(now);

  const players = await loadTopRankedPlayers(
    { limit: config.poolSize },
    { playerPool: options.playerPool }
  );
  if (players.length < config.pickCount) {
    throw new PackOpenerError(
      409,
      'INSUFFICIENT_CANDIDATES',
      `Need at least ${config.pickCount} valid players to publish Extra Time ${safePoolType}.`
    );
  }

  const weights = computeOvrWeightsPpm(
    players.map((p) => ({ playerId: p.playerId, ovr: p.ovr })),
    ovrDecay
  );
  const weightById = new Map(weights.map((w) => [String(w.playerId), w.weightPpm]));
  const runTx = resolveWithTransaction(options);

  return runTx(async (client) => {
    const revNumRes = await client.query(
      `SELECT COALESCE(MAX(revision_number), 0)::int + 1 AS next_rev FROM extra_time_pool_revisions WHERE pool_type = $1`,
      [safePoolType]
    );
    const nextRevNumber = Number(revNumRes.rows[0]?.next_rev) || 1;

    await client.query(
      `UPDATE extra_time_pool_revisions SET is_active = FALSE WHERE pool_type = $1 AND is_active = TRUE`,
      [safePoolType]
    );

    const revRes = await client.query(
      `
        INSERT INTO extra_time_pool_revisions (
          pool_type,
          revision_number,
          pool_size,
          cost_vouchers,
          daily_limit,
          ovr_decay,
          is_active,
          published_by
        )
        VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7)
        RETURNING *
      `,
      [
        safePoolType,
        nextRevNumber,
        config.poolSize,
        config.costVouchers,
        config.dailyLimit,
        ovrDecay,
        userId || null
      ]
    );
    const revision = revRes.rows[0];

    for (let i = 0; i < players.length; i += 1) {
      const p = players[i];
      const snapshot = buildCardSnapshot(p);
      await client.query(
        `
          INSERT INTO extra_time_pool_revision_players (
            pool_revision_id,
            player_id,
            rank_order,
            ovr,
            position,
            weight_ppm,
            card_snapshot_json
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
        `,
        [
          revision.id,
          snapshot.playerId,
          i + 1,
          snapshot.ovr,
          snapshot.position || '',
          weightById.get(snapshot.playerId),
          JSON.stringify(snapshot)
        ]
      );
    }

    return {
      revision,
      playerCount: players.length
    };
  });
}

export async function listAdminPackEvents(options = {}) {
  const runQuery = resolveQuery(options);
  const result = await runQuery(
    `
      SELECT
        pe.*,
        per.revision_number,
        per.prob_a_ppm,
        per.prob_b_ppm,
        per.prob_c_ppm,
        per.effective_prob_a_ppm,
        per.effective_prob_b_ppm,
        per.effective_prob_c_ppm,
        per.guarantee_a,
        per.guarantee_b,
        per.tradable_chance_ppm,
        per.bonus_coins,
        COALESCE(counts.count_a, 0)::int AS count_a,
        COALESCE(counts.count_b, 0)::int AS count_b,
        COALESCE(counts.count_c, 0)::int AS count_c,
        COALESCE(counts.max_ovr_count, 0)::int AS max_ovr_count
      FROM pack_events pe
      LEFT JOIN pack_event_revisions per ON per.id = pe.active_revision_id
      LEFT JOIN (
        SELECT
          revision_id,
          COUNT(DISTINCT CASE WHEN pool = 'A' THEN ${CARD_IDENTITY_SQL_EXPR} END)::int AS count_a,
          COUNT(DISTINCT CASE WHEN pool = 'B' THEN ${CARD_IDENTITY_SQL_EXPR} END)::int AS count_b,
          COUNT(DISTINCT CASE WHEN pool = 'C' THEN ${CARD_IDENTITY_SQL_EXPR} END)::int AS count_c,
          COUNT(DISTINCT CASE WHEN is_max_ovr = TRUE THEN ${CARD_IDENTITY_SQL_EXPR} END)::int AS max_ovr_count
        FROM pack_event_revision_players
        GROUP BY revision_id
      ) counts ON counts.revision_id = pe.active_revision_id
      ORDER BY pe.sort_priority DESC, pe.updated_at DESC
    `,
    []
  );

  return (result.rows || []).map(formatEventSummaryRow);
}

export async function getAdminPackEvent(eventId, options = {}) {
  const safeEventId = requireNonEmptyString(eventId, 'INVALID_EVENT_ID', 'eventId is required.');
  const runQuery = resolveQuery(options);

  const eventRes = await runQuery(
    `SELECT * FROM pack_events WHERE id = $1 LIMIT 1`,
    [safeEventId]
  );
  const event = eventRes.rows[0] || null;
  if (!event) {
    return null;
  }

  const revsRes = await runQuery(
    `SELECT * FROM pack_event_revisions WHERE event_id = $1 ORDER BY revision_number DESC`,
    [safeEventId]
  );
  const revisions = (revsRes.rows || []).map(formatRevisionRow);
  const activeRevisionRow = event.active_revision_id
    ? (revsRes.rows || []).find((r) => r.id === event.active_revision_id) || null
    : null;

  let players = [];
  let odds = null;
  if (activeRevisionRow) {
    const playersRes = await runQuery(
      `
        SELECT *
        FROM pack_event_revision_players
        WHERE revision_id = $1
        ORDER BY pool ASC, ovr DESC, player_id ASC
      `,
      [activeRevisionRow.id]
    );
    const revPlayers = dedupeRevisionPlayerRows(playersRes.rows || []);
    players = revPlayers.map(formatRevisionPlayerRow);
    if (['A', 'B', 'C'].every((p) => revPlayers.some((r) => r.pool === p))) {
      odds = buildEnginePoolsAndBreakdown(activeRevisionRow, revPlayers).breakdown;
    }
  }

  return {
    event: formatEventSummaryRow(event),
    activeRevision: activeRevisionRow ? formatRevisionRow(activeRevisionRow) : null,
    revisions,
    players,
    odds
  };
}
