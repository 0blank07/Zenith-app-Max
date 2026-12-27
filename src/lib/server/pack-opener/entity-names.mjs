const DEFAULT_API_BASE_URL = process.env.ZENITH_API_BASE_URL || 'https://zenithfcm.com/api';
const ENTITY_CACHE_KEY = '__ZENITH_PACK_OPENER_ENTITY_NAME_CACHE__';
const HIT_TTL_MS = 6 * 60 * 60 * 1000;
const MISS_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 5000;
const SEARCH_TIMEOUT_MS = 8000;
const SEARCH_CONCURRENCY = 2;

const UNRESOLVED_RE = /^(?:unknown(?:\b|$)|(?:teamname|leaguename|nationname|program)_?\d*$|[\d_]+$)/i;
const ID_IN_PARENS_RE = /\(\s*(?:club|league|nation)\s+(\d+)\s*\)/i;
const ID_PREFIX_RE = /^(?:teamname|leaguename|nationname)_?(\d+)$/i;
const ID_IN_CDN_URL_RE = /(?:club|league|nation)-unknown-(?:club|league|nation)-(\d+)\.(?:png|webp|jpe?g)/i;

const IMAGE_FIELD_BY_ENTITY = Object.freeze({
  club: 'clubFlag',
  league: 'leagueImage',
  nation: 'nationFlag'
});

function getGlobalCache() {
  if (!globalThis[ENTITY_CACHE_KEY]) {
    globalThis[ENTITY_CACHE_KEY] = {
      byPlayerId: new Map(),
      byTypeId: new Map(),
      byNameMiss: new Map(),
      inFlight: new Map()
    };
  }
  return globalThis[ENTITY_CACHE_KEY];
}

export function clearEntityNameCache() {
  if (globalThis[ENTITY_CACHE_KEY]) {
    globalThis[ENTITY_CACHE_KEY].byPlayerId.clear();
    globalThis[ENTITY_CACHE_KEY].byTypeId.clear();
    globalThis[ENTITY_CACHE_KEY].byNameMiss.clear();
    globalThis[ENTITY_CACHE_KEY].inFlight.clear();
  }
}

function setBounded(map, key, value) {
  if (map.size >= MAX_CACHE_ENTRIES && !map.has(key)) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

function normalizeNameKey(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function cleanResolvedText(value) {
  if (value === null || value === undefined) return '';
  const text = String(value).trim();
  if (!text || UNRESOLVED_RE.test(text)) return '';
  return text;
}

export function isUnresolvedEntityName(value) {
  if (value === null || value === undefined) return true;
  const text = String(value).trim();
  return !text || UNRESOLVED_RE.test(text);
}

export function extractEntityIdFromSnapshot(snapshot, field) {
  if (!snapshot || typeof snapshot !== 'object') return '';
  const rawValue = String(snapshot[field] || '').trim();
  const parenMatch = rawValue.match(ID_IN_PARENS_RE);
  if (parenMatch) return parenMatch[1];
  const prefixMatch = rawValue.match(ID_PREFIX_RE);
  if (prefixMatch) return prefixMatch[1];
  if (/^\d+$/.test(rawValue)) return rawValue;

  const imgKey = IMAGE_FIELD_BY_ENTITY[field];
  const imgUrl = imgKey ? String(snapshot[imgKey] || '').trim() : '';
  const cdnMatch = imgUrl.match(ID_IN_CDN_URL_RE);
  if (cdnMatch) return cdnMatch[1];
  return '';
}

function applyCacheToSnapshot(snapshot, cache, nowMs) {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  const needClub = isUnresolvedEntityName(snapshot.club);
  const needLeague = isUnresolvedEntityName(snapshot.league);
  const needNation = isUnresolvedEntityName(snapshot.nation);
  if (!needClub && !needLeague && !needNation) {
    return snapshot;
  }

  let nextClub = snapshot.club;
  let nextLeague = snapshot.league;
  let nextNation = snapshot.nation;
  let changed = false;

  const playerId = String(snapshot.playerId || '').trim();
  const playerHit = playerId ? cache.byPlayerId.get(playerId) : null;
  if (playerHit && playerHit.expiresAt > nowMs) {
    if (needClub && playerHit.club) {
      nextClub = playerHit.club;
      changed = true;
    }
    if (needLeague && playerHit.league) {
      nextLeague = playerHit.league;
      changed = true;
    }
    if (needNation && playerHit.nation) {
      nextNation = playerHit.nation;
      changed = true;
    }
  }

  for (const field of ['club', 'league', 'nation']) {
    const current = field === 'club' ? nextClub : field === 'league' ? nextLeague : nextNation;
    if (!isUnresolvedEntityName(current)) continue;
    const entityId = extractEntityIdFromSnapshot(snapshot, field);
    if (!entityId) continue;
    const hit = cache.byTypeId.get(`${field}:${entityId}`);
    if (hit && hit.expiresAt > nowMs && hit.name) {
      if (field === 'club') nextClub = hit.name;
      else if (field === 'league') nextLeague = hit.name;
      else nextNation = hit.name;
      changed = true;
    }
  }

  if (!changed) return snapshot;
  // Never alter clubFlag, nationFlag, or leagueImage URLs — CDN assets use the original slugged names.
  return {
    ...snapshot,
    club: nextClub,
    league: nextLeague,
    nation: nextNation
  };
}

function recordLearnedNames(snapshot, resolved, cache, nowMs) {
  const playerId = String(snapshot?.playerId || '').trim();
  const club = cleanResolvedText(resolved?.club);
  const league = cleanResolvedText(resolved?.league);
  const nation = cleanResolvedText(resolved?.nation);
  if (!club && !league && !nation) return;

  const expiresAt = nowMs + HIT_TTL_MS;
  if (playerId) {
    const prev = cache.byPlayerId.get(playerId);
    setBounded(cache.byPlayerId, playerId, {
      club: club || prev?.club || '',
      league: league || prev?.league || '',
      nation: nation || prev?.nation || '',
      expiresAt
    });
  }

  for (const [field, name] of [['club', club], ['league', league], ['nation', nation]]) {
    if (!name) continue;
    const entityId = extractEntityIdFromSnapshot(snapshot, field);
    if (entityId) {
      setBounded(cache.byTypeId, `${field}:${entityId}`, { name, expiresAt });
    }
  }
}

function matchSearchResultForSnapshot(results, snapshot) {
  if (!Array.isArray(results) || results.length === 0) return null;
  const targetId = String(snapshot?.playerId || '').trim();
  if (targetId) {
    const exactId = results.find((row) => String(row?.player_id ?? row?.id ?? '').trim() === targetId);
    if (exactId) return exactId;
  }

  const targetName = normalizeNameKey(snapshot?.name);
  const targetOvr = Number(snapshot?.ovr) || 0;
  const targetEvent = normalizeNameKey(snapshot?.eventName);
  if (!targetName) return null;

  if (targetEvent && targetOvr > 0) {
    const exactTwin = results.find(
      (row) => normalizeNameKey(row?.name) === targetName
        && Number(row?.ovr) === targetOvr
        && normalizeNameKey(row?.event ?? row?.event_name) === targetEvent
    );
    if (exactTwin) return exactTwin;
  }

  if (targetOvr > 0) {
    const sameNameOvr = results.filter(
      (row) => normalizeNameKey(row?.name) === targetName && Number(row?.ovr) === targetOvr
    );
    if (sameNameOvr.length > 0) {
      const clubs = new Set(sameNameOvr.map((r) => cleanResolvedText(r?.team ?? r?.club)).filter(Boolean));
      const leagues = new Set(sameNameOvr.map((r) => cleanResolvedText(r?.league)).filter(Boolean));
      const nations = new Set(sameNameOvr.map((r) => cleanResolvedText(r?.nation_region ?? r?.nation)).filter(Boolean));
      if (clubs.size <= 1 && leagues.size <= 1 && nations.size <= 1) {
        return sameNameOvr[0];
      }
    }
  }

  return null;
}

async function fetchSearchResultsByName(name, { fetchImpl, baseUrl, timeoutMs }) {
  const endpoint = `${baseUrl}/players/search?q=${encodeURIComponent(name)}&limit=10`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });
    if (!res || !res.ok) return null;
    const payload = await res.json();
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.results)) return payload.results;
    if (Array.isArray(payload?.players)) return payload.players;
    if (Array.isArray(payload?.data)) return payload.data;
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const count = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (nextIdx < items.length) {
        const idx = nextIdx;
        nextIdx += 1;
        results[idx] = await worker(items[idx]);
      }
    })
  );
  return results;
}

/**
 * Resolve human-readable club, league, and nation names for snapshots whose
 * player_stats normalization fell back to "Unknown (club <id>)" etc.
 * Uses Zenith's existing /players/search API with caching and bounded concurrency.
 */
export async function enrichCardSnapshots(snapshots, options = {}) {
  if (!Array.isArray(snapshots) || snapshots.length === 0) {
    return Array.isArray(snapshots) ? snapshots : [];
  }

  const fetchImpl = options.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch : null);
  const baseUrl = String(options.baseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
  const timeoutMs = Number.isFinite(Number(options.timeoutMs)) ? Number(options.timeoutMs) : SEARCH_TIMEOUT_MS;
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const cache = options.cache || getGlobalCache();

  // First pass: satisfy from in-memory cache.
  const firstPass = snapshots.map((snap) => applyCacheToSnapshot(snap, cache, nowMs));

  if (!fetchImpl) {
    return firstPass;
  }

  // Group still-unresolved snapshots by search name so twins share one API call.
  const missingByName = new Map();
  for (const snap of firstPass) {
    if (!snap || typeof snap !== 'object') continue;
    const stillMissing = isUnresolvedEntityName(snap.club)
      || isUnresolvedEntityName(snap.league)
      || isUnresolvedEntityName(snap.nation);
    if (!stillMissing) continue;

    const rawName = String(snap.name || '').trim();
    const nameKey = normalizeNameKey(rawName);
    if (!nameKey || UNRESOLVED_RE.test(nameKey)) continue;

    const missExpiry = cache.byNameMiss.get(nameKey);
    if (missExpiry && missExpiry > nowMs) continue;

    let bucket = missingByName.get(nameKey);
    if (!bucket) {
      bucket = { queryName: rawName, snapshots: [] };
      missingByName.set(nameKey, bucket);
    }
    bucket.snapshots.push(snap);
  }

  if (missingByName.size === 0) {
    return firstPass;
  }

  const entries = Array.from(missingByName.entries());
  const workPromise = mapWithConcurrency(entries, SEARCH_CONCURRENCY, async ([nameKey, bucket]) => {
    const existingFlight = cache.inFlight.get(nameKey);
    if (existingFlight) {
      await existingFlight;
      return;
    }

    const job = (async () => {
      const rows = await fetchSearchResultsByName(bucket.queryName, { fetchImpl, baseUrl, timeoutMs });
      // Do not negative-cache transient network failures or timeouts.
      if (!rows) return;

      let matchedAny = false;
      const recordedAtMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
      for (const snap of bucket.snapshots) {
        const match = matchSearchResultForSnapshot(rows, snap);
        if (!match) continue;
        matchedAny = true;
        recordLearnedNames(snap, {
          club: match.team ?? match.club,
          league: match.league,
          nation: match.nation_region ?? match.nation
        }, cache, recordedAtMs);
      }

      if (!matchedAny) {
        setBounded(cache.byNameMiss, nameKey, recordedAtMs + MISS_TTL_MS);
      }
    })();

    cache.inFlight.set(nameKey, job);
    try {
      await job;
    } finally {
      if (cache.inFlight.get(nameKey) === job) {
        cache.inFlight.delete(nameKey);
      }
    }
  });

  const maxWaitMs = Number.isFinite(Number(options.maxWaitMs)) ? Number(options.maxWaitMs) : null;
  if (maxWaitMs !== null && maxWaitMs >= 0) {
    let waitTimer = null;
    await Promise.race([
      workPromise,
      new Promise((resolve) => {
        waitTimer = setTimeout(resolve, maxWaitMs);
      })
    ]);
    if (waitTimer) clearTimeout(waitTimer);
  } else {
    await workPromise;
  }

  // Final pass: apply both direct matches and newly learned (type, id) mappings.
  const applyAtMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  return firstPass.map((snap) => applyCacheToSnapshot(snap, cache, applyAtMs));
}

export async function enrichRecordsWithCardSnapshot(records, options = {}) {
  if (!Array.isArray(records) || records.length === 0) {
    return Array.isArray(records) ? records : [];
  }
  const snapshots = records.map((rec) => rec?.cardSnapshot || null);
  const enriched = await enrichCardSnapshots(snapshots, options);
  return records.map((rec, idx) => {
    if (!rec || typeof rec !== 'object') return rec;
    const nextSnap = enriched[idx];
    if (nextSnap === rec.cardSnapshot) return rec;
    return { ...rec, cardSnapshot: nextSnap };
  });
}

export function shouldResolveEntityNames(options = {}) {
  if (typeof options.resolveEntityNames === 'boolean') {
    return options.resolveEntityNames;
  }
  if (typeof options.fetchImpl === 'function') {
    return true;
  }
  // Avoid unexpected external fetches inside unit tests that inject fake DB runners.
  return !options.query && !options.withTransaction && !options.playerPool;
}
