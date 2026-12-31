import { buildCardIdentityKey, parseSourceEventNames } from '../../pack-opener/constants.mjs';
import { getBlogPool } from '../blog/db.mjs';
import { getPlayerSlugResolverPool } from '../player-seo-contract.mjs';
import { buildCardSnapshot } from './card-snapshot.mjs';
import { enrichCardSnapshots, shouldResolveEntityNames } from './entity-names.mjs';

const DRAFT_SEQUENCE = Object.freeze(['A', 'B', 'C', 'D']);

function makeSourceError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function resolvePlayerPool(options = {}) {
  const pool = options.playerPool ?? getPlayerSlugResolverPool();
  if (!pool || typeof pool.query !== 'function') {
    throw makeSourceError(503, 'PLAYER_DB_UNAVAILABLE', 'Player database is currently unavailable.');
  }
  return pool;
}

function resolveBlogQuery(options = {}) {
  if (typeof options.query === 'function') {
    return options.query;
  }
  const pool = options.blogPool ?? getBlogPool();
  if (!pool || typeof pool.query !== 'function') {
    throw makeSourceError(503, 'BLOG_DB_UNAVAILABLE', 'Pack opener database is currently unavailable.');
  }
  return (text, values = []) => pool.query(text, values);
}

function escapeLikePattern(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
}

function getEarlierDraftLetters(draftLetter) {
  const normalized = String(draftLetter || '').trim().toUpperCase();
  const idx = DRAFT_SEQUENCE.indexOf(normalized);
  if (idx <= 0) return [];
  return DRAFT_SEQUENCE.slice(0, idx);
}

function toDateMs(value) {
  if (!value) return -Infinity;
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : -Infinity;
}

function comparePlayersDeterministic(left, right) {
  if (right.ovr !== left.ovr) return right.ovr - left.ovr;
  const rightDate = toDateMs(right.dateAdded);
  const leftDate = toDateMs(left.dateAdded);
  if (rightDate !== leftDate) return rightDate - leftDate;
  return String(left.playerId).localeCompare(String(right.playerId));
}

function hasValidArtwork(snapshot) {
  return Boolean(snapshot.cardBackground && snapshot.playerImage && snapshot.ovr > 0);
}

function normalizePlayerEntry(row) {
  const snapshot = buildCardSnapshot(row);
  const missingArtwork = !hasValidArtwork(snapshot);
  return {
    ...snapshot,
    missingArtwork,
    dateAdded: row?.date_added ?? null
  };
}

/**
 * List distinct rank=0 player_stats events with unique player_id counts.
 */
export async function listSourcePlayerEvents({ query = '', limit = 30 } = {}, options = {}) {
  const playerPool = resolvePlayerPool(options);
  const trimmed = typeof query === 'string' ? query.trim() : '';
  const safeLimit = Number.isSafeInteger(Number(limit))
    ? Math.min(100, Math.max(1, Number(limit)))
    : 30;

  let sql;
  let params;

  if (trimmed) {
    sql = `
      SELECT
        event,
        COUNT(DISTINCT player_id::text)::int AS card_count
      FROM player_stats
      WHERE rank = 0
        AND event IS NOT NULL
        AND btrim(event) <> ''
        AND event ILIKE $1 ESCAPE '\\'
      GROUP BY event
      ORDER BY COUNT(DISTINCT player_id::text) DESC, event ASC
      LIMIT $2
    `;
    params = [`%${escapeLikePattern(trimmed)}%`, safeLimit];
  } else {
    sql = `
      SELECT
        event,
        COUNT(DISTINCT player_id::text)::int AS card_count
      FROM player_stats
      WHERE rank = 0
        AND event IS NOT NULL
        AND btrim(event) <> ''
      GROUP BY event
      ORDER BY COUNT(DISTINCT player_id::text) DESC, event ASC
      LIMIT $1
    `;
    params = [safeLimit];
  }

  const result = await playerPool.query(sql, params);
  return (result.rows || []).map((row) => ({
    event: String(row.event || '').trim(),
    cardCount: Number(row.card_count) || 0
  }));
}

/**
 * Load deduped rank=0 players for one or more source events, flagging missing artwork
 * and auto-separating cards already published in earlier drafts of the same series.
 */
export async function loadSourceEventPlayers(
  { event, events, eventSeriesKey = '', draftLetter = '' } = {},
  options = {}
) {
  let eventNames = [];
  if (Array.isArray(events)) {
    eventNames = parseSourceEventNames(events);
  } else if (Array.isArray(event)) {
    eventNames = parseSourceEventNames(event);
  } else if (typeof event === 'string' && event.trim()) {
    eventNames = [event.trim()];
  }

  if (eventNames.length === 0) {
    throw makeSourceError(400, 'INVALID_EVENT', 'Source event name is required.');
  }

  const playerPool = resolvePlayerPool(options);
  const querySql = eventNames.length === 1
    ? `
      SELECT *
      FROM player_stats
      WHERE rank = 0
        AND event = $1
      ORDER BY ovr DESC, date_added DESC NULLS LAST, player_id::text ASC
    `
    : `
      SELECT *
      FROM player_stats
      WHERE rank = 0
        AND event = ANY($1::text[])
      ORDER BY ovr DESC, date_added DESC NULLS LAST, player_id::text ASC
    `;
  const queryParams = eventNames.length === 1 ? [eventNames[0]] : [eventNames];
  const playerResult = await playerPool.query(querySql, queryParams);

  // Dedupe by canonical card identity (collapses Tradable + Untradable twins)
  // and then by playerId (prevents cross-sub-event duplicate player_ids).
  // Prefer complete artwork, then tradable card over untradable twin.
  const preferEntry = (existing, candidate) => {
    if (existing.missingArtwork && !candidate.missingArtwork) return candidate;
    if (!existing.missingArtwork && candidate.missingArtwork) return existing;
    if (existing.isUntradable && !candidate.isUntradable) return candidate;
    return existing;
  };
  const dedupedByIdentity = new Map();
  for (const row of playerResult.rows || []) {
    const entry = normalizePlayerEntry(row);
    if (!entry.playerId) continue;
    const key = buildCardIdentityKey(entry) || `id:${entry.playerId}`;
    const existing = dedupedByIdentity.get(key);
    dedupedByIdentity.set(key, existing ? preferEntry(existing, entry) : entry);
  }
  const dedupedMap = new Map();
  for (const entry of dedupedByIdentity.values()) {
    const existing = dedupedMap.get(entry.playerId);
    dedupedMap.set(entry.playerId, existing ? preferEntry(existing, entry) : entry);
  }

  const earlierDraftMap = {};
  const trimmedSeriesKey = typeof eventSeriesKey === 'string' ? eventSeriesKey.trim() : '';
  const earlierLetters = getEarlierDraftLetters(draftLetter);

  if (trimmedSeriesKey && earlierLetters.length > 0) {
    const runBlogQuery = resolveBlogQuery(options);
    const earlierResult = await runBlogQuery(
      `
        SELECT
          pe.draft_letter,
          per_p.player_id
        FROM pack_events pe
        JOIN pack_event_revision_players per_p
          ON per_p.revision_id = pe.active_revision_id
        WHERE pe.event_series_key = $1
          AND pe.draft_letter = ANY($2::text[])
          AND pe.active_revision_id IS NOT NULL
        ORDER BY pe.draft_letter ASC, per_p.player_id ASC
      `,
      [trimmedSeriesKey, earlierLetters]
    );

    const draftSetByPlayer = new Map();
    for (const row of earlierResult.rows || []) {
      const pid = String(row.player_id || '').trim();
      const letter = String(row.draft_letter || '').trim().toUpperCase();
      if (!pid || !letter) continue;
      let set = draftSetByPlayer.get(pid);
      if (!set) {
        set = new Set();
        draftSetByPlayer.set(pid, set);
      }
      set.add(letter);
    }

    for (const [pid, letterSet] of draftSetByPlayer.entries()) {
      earlierDraftMap[pid] = Array.from(letterSet).sort();
    }
  }

  const ordered = Array.from(dedupedMap.values()).sort(comparePlayersDeterministic);
  const resolvedOrdered = shouldResolveEntityNames(options)
    ? await enrichCardSnapshots(ordered, options)
    : ordered;
  const players = [];
  const excludedEarlierCards = [];

  for (const entry of resolvedOrdered) {
    const earlierDrafts = earlierDraftMap[entry.playerId];
    if (earlierDrafts && earlierDrafts.length > 0) {
      excludedEarlierCards.push({
        ...entry,
        earlierDrafts
      });
    } else {
      players.push({
        ...entry,
        earlierDrafts: []
      });
    }
  }

  return {
    players,
    excludedEarlierCards,
    earlierDraftMap
  };
}

/**
 * Load deduped valid-artwork rank=0 top-ranked players ordered by
 * ovr DESC, date_added DESC NULLS LAST, player_id ASC.
 */
export async function loadTopRankedPlayers({ limit = 50 } = {}, options = {}) {
  const safeLimit = Number(limit);
  if (!Number.isSafeInteger(safeLimit) || safeLimit < 1 || safeLimit > 500) {
    throw makeSourceError(400, 'INVALID_LIMIT', 'limit must be an integer between 1 and 500.');
  }

  const playerPool = resolvePlayerPool(options);
  // Overfetch so collapsing Tradable + Untradable twin cards still yields a full top-N pool.
  const fetchLimit = Math.min(500, safeLimit * 3);
  const result = await playerPool.query(
    `
      SELECT *
      FROM (
        SELECT DISTINCT ON (player_id::text) *
        FROM player_stats
        WHERE rank = 0
          AND ovr > 0
          AND card_background IS NOT NULL
          AND btrim(card_background) <> ''
          AND player_image IS NOT NULL
          AND btrim(player_image) <> ''
        ORDER BY player_id::text ASC, ovr DESC, date_added DESC NULLS LAST
      ) deduped
      ORDER BY ovr DESC, date_added DESC NULLS LAST, player_id::text ASC
      LIMIT $1
    `,
    [fetchLimit]
  );

  const dedupedMap = new Map();
  for (const row of result.rows || []) {
    const entry = normalizePlayerEntry(row);
    if (!entry.playerId || entry.missingArtwork) continue;
    const key = buildCardIdentityKey(entry) || `id:${entry.playerId}`;
    const existing = dedupedMap.get(key);
    if (!existing || (existing.isUntradable && !entry.isUntradable)) {
      dedupedMap.set(key, entry);
    }
  }

  const topList = Array.from(dedupedMap.values())
    .sort(comparePlayersDeterministic)
    .slice(0, safeLimit);
  return shouldResolveEntityNames(options)
    ? enrichCardSnapshots(topList, options)
    : topList;
}

/**
 * Load authoritative rank=0 card snapshots by player_id list (used by guest-import anti-tamper rebuild).
 */
export async function loadPlayersByIds(playerIds, options = {}) {
  const uniqueIds = Array.from(
    new Set(
      (Array.isArray(playerIds) ? playerIds : [])
        .map((id) => (id === undefined || id === null ? '' : String(id).trim()))
        .filter(Boolean)
    )
  );
  if (uniqueIds.length === 0) {
    return new Map();
  }

  const playerPool = resolvePlayerPool(options);
  const result = await playerPool.query(
    `
      SELECT *
      FROM player_stats
      WHERE rank = 0
        AND ovr > 0
        AND player_id::text = ANY($1::text[])
      ORDER BY player_id::text ASC, ovr DESC, date_added DESC NULLS LAST
    `,
    [uniqueIds]
  );

  const map = new Map();
  for (const row of result.rows || []) {
    const snapshot = buildCardSnapshot(row);
    if (!snapshot.playerId || !(snapshot.ovr > 0)) continue;
    const existing = map.get(snapshot.playerId);
    if (!existing) {
      map.set(snapshot.playerId, snapshot);
      continue;
    }
    if (!hasValidArtwork(existing) && hasValidArtwork(snapshot)) {
      map.set(snapshot.playerId, snapshot);
    }
  }

  if (!shouldResolveEntityNames(options) || map.size === 0) {
    return map;
  }
  const keys = Array.from(map.keys());
  const enriched = await enrichCardSnapshots(keys.map((k) => map.get(k)), options);
  const resolvedMap = new Map();
  for (let i = 0; i < keys.length; i += 1) {
    resolvedMap.set(keys[i], enriched[i]);
  }
  return resolvedMap;
}
