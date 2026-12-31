import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import {
  buildCardIdentityKey,
  parseSourceEventNames,
  formatSourceEventNames
} from '../src/lib/pack-opener/constants.mjs';
import {
  listSourcePlayerEvents,
  loadSourceEventPlayers,
  loadTopRankedPlayers,
  loadPlayersByIds
} from '../src/lib/server/pack-opener/source-events.mjs';
import {
  PackOpenerError,
  listPublicPackEvents,
  getPublicPackEventBySlug,
  getActiveExtraTimePools,
  getUserPackOpenerState,
  getUserPackPullHistory,
  openDraftPacks,
  openExtraTimePick,
  claimExtraTimePick,
  executeExchange,
  softDeleteInventoryItems,
  restoreInventoryItem,
  importGuestCollection,
  createPackEventWithRevision,
  publishNewPackEventRevision,
  setPackEventPauseState,
  refreshExtraTimePoolRevision,
  listAdminPackEvents,
  getAdminPackEvent
} from '../src/lib/server/pack-opener/repository.mjs';

const NOW = new Date('2026-12-22T12:00:00.000Z');
const TODAY = '2026-12-22';

function makePlayerRow(overrides = {}) {
  const playerId = String(overrides.player_id ?? overrides.playerId ?? '1001');
  const ovr = overrides.ovr ?? 110;
  return {
    id: overrides.id ?? `rec-${playerId}`,
    player_id: playerId,
    name: overrides.name ?? `Player ${playerId}`,
    ovr,
    position: overrides.position ?? 'ST',
    alternate_position: overrides.alternate_position ?? '',
    event: overrides.event ?? 'Winter Wonders',
    nation_region: overrides.nation_region ?? 'France',
    team: overrides.team ?? 'Real Madrid',
    league: overrides.league ?? 'La Liga',
    card_background: Object.hasOwn(overrides, 'card_background')
      ? overrides.card_background
      : `https://cdn.example/bg/${playerId}.png`,
    player_image: Object.hasOwn(overrides, 'player_image')
      ? overrides.player_image
      : `https://cdn.example/players/${playerId}.png`,
    nation_flag: 'https://cdn.example/flags/fr.png',
    club_flag: 'https://cdn.example/clubs/rm.png',
    league_image: 'https://cdn.example/leagues/ll.png',
    color_rating: '#ffffff',
    color_position: '#ffffff',
    color_name: '#ffffff',
    rank: overrides.rank ?? 0,
    is_untradable: overrides.is_untradable ?? false,
    date_added: overrides.date_added ?? '2026-12-20T00:00:00.000Z'
  };
}

function makeSnapshot(playerId, ovr = 110, position = 'ST', eventName = 'Winter Wonders') {
  return {
    playerId: String(playerId),
    name: `Player ${playerId}`,
    ovr,
    position,
    alternatePosition: '',
    eventName,
    nation: 'France',
    club: 'Real Madrid',
    league: 'La Liga',
    cardBackground: `https://cdn.example/bg/${playerId}.png`,
    playerImage: `https://cdn.example/players/${playerId}.png`,
    nationFlag: 'https://cdn.example/flags/fr.png',
    clubFlag: 'https://cdn.example/clubs/rm.png',
    leagueImage: 'https://cdn.example/leagues/ll.png',
    colorRating: '#ffffff',
    colorPosition: '#ffffff',
    colorName: '#ffffff',
    isUntradable: false
  };
}

function createFakePlayerPool(rows) {
  const queries = [];
  return {
    queries,
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      queries.push({ sql: normalized, params });

      if (normalized.includes('GROUP BY event')) {
        const hasFilter = normalized.includes('ILIKE');
        const pattern = hasFilter ? String(params[0] || '') : '';
        const limit = Number(hasFilter ? params[1] : params[0]);
        const likeRegex = hasFilter
          ? new RegExp(
              `^${pattern
                .replace(/\\\\/g, '\u0000BSL\u0000')
                .replace(/\\%/g, '\u0000PCT\u0000')
                .replace(/\\_/g, '\u0000UND\u0000')
                .replace(/%/g, '\u0000ANY\u0000')
                .replace(/_/g, '\u0000ONE\u0000')
                .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                .replace(/\u0000ANY\u0000/g, '.*')
                .replace(/\u0000ONE\u0000/g, '.')
                .replace(/\u0000PCT\u0000/g, '%')
                .replace(/\u0000UND\u0000/g, '_')
                .replace(/\u0000BSL\u0000/g, '\\\\')}$`,
              'i'
            )
          : null;

        const map = new Map();
        for (const row of rows) {
          if (Number(row.rank) !== 0) continue;
          const ev = String(row.event || '').trim();
          if (!ev) continue;
          if (likeRegex && !likeRegex.test(ev)) continue;
          if (!map.has(ev)) map.set(ev, new Set());
          map.get(ev).add(String(row.player_id));
        }

        const out = Array.from(map.entries())
          .map(([event, set]) => ({ event, card_count: set.size }))
          .sort((a, b) => (b.card_count !== a.card_count ? b.card_count - a.card_count : a.event.localeCompare(b.event)))
          .slice(0, limit);
        return { rows: out, rowCount: out.length };
      }

      if (
        normalized.includes('WHERE rank = 0 AND event = $1')
        || normalized.includes('WHERE rank = 0 AND event = ANY($1::text[])')
      ) {
        const eventSet = new Set(Array.isArray(params[0]) ? params[0] : [params[0]]);
        const out = rows
          .filter((r) => Number(r.rank) === 0 && eventSet.has(r.event))
          .sort((a, b) => {
            if (b.ovr !== a.ovr) return b.ovr - a.ovr;
            const ad = a.date_added ? Date.parse(a.date_added) : -Infinity;
            const bd = b.date_added ? Date.parse(b.date_added) : -Infinity;
            if (bd !== ad) return bd - ad;
            return String(a.player_id).localeCompare(String(b.player_id));
          });
        return { rows: out.map((r) => ({ ...r })), rowCount: out.length };
      }

      if (normalized.includes('DISTINCT ON (player_id::text)') && normalized.includes('FROM player_stats')) {
        const limit = Number(params[0]);
        const valid = rows
          .filter((r) => Number(r.rank) === 0 && Number(r.ovr) > 0 && r.card_background && String(r.card_background).trim() && r.player_image && String(r.player_image).trim())
          .sort((a, b) => {
            if (b.ovr !== a.ovr) return b.ovr - a.ovr;
            const ad = a.date_added ? Date.parse(a.date_added) : -Infinity;
            const bd = b.date_added ? Date.parse(b.date_added) : -Infinity;
            if (bd !== ad) return bd - ad;
            return String(a.player_id).localeCompare(String(b.player_id));
          });
        const seen = new Set();
        const deduped = [];
        for (const r of valid) {
          const pid = String(r.player_id);
          if (seen.has(pid)) continue;
          seen.add(pid);
          deduped.push({ ...r });
          if (deduped.length >= limit) break;
        }
        return { rows: deduped, rowCount: deduped.length };
      }

      if (normalized.includes('player_id::text = ANY($1::text[])')) {
        const ids = new Set((params[0] || []).map(String));
        const requirePositiveOvr = normalized.includes('ovr > 0');
        const out = rows
          .filter((r) => (
            Number(r.rank) === 0
            && (!requirePositiveOvr || Number(r.ovr) > 0)
            && ids.has(String(r.player_id))
          ))
          .sort((a, b) => {
            const cmp = String(a.player_id).localeCompare(String(b.player_id));
            if (cmp !== 0) return cmp;
            return b.ovr - a.ovr;
          });
        return { rows: out.map((r) => ({ ...r })), rowCount: out.length };
      }

      throw new Error(`Unexpected playerPool query: ${normalized}`);
    }
  };
}

function deepClone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function createFakeBlogDb() {
  let state = {
    pack_events: [],
    pack_event_revisions: [],
    pack_event_revision_players: [],
    extra_time_pool_revisions: [],
    extra_time_pool_revision_players: [],
    pack_user_wallets: [],
    pack_user_pity: [],
    pack_pending_picks: [],
    pack_inventory_items: [],
    pack_pull_history: [],
    pack_idempotency_ledger: []
  };

  const eventsLog = [];
  const walletLocks = new Map();
  let seq = 0;

  function nextUuid() {
    seq += 1;
    return `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
  }

  async function acquireLock(lockSet, userId) {
    if (lockSet.has(userId)) return;
    while (walletLocks.has(userId)) {
      await walletLocks.get(userId);
    }
    let release;
    const promise = new Promise((resolve) => {
      release = resolve;
    });
    walletLocks.set(userId, promise);
    lockSet.set(userId, () => {
      walletLocks.delete(userId);
      release();
    });
  }

  function releaseLocks(lockSet) {
    for (const release of lockSet.values()) {
      release();
    }
    lockSet.clear();
  }

  function toIso(value) {
    if (value === null || value === undefined) return null;
    return value instanceof Date ? value.toISOString() : String(value);
  }

  function toDateStr(value) {
    if (value === null || value === undefined) return null;
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    return String(value).slice(0, 10);
  }

  function parseInsertValues(normalized, params) {
    const match = normalized.match(/\(([^)]+)\)\s+VALUES\s*\((.+)\)(?:\s+RETURNING\b|$)/i);
    if (!match) {
      throw new Error(`Unable to parse INSERT statement: ${normalized}`);
    }
    const columns = match[1].split(',').map((c) => c.trim());
    const rawValues = match[2].split(',').map((v) => v.trim());
    const record = {};
    for (let i = 0; i < columns.length; i += 1) {
      const col = columns[i];
      const expr = rawValues[i];
      const paramMatch = expr.match(/^\$(\d+)(?:::(\w+))?$/);
      if (paramMatch) {
        const val = params[Number(paramMatch[1]) - 1];
        record[col] = paramMatch[2] === 'jsonb' ? (val === null ? null : JSON.parse(val)) : val;
      } else if (/^NULL$/i.test(expr)) {
        record[col] = null;
      } else if (/^TRUE$/i.test(expr)) {
        record[col] = true;
      } else if (/^FALSE$/i.test(expr)) {
        record[col] = false;
      } else if (/^'([^']*)'$/.test(expr)) {
        record[col] = expr.slice(1, -1);
      } else if (/^-?\d+$/.test(expr)) {
        record[col] = Number(expr);
      } else {
        throw new Error(`Unhandled INSERT value expression "${expr}" for ${col}`);
      }
    }
    return record;
  }

  async function executeQuery(targetState, sql, params = [], txContext = null) {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    eventsLog.push({ sql: normalized, params: deepClone(params) });

    if (normalized === 'BEGIN' || normalized === 'COMMIT' || normalized === 'ROLLBACK') {
      return { rows: [], rowCount: 0 };
    }

    // pack_user_wallets
    if (normalized.startsWith('INSERT INTO pack_user_wallets')) {
      const userId = params[0];
      const existing = targetState.pack_user_wallets.find((w) => w.user_id === userId);
      if (existing) {
        return { rows: [], rowCount: 0 };
      }
      const row = {
        user_id: userId,
        daily_grant: params[1],
        max_vouchers: params[2],
        welcome_bonus_claimed: false,
        vouchers_remaining: 0,
        last_grant_date_utc: null,
        pick_reset_date_utc: null,
        top50_used_today: 0,
        top100_used_today: 0,
        guest_migrated_at: null,
        total_pulls: 0,
        total_vouchers_spent: 0,
        top50_openings: 0,
        top100_openings: 0,
        pool_a_hits: 0,
        pool_b_hits: 0,
        pool_c_hits: 0,
        total_duplicates_received: 0,
        best_ovr: 0,
        best_ovr_snapshot: null,
        rarest_base_odds_ppm: null,
        rarest_pull_snapshot: null,
        best_10x_score: null,
        best_10x_opening_json: null,
        sum_pulls_to_a: 0,
        a_cycles_completed: 0,
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString()
      };
      targetState.pack_user_wallets.push(row);
      return { rows: [deepClone(row)], rowCount: 1 };
    }

    if (normalized.includes('FROM pack_user_wallets WHERE user_id = $1 FOR UPDATE')) {
      const userId = params[0];
      if (txContext) {
        await acquireLock(txContext.lockSet, userId);
        // Capture rollback snapshot after acquiring the wallet row lock so a
        // waiting transaction never rolls back a winner's committed writes.
        txContext.snapshot = deepClone(state);
      }
      const locked = state.pack_user_wallets.find((w) => w.user_id === userId);
      return { rows: locked ? [deepClone(locked)] : [], rowCount: locked ? 1 : 0 };
    }

    if (normalized.startsWith('UPDATE pack_user_wallets SET')) {
      const userId = params[params.length - 1];
      const row = targetState.pack_user_wallets.find((w) => w.user_id === userId);
      if (!row) return { rows: [], rowCount: 0 };

      if (normalized.includes('guest_migrated_at = $')) {
        row.vouchers_remaining = params[0];
        row.welcome_bonus_claimed = Boolean(params[1]);
        row.last_grant_date_utc = toDateStr(params[2]);
        row.guest_migrated_at = toIso(params[3]);
      } else if (normalized.includes('welcome_bonus_claimed = $1')) {
        row.welcome_bonus_claimed = Boolean(params[0]);
        row.vouchers_remaining = params[1];
        row.last_grant_date_utc = toDateStr(params[2]);
        row.pick_reset_date_utc = toDateStr(params[3]);
        row.top50_used_today = params[4];
        row.top100_used_today = params[5];
      } else if (normalized.includes('top50_openings = top50_openings +')) {
        row.vouchers_remaining = params[0];
        row.total_vouchers_spent += params[1];
        row.top50_used_today = params[2];
        row.top50_openings += params[3];
        row.top100_used_today = params[4];
        row.top100_openings += params[5];
      } else if (normalized.includes('best_10x_score = $')) {
        row.vouchers_remaining = params[0];
        row.total_pulls += params[1];
        row.total_vouchers_spent += params[2];
        row.pool_a_hits += params[3];
        row.pool_b_hits += params[4];
        row.pool_c_hits += params[5];
        row.total_duplicates_received += params[6];
        row.best_ovr = params[7];
        row.best_ovr_snapshot = params[8] ? JSON.parse(params[8]) : null;
        row.rarest_base_odds_ppm = params[9];
        row.rarest_pull_snapshot = params[10] ? JSON.parse(params[10]) : null;
        row.best_10x_score = params[11] !== null ? String(params[11]) : null;
        row.best_10x_opening_json = params[12] ? JSON.parse(params[12]) : null;
        row.sum_pulls_to_a += params[13];
        row.a_cycles_completed += params[14];
      } else if (normalized.includes('total_pulls = total_pulls + $1')) {
        row.total_pulls += params[0];
        row.pool_a_hits += params[1];
        row.pool_b_hits += params[2];
        row.pool_c_hits += params[3];
        row.total_duplicates_received += params[4];
        row.best_ovr = params[5];
        row.best_ovr_snapshot = params[6] ? JSON.parse(params[6]) : null;
        row.rarest_base_odds_ppm = params[7];
        row.rarest_pull_snapshot = params[8] ? JSON.parse(params[8]) : null;
      } else {
        throw new Error(`Unhandled UPDATE pack_user_wallets: ${normalized}`);
      }
      row.updated_at = NOW.toISOString();
      return { rows: [deepClone(row)], rowCount: 1 };
    }

    // pack_idempotency_ledger
    if (normalized.includes('FROM pack_idempotency_ledger')) {
      const [userId, key] = params;
      const row = targetState.pack_idempotency_ledger.find(
        (r) => r.user_id === userId && r.idempotency_key === key
      );
      return { rows: row ? [deepClone(row)] : [], rowCount: row ? 1 : 0 };
    }

    if (normalized.startsWith('INSERT INTO pack_idempotency_ledger')) {
      const row = {
        user_id: params[0],
        idempotency_key: params[1],
        action: params[2],
        request_hash: params[3],
        response_json: JSON.parse(params[4]),
        created_at: NOW.toISOString()
      };
      targetState.pack_idempotency_ledger.push(row);
      return { rows: [deepClone(row)], rowCount: 1 };
    }

    // pack_events
    if (normalized.startsWith('INSERT INTO pack_events')) {
      const row = {
        id: nextUuid(),
        slug: params[0],
        name: params[1],
        source_player_event: params[2],
        event_series_key: params[3],
        draft_letter: params[4],
        draft_type: params[5],
        pity_group_id: params[6],
        source: params[7],
        status: params[8],
        pause_reason: null,
        paused_at: null,
        paused_by: null,
        active_revision_id: null,
        theme_gradient: params[9],
        pack_image_url: params[10],
        start_at: toIso(params[11]),
        expires_at: toIso(params[12]),
        sort_priority: params[13],
        created_by: params[14],
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString()
      };
      targetState.pack_events.push(row);
      return { rows: [deepClone(row)], rowCount: 1 };
    }

    if (normalized.startsWith('SELECT') && normalized.includes('FROM pack_events pe') && normalized.includes('JOIN pack_event_revision_players per_p')) {
      const [seriesKey, draftLetters] = params;
      const letterSet = new Set(draftLetters);
      const out = [];
      for (const pe of targetState.pack_events) {
        if (pe.event_series_key !== seriesKey) continue;
        if (!letterSet.has(pe.draft_letter)) continue;
        if (!pe.active_revision_id) continue;
        for (const p of targetState.pack_event_revision_players) {
          if (p.revision_id === pe.active_revision_id) {
            out.push({ draft_letter: pe.draft_letter, player_id: p.player_id });
          }
        }
      }
      return { rows: out, rowCount: out.length };
    }

    if (normalized.includes('JOIN pack_event_revisions per ON per.id = pe.active_revision_id') && normalized.includes('pe.pity_group_id = ANY($1::text[])')) {
      const groupSet = new Set(params[0] || []);
      const seen = new Set();
      const out = [];
      for (const pe of targetState.pack_events) {
        if (!groupSet.has(pe.pity_group_id) || !pe.active_revision_id || seen.has(pe.pity_group_id)) continue;
        const rev = targetState.pack_event_revisions.find((r) => r.id === pe.active_revision_id);
        if (!rev) continue;
        seen.add(pe.pity_group_id);
        out.push({
          pity_group_id: pe.pity_group_id,
          guarantee_a: rev.guarantee_a,
          guarantee_b: rev.guarantee_b
        });
      }
      return { rows: out, rowCount: out.length };
    }

    if (normalized.includes('FROM pack_events WHERE id = $1')) {
      const row = targetState.pack_events.find((e) => e.id === params[0]);
      return { rows: row ? [deepClone(row)] : [], rowCount: row ? 1 : 0 };
    }

    if (normalized.includes('FROM pack_events WHERE slug = $1')) {
      const row = targetState.pack_events.find((e) => e.slug === params[0] && e.status !== 'draft');
      return { rows: row ? [deepClone(row)] : [], rowCount: row ? 1 : 0 };
    }

    if (normalized.includes('FROM pack_events pe LEFT JOIN pack_event_revisions per')) {
      const out = targetState.pack_events
        .filter((pe) => (normalized.includes("status <> 'draft'") ? pe.status !== 'draft' : true))
        .map((pe) => {
          const rev = pe.active_revision_id
            ? targetState.pack_event_revisions.find((r) => r.id === pe.active_revision_id)
            : null;
          const revPlayers = rev
            ? targetState.pack_event_revision_players.filter((p) => p.revision_id === rev.id)
            : [];
          return {
            ...pe,
            revision_number: rev ? rev.revision_number : null,
            prob_a_ppm: rev ? rev.prob_a_ppm : null,
            prob_b_ppm: rev ? rev.prob_b_ppm : null,
            prob_c_ppm: rev ? rev.prob_c_ppm : null,
            effective_prob_a_ppm: rev ? rev.effective_prob_a_ppm : null,
            effective_prob_b_ppm: rev ? rev.effective_prob_b_ppm : null,
            effective_prob_c_ppm: rev ? rev.effective_prob_c_ppm : null,
            guarantee_a: rev ? rev.guarantee_a : null,
            guarantee_b: rev ? rev.guarantee_b : null,
            tradable_chance_ppm: rev ? rev.tradable_chance_ppm : null,
            bonus_coins: rev ? rev.bonus_coins : null,
            count_a: revPlayers.filter((p) => p.pool === 'A').length,
            count_b: revPlayers.filter((p) => p.pool === 'B').length,
            count_c: revPlayers.filter((p) => p.pool === 'C').length,
            max_ovr_count: revPlayers.filter((p) => p.is_max_ovr).length
          };
        });
      return { rows: deepClone(out), rowCount: out.length };
    }

    if (normalized.startsWith('UPDATE pack_events SET active_revision_id = $1')) {
      const [revId, eventId] = params;
      const rev = targetState.pack_event_revisions.find((r) => r.id === revId && r.event_id === eventId);
      const ev = targetState.pack_events.find((e) => e.id === eventId);
      if (!ev || !rev) return { rows: [], rowCount: 0 };
      ev.active_revision_id = revId;
      if (params.length >= 3 && params[2]) {
        ev.status = params[2];
      }
      ev.updated_at = NOW.toISOString();
      return { rows: [deepClone(ev)], rowCount: 1 };
    }

    if (normalized.startsWith('UPDATE pack_events SET status = $1')) {
      const [status, reason, pausedAt, pausedBy, eventId] = params;
      const ev = targetState.pack_events.find((e) => e.id === eventId);
      if (!ev) return { rows: [], rowCount: 0 };
      ev.status = status;
      ev.pause_reason = reason;
      ev.paused_at = toIso(pausedAt);
      ev.paused_by = pausedBy;
      ev.updated_at = NOW.toISOString();
      return { rows: [deepClone(ev)], rowCount: 1 };
    }

    // pack_event_revisions
    if (normalized.includes('COALESCE(MAX(revision_number), 0)::int + 1') && normalized.includes('FROM pack_event_revisions')) {
      const revs = targetState.pack_event_revisions.filter((r) => r.event_id === params[0]);
      const maxRev = revs.reduce((m, r) => Math.max(m, r.revision_number), 0);
      return { rows: [{ next_rev: maxRev + 1 }], rowCount: 1 };
    }

    if (normalized.startsWith('INSERT INTO pack_event_revisions')) {
      const row = {
        id: nextUuid(),
        event_id: params[0],
        revision_number: params[1],
        prob_a_ppm: params[2],
        prob_b_ppm: params[3],
        prob_c_ppm: params[4],
        guarantee_a: params[5],
        guarantee_b: params[6],
        ovr_decay_a: params[7],
        ovr_decay_b: params[8],
        ovr_decay_c: params[9],
        tradable_chance_ppm: params[10],
        bonus_coins: String(params[11]),
        pity_migration_policy: params[12],
        effective_prob_a_ppm: params[13],
        effective_prob_b_ppm: params[14],
        effective_prob_c_ppm: params[15],
        published_by: params[16],
        published_at: NOW.toISOString(),
        created_at: NOW.toISOString()
      };
      targetState.pack_event_revisions.push(row);
      return { rows: [deepClone(row)], rowCount: 1 };
    }

    if (normalized.includes('FROM pack_event_revisions WHERE id = $1 AND event_id = $2')) {
      const row = targetState.pack_event_revisions.find((r) => r.id === params[0] && r.event_id === params[1]);
      return { rows: row ? [deepClone(row)] : [], rowCount: row ? 1 : 0 };
    }

    if (normalized.includes('FROM pack_event_revisions WHERE event_id = $1')) {
      const rows = targetState.pack_event_revisions
        .filter((r) => r.event_id === params[0])
        .sort((a, b) => b.revision_number - a.revision_number);
      return { rows: deepClone(rows), rowCount: rows.length };
    }

    // pack_event_revision_players
    if (normalized.startsWith('INSERT INTO pack_event_revision_players')) {
      const row = {
        id: nextUuid(),
        revision_id: params[0],
        player_id: params[1],
        pool: params[2],
        ovr: params[3],
        position: params[4],
        is_max_ovr: Boolean(params[5]),
        weight_ppm: params[6],
        card_snapshot_json: JSON.parse(params[7]),
        created_at: NOW.toISOString()
      };
      targetState.pack_event_revision_players.push(row);
      return { rows: [deepClone(row)], rowCount: 1 };
    }

    if (normalized.includes('FROM pack_event_revision_players WHERE revision_id = $1')) {
      const rows = targetState.pack_event_revision_players.filter((p) => p.revision_id === params[0]);
      return { rows: deepClone(rows), rowCount: rows.length };
    }

    // extra_time_pool_revisions
    if (normalized.includes('COALESCE(MAX(revision_number), 0)::int + 1') && normalized.includes('FROM extra_time_pool_revisions')) {
      const revs = targetState.extra_time_pool_revisions.filter((r) => r.pool_type === params[0]);
      const maxRev = revs.reduce((m, r) => Math.max(m, r.revision_number), 0);
      return { rows: [{ next_rev: maxRev + 1 }], rowCount: 1 };
    }

    if (normalized.startsWith('UPDATE extra_time_pool_revisions SET is_active = FALSE')) {
      for (const r of targetState.extra_time_pool_revisions) {
        if (r.pool_type === params[0] && r.is_active) r.is_active = false;
      }
      return { rows: [], rowCount: 0 };
    }

    if (normalized.startsWith('INSERT INTO extra_time_pool_revisions')) {
      const row = {
        id: nextUuid(),
        pool_type: params[0],
        revision_number: params[1],
        pool_size: params[2],
        cost_vouchers: params[3],
        daily_limit: params[4],
        ovr_decay: params[5],
        is_active: true,
        published_by: params[6],
        published_at: NOW.toISOString(),
        created_at: NOW.toISOString()
      };
      targetState.extra_time_pool_revisions.push(row);
      return { rows: [deepClone(row)], rowCount: 1 };
    }

    if (normalized.includes('FROM extra_time_pool_revisions WHERE pool_type = $1 AND is_active = TRUE')) {
      const row = targetState.extra_time_pool_revisions.find((r) => r.pool_type === params[0] && r.is_active);
      return { rows: row ? [deepClone(row)] : [], rowCount: row ? 1 : 0 };
    }

    if (normalized.includes('FROM extra_time_pool_revisions WHERE is_active = TRUE')) {
      const rows = targetState.extra_time_pool_revisions
        .filter((r) => r.is_active)
        .sort((a, b) => a.pool_size - b.pool_size);
      return { rows: deepClone(rows), rowCount: rows.length };
    }

    // extra_time_pool_revision_players
    if (normalized.startsWith('INSERT INTO extra_time_pool_revision_players')) {
      const row = {
        id: nextUuid(),
        pool_revision_id: params[0],
        player_id: params[1],
        rank_order: params[2],
        ovr: params[3],
        position: params[4],
        weight_ppm: params[5],
        card_snapshot_json: JSON.parse(params[6]),
        created_at: NOW.toISOString()
      };
      targetState.extra_time_pool_revision_players.push(row);
      return { rows: [deepClone(row)], rowCount: 1 };
    }

    if (normalized.includes('FROM extra_time_pool_revision_players WHERE pool_revision_id = $1')) {
      const rows = targetState.extra_time_pool_revision_players
        .filter((p) => p.pool_revision_id === params[0])
        .sort((a, b) => (b.ovr !== a.ovr ? b.ovr - a.ovr : a.rank_order - b.rank_order));
      return { rows: deepClone(rows), rowCount: rows.length };
    }

    // pack_user_pity
    if (normalized.includes('FROM pack_user_pity WHERE user_id = $1 AND pity_group_id = $2')) {
      const row = targetState.pack_user_pity.find((p) => p.user_id === params[0] && p.pity_group_id === params[1]);
      return { rows: row ? [deepClone(row)] : [], rowCount: row ? 1 : 0 };
    }

    if (normalized.includes('FROM pack_user_pity WHERE user_id = $1')) {
      const rows = targetState.pack_user_pity.filter((p) => p.user_id === params[0]);
      return { rows: deepClone(rows), rowCount: rows.length };
    }

    if (normalized.startsWith('INSERT INTO pack_user_pity') && normalized.includes('DO NOTHING')) {
      const [userId, groupId, aLeft, bLeft] = params;
      const exists = targetState.pack_user_pity.find((p) => p.user_id === userId && p.pity_group_id === groupId);
      if (exists) return { rows: [], rowCount: 0 };
      const row = {
        user_id: userId,
        pity_group_id: groupId,
        pity_a_left: aLeft,
        pity_b_left: bLeft,
        pulls_since_last_a: 0,
        total_group_pulls: 0,
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString()
      };
      targetState.pack_user_pity.push(row);
      return { rows: [deepClone(row)], rowCount: 1 };
    }

    if (normalized.startsWith('INSERT INTO pack_user_pity') && normalized.includes('DO UPDATE')) {
      const [userId, groupId, aLeft, bLeft, sinceA, totalGroup] = params;
      let row = targetState.pack_user_pity.find((p) => p.user_id === userId && p.pity_group_id === groupId);
      if (row) {
        row.pity_a_left = aLeft;
        row.pity_b_left = bLeft;
        row.pulls_since_last_a = sinceA;
        row.total_group_pulls = totalGroup;
        row.updated_at = NOW.toISOString();
      } else {
        row = {
          user_id: userId,
          pity_group_id: groupId,
          pity_a_left: aLeft,
          pity_b_left: bLeft,
          pulls_since_last_a: sinceA,
          total_group_pulls: totalGroup,
          created_at: NOW.toISOString(),
          updated_at: NOW.toISOString()
        };
        targetState.pack_user_pity.push(row);
      }
      return { rows: [deepClone(row)], rowCount: 1 };
    }

    if (normalized.startsWith('UPDATE pack_user_pity SET pity_a_left = LEAST')) {
      const [groupId, newA, newB] = params;
      let affected = 0;
      for (const p of targetState.pack_user_pity) {
        if (p.pity_group_id === groupId && (p.pity_a_left > newA || p.pity_b_left > newB)) {
          p.pity_a_left = Math.min(p.pity_a_left, newA);
          p.pity_b_left = Math.min(p.pity_b_left, newB);
          p.updated_at = NOW.toISOString();
          affected += 1;
        }
      }
      return { rows: [], rowCount: affected };
    }

    if (normalized.startsWith('UPDATE pack_user_pity SET pity_a_left = $2')) {
      const [groupId, newA, newB] = params;
      let affected = 0;
      for (const p of targetState.pack_user_pity) {
        if (p.pity_group_id === groupId) {
          p.pity_a_left = newA;
          p.pity_b_left = newB;
          p.pulls_since_last_a = 0;
          p.updated_at = NOW.toISOString();
          affected += 1;
        }
      }
      return { rows: [], rowCount: affected };
    }

    // pack_pending_picks
    if (normalized.includes('FROM pack_pending_picks WHERE user_id = $1 AND pool_type = $2 AND claimed_at IS NULL')) {
      const row = targetState.pack_pending_picks.find(
        (p) => p.user_id === params[0] && p.pool_type === params[1] && p.claimed_at === null
      );
      return { rows: row ? [deepClone(row)] : [], rowCount: row ? 1 : 0 };
    }

    if (normalized.includes('FROM pack_pending_picks WHERE user_id = $1 AND claimed_at IS NULL')) {
      const rows = targetState.pack_pending_picks.filter(
        (p) => p.user_id === params[0] && p.claimed_at === null
      );
      return { rows: deepClone(rows), rowCount: rows.length };
    }

    if (normalized.includes('FROM pack_pending_picks WHERE id = $1 AND user_id = $2')) {
      const row = targetState.pack_pending_picks.find((p) => p.id === params[0] && p.user_id === params[1]);
      return { rows: row ? [deepClone(row)] : [], rowCount: row ? 1 : 0 };
    }

    if (normalized.startsWith('INSERT INTO pack_pending_picks')) {
      const row = {
        id: nextUuid(),
        user_id: params[0],
        pool_type: params[1],
        pool_revision_id: params[2],
        choices_json: JSON.parse(params[3]),
        claimed_player_id: null,
        claimed_at: null,
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString()
      };
      targetState.pack_pending_picks.push(row);
      return { rows: [deepClone(row)], rowCount: 1 };
    }

    if (normalized.startsWith('UPDATE pack_pending_picks SET claimed_player_id = $1')) {
      const [playerId, claimedAt, id, userId] = params;
      const row = targetState.pack_pending_picks.find((p) => p.id === id && p.user_id === userId);
      if (!row) return { rows: [], rowCount: 0 };
      row.claimed_player_id = playerId;
      row.claimed_at = toIso(claimedAt);
      row.updated_at = NOW.toISOString();
      return { rows: [deepClone(row)], rowCount: 1 };
    }

    // pack_inventory_items
    if (normalized.includes('COUNT(*)::int AS count FROM pack_inventory_items WHERE user_id = $1 AND deleted_at IS NULL')) {
      const count = targetState.pack_inventory_items.filter(
        (i) => i.user_id === params[0] && i.deleted_at === null
      ).length;
      return { rows: [{ count }], rowCount: 1 };
    }

    if (normalized.includes('FROM pack_inventory_items WHERE id = ANY($1::uuid[]) AND user_id = $2 AND deleted_at IS NULL')) {
      const ids = new Set(params[0] || []);
      const rows = targetState.pack_inventory_items.filter(
        (i) => i.user_id === params[1] && ids.has(i.id) && i.deleted_at === null
      );
      return { rows: deepClone(rows), rowCount: rows.length };
    }

    if (normalized.includes('FROM pack_inventory_items WHERE id = $1 AND user_id = $2')) {
      const row = targetState.pack_inventory_items.find((i) => i.id === params[0] && i.user_id === params[1]);
      return { rows: row ? [deepClone(row)] : [], rowCount: row ? 1 : 0 };
    }

    if (normalized.includes('FROM pack_inventory_items WHERE user_id = $1 AND deleted_at IS NULL')) {
      const rows = targetState.pack_inventory_items
        .filter((i) => i.user_id === params[0] && i.deleted_at === null)
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
      return { rows: deepClone(rows), rowCount: rows.length };
    }

    if (normalized.startsWith('INSERT INTO pack_inventory_items')) {
      const parsed = parseInsertValues(normalized, params);
      const row = {
        id: nextUuid(),
        user_id: parsed.user_id,
        source_event_id: parsed.source_event_id ?? null,
        source_revision_id: parsed.source_revision_id ?? null,
        source_label: parsed.source_label ?? '',
        player_id: parsed.player_id,
        pool: parsed.pool,
        ovr: parsed.ovr,
        position: parsed.position ?? '',
        is_tradable: Boolean(parsed.is_tradable),
        acquired_via: parsed.acquired_via,
        card_snapshot_json: parsed.card_snapshot_json,
        deleted_at: null,
        created_at: new Date(NOW.getTime() + seq).toISOString()
      };
      targetState.pack_inventory_items.push(row);
      return { rows: [deepClone(row)], rowCount: 1 };
    }

    if (normalized.startsWith('UPDATE pack_inventory_items SET deleted_at = $1 WHERE user_id = $2')) {
      const [deletedAt, userId, ids] = params;
      const idSet = new Set(ids || []);
      let count = 0;
      for (const item of targetState.pack_inventory_items) {
        if (item.user_id === userId && idSet.has(item.id) && item.deleted_at === null) {
          item.deleted_at = toIso(deletedAt);
          count += 1;
        }
      }
      return { rows: [], rowCount: count };
    }

    if (normalized.startsWith('UPDATE pack_inventory_items SET deleted_at = NULL')) {
      const [id, userId] = params;
      const item = targetState.pack_inventory_items.find(
        (i) => i.id === id && i.user_id === userId && i.deleted_at !== null
      );
      if (!item) return { rows: [], rowCount: 0 };
      item.deleted_at = null;
      return { rows: [deepClone(item)], rowCount: 1 };
    }

    // pack_pull_history
    if (normalized.includes('SELECT EXISTS (SELECT 1 FROM pack_pull_history WHERE user_id = $1 AND player_id = $2)')) {
      const exists = targetState.pack_pull_history.some(
        (h) => h.user_id === params[0] && h.player_id === String(params[1])
      );
      return { rows: [{ exists }], rowCount: 1 };
    }

    if (normalized.startsWith('INSERT INTO pack_pull_history')) {
      const parsed = parseInsertValues(normalized, params);
      const row = {
        id: nextUuid(),
        user_id: parsed.user_id,
        event_id: parsed.event_id ?? null,
        event_revision_id: parsed.event_revision_id ?? null,
        pool_revision_id: parsed.pool_revision_id ?? null,
        batch_id: parsed.batch_id ?? null,
        slot_index: parsed.slot_index,
        player_id: parsed.player_id,
        pool: parsed.pool,
        ovr: parsed.ovr,
        is_tradable: Boolean(parsed.is_tradable),
        trigger_reason: parsed.trigger_reason,
        is_duplicate: Boolean(parsed.is_duplicate),
        base_odds_ppm: parsed.base_odds_ppm ?? null,
        effective_odds_ppm: parsed.effective_odds_ppm ?? null,
        acquired_via: parsed.acquired_via,
        card_snapshot_json: parsed.card_snapshot_json,
        created_at: new Date(NOW.getTime() + seq).toISOString()
      };
      targetState.pack_pull_history.push(row);
      return { rows: [deepClone(row)], rowCount: 1 };
    }

    if (normalized.includes('FROM pack_pull_history WHERE user_id = $1')) {
      const toEpochMicros = (ts) => {
        const str = String(ts).trim().replace(' ', 'T');
        const match = str.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}(?::?\d{2})?)?$/i);
        if (!match) return BigInt(Date.parse(str)) * 1000n;
        const tz = match[3] || 'Z';
        const normTz = /^[+-]\d{2}$/.test(tz) ? `${tz}:00` : tz;
        const baseMs = Date.parse(`${match[1]}${normTz}`);
        const frac = (match[2] || '').padEnd(6, '0').slice(0, 6);
        return BigInt(baseMs) * 1000n + BigInt(frac);
      };

      const userId = params[0];
      let rows = targetState.pack_pull_history
        .filter((h) => h.user_id === userId)
        .sort((a, b) => {
          const ua = toEpochMicros(a.created_at);
          const ub = toEpochMicros(b.created_at);
          if (ub !== ua) return ub > ua ? 1 : -1;
          return b.id.localeCompare(a.id);
        });
      if (params.length === 4) {
        const cursorMicros = toEpochMicros(params[1]);
        const cursorId = params[2];
        rows = rows.filter((h) => {
          const hm = toEpochMicros(h.created_at);
          return hm < cursorMicros || (hm === cursorMicros && h.id < cursorId);
        });
        rows = rows.slice(0, Number(params[3]));
      } else {
        rows = rows.slice(0, Number(params[1]));
      }
      return {
        rows: rows.map((r) => ({ ...deepClone(r), cursor_created_at: r.created_at })),
        rowCount: rows.length
      };
    }

    throw new Error(`Unhandled fake blog DB SQL: ${normalized}`);
  }

  const withTransaction = async (callback) => {
    const txContext = {
      lockSet: new Map(),
      snapshot: deepClone(state)
    };
    eventsLog.push({ sql: 'BEGIN', params: [] });

    const client = {
      async query(sql, params = []) {
        return executeQuery(state, sql, params, txContext);
      }
    };

    try {
      const result = await callback(client);
      eventsLog.push({ sql: 'COMMIT', params: [] });
      return result;
    } catch (err) {
      eventsLog.push({ sql: 'ROLLBACK', params: [] });
      state = txContext.snapshot;
      throw err;
    } finally {
      releaseLocks(txContext.lockSet);
    }
  };

  const query = async (sql, params = []) => executeQuery(state, sql, params, null);

  return {
    getState: () => state,
    eventsLog,
    withTransaction,
    query,
    seedWallet(overrides = {}) {
      const wallet = {
        user_id: overrides.user_id ?? randomUUID(),
        daily_grant: 70,
        max_vouchers: 650,
        welcome_bonus_claimed: true,
        vouchers_remaining: 250,
        last_grant_date_utc: TODAY,
        pick_reset_date_utc: TODAY,
        top50_used_today: 0,
        top100_used_today: 0,
        guest_migrated_at: null,
        total_pulls: 0,
        total_vouchers_spent: 0,
        top50_openings: 0,
        top100_openings: 0,
        pool_a_hits: 0,
        pool_b_hits: 0,
        pool_c_hits: 0,
        total_duplicates_received: 0,
        best_ovr: 0,
        best_ovr_snapshot: null,
        rarest_base_odds_ppm: null,
        rarest_pull_snapshot: null,
        best_10x_score: null,
        best_10x_opening_json: null,
        sum_pulls_to_a: 0,
        a_cycles_completed: 0,
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString(),
        ...overrides
      };
      state.pack_user_wallets.push(wallet);
      return wallet;
    },
    seedInventory(userId, count, pool = 'C', ovr = 100) {
      const items = [];
      for (let i = 0; i < count; i += 1) {
        const id = nextUuid();
        const item = {
          id,
          user_id: userId,
          source_event_id: null,
          source_revision_id: null,
          source_label: 'Winter Wonders Draft A',
          player_id: `seed-${i}`,
          pool,
          ovr,
          position: 'CM',
          is_tradable: false,
          acquired_via: 'draft_1x',
          card_snapshot_json: makeSnapshot(`seed-${i}`, ovr, 'CM'),
          deleted_at: null,
          created_at: new Date(NOW.getTime() - (count - i) * 1000).toISOString()
        };
        state.pack_inventory_items.push(item);
        items.push(item);
      }
      return items;
    }
  };
}

function makeStandardEventPayload(overrides = {}) {
  return {
    slug: 'winter-wonders-draft-a',
    name: 'Winter Wonders',
    sourcePlayerEvent: 'Winter Wonders',
    eventSeriesKey: 'winter-wonders',
    draftLetter: 'A',
    draftType: 'standard',
    pityGroupId: 'winter-wonders:A',
    source: 'fc_mobile_event',
    status: 'active',
    startAt: '2026-12-01T00:00:00.000Z',
    expiresAt: '2027-01-31T00:00:00.000Z',
    probAPpm: 15_000,
    probBPpm: 180_000,
    probCPpm: 805_000,
    guaranteeA: 70,
    guaranteeB: 10,
    ovrDecayA: 0.5,
    ovrDecayB: 0.5,
    ovrDecayC: 0.5,
    tradableChancePpm: 0,
    bonusCoins: 1000,
    poolAssignments: {
      A: [
        makePlayerRow({ player_id: 'a1', name: 'Star A1', ovr: 124, position: 'ST' }),
        makePlayerRow({ player_id: 'a2', name: 'Star A2', ovr: 123, position: 'CB' })
      ],
      B: [
        makePlayerRow({ player_id: 'b1', name: 'Mid B1', ovr: 118, position: 'CM' }),
        makePlayerRow({ player_id: 'b2', name: 'Mid B2', ovr: 117, position: 'GK' })
      ],
      C: [
        makePlayerRow({ player_id: 'c1', name: 'Base C1', ovr: 110, position: 'LB' }),
        makePlayerRow({ player_id: 'c2', name: 'Base C2', ovr: 109, position: 'CM' })
      ]
    },
    ...overrides
  };
}

describe('source-events loader (fake playerPool)', () => {
  test('listSourcePlayerEvents counts distinct rank=0 players and escapes LIKE wildcards', async () => {
    const playerPool = createFakePlayerPool([
      makePlayerRow({ player_id: '1', event: 'TOTY 2026', rank: 0 }),
      makePlayerRow({ player_id: '1', event: 'TOTY 2026', rank: 0 }),
      makePlayerRow({ player_id: '2', event: 'TOTY 2026', rank: 0 }),
      makePlayerRow({ player_id: '3', event: 'TOTY 2026', rank: 1 }),
      makePlayerRow({ player_id: '4', event: '100%_Special', rank: 0 }),
      makePlayerRow({ player_id: '5', event: '1000Special', rank: 0 })
    ]);

    const all = await listSourcePlayerEvents({ limit: 10 }, { playerPool });
    assert.deepEqual(all[0], { event: 'TOTY 2026', cardCount: 2 });

    const filtered = await listSourcePlayerEvents({ query: '100%_Spec' }, { playerPool });
    assert.deepEqual(filtered, [{ event: '100%_Special', cardCount: 1 }]);
  });

  test('loadSourceEventPlayers flags missingArtwork and excludes earlier series draft cards', async () => {
    const playerPool = createFakePlayerPool([
      makePlayerRow({ player_id: 'p1', ovr: 120, event: 'Winter Wonders' }),
      makePlayerRow({ player_id: 'p2', ovr: 118, event: 'Winter Wonders', card_background: '' }),
      makePlayerRow({ player_id: 'p3', ovr: 0, event: 'Winter Wonders' })
    ]);
    const db = createFakeBlogDb();
    const adminId = '00000000-0000-4000-8000-000000009999';

    await createPackEventWithRevision(
      {
        payload: makeStandardEventPayload({
          poolAssignments: {
            A: [makePlayerRow({ player_id: 'p1', ovr: 120, event: 'Winter Wonders' })],
            B: [makePlayerRow({ player_id: 'b1', ovr: 115, event: 'Winter Wonders' })],
            C: [makePlayerRow({ player_id: 'c1', ovr: 108, event: 'Winter Wonders' })]
          }
        }),
        userId: adminId,
        now: NOW
      },
      { withTransaction: db.withTransaction, query: db.query }
    );

    const result = await loadSourceEventPlayers(
      { event: 'Winter Wonders', eventSeriesKey: 'winter-wonders', draftLetter: 'B' },
      { playerPool, query: db.query }
    );

    assert.equal(result.excludedEarlierCards.length, 1);
    assert.equal(result.excludedEarlierCards[0].playerId, 'p1');
    assert.deepEqual(result.earlierDraftMap.p1, ['A']);
    assert.equal(result.players.length, 2);
    assert.equal(result.players.every((p) => p.missingArtwork === true), true);
  });

  test('parseSourceEventNames and formatSourceEventNames preserve single names, commas, and dedupe', () => {
    assert.equal(formatSourceEventNames([]), null);
    assert.deepEqual(parseSourceEventNames(null), []);
    assert.equal(formatSourceEventNames(['Winter Wonders 27, Part 1']), 'Winter Wonders 27, Part 1');
    assert.deepEqual(
      parseSourceEventNames('Winter Wonders 27 Premium Player | Winter Wonders 27 Player | Winter Wonders 27 Premium Player'),
      ['Winter Wonders 27 Premium Player', 'Winter Wonders 27 Player']
    );
    assert.equal(
      formatSourceEventNames([
        'Winter Wonders 27 Premium Player',
        'Winter Wonders 27 Player',
        'Winter Wonders 27 Premium Player'
      ]),
      'Winter Wonders 27 Premium Player | Winter Wonders 27 Player'
    );
    assert.deepEqual(
      parseSourceEventNames(['Event, With Comma', 'Event, With Comma', 'Second | Literal']),
      ['Event, With Comma', 'Second | Literal']
    );
  });

  test('loadSourceEventPlayers merges multiple sub-events, deduplicates playerIds, and excludes earlier drafts', async () => {
    const playerPool = createFakePlayerPool([
      makePlayerRow({ player_id: 'p1', name: 'Shared Card', ovr: 120, event: 'Winter Wonders 27 Premium Player', is_untradable: true }),
      makePlayerRow({ player_id: 'p1', name: 'Shared Card', ovr: 120, event: 'Winter Wonders 27 Player', is_untradable: false }),
      makePlayerRow({ player_id: 'p2', name: 'Hero Card', ovr: 118, event: 'Winter Wonders 27 Premium Hero Player' }),
      makePlayerRow({ player_id: 'p3', name: 'Icon Card', ovr: 119, event: 'Winter Wonders 27 Premium Icon Player' }),
      makePlayerRow({ player_id: 'p4', name: 'Classic Card', ovr: 115, event: 'Winter Wonders 27 Premium Classic Player', rank: 0 }),
      makePlayerRow({ player_id: 'p5', name: 'Unselected', ovr: 117, event: 'Other Event' }),
      makePlayerRow({ player_id: 'p6', name: 'Ranked Skip', ovr: 116, event: 'Winter Wonders 27 Player', rank: 1 })
    ]);
    const db = createFakeBlogDb();
    const adminId = '00000000-0000-4000-8000-000000009999';

    await createPackEventWithRevision(
      {
        payload: makeStandardEventPayload({
          poolAssignments: {
            A: [makePlayerRow({ player_id: 'p3', ovr: 119, event: 'Winter Wonders 27 Premium Icon Player' })],
            B: [makePlayerRow({ player_id: 'b1', ovr: 115, event: 'Winter Wonders 27 Player' })],
            C: [makePlayerRow({ player_id: 'c1', ovr: 108, event: 'Winter Wonders 27 Player' })]
          }
        }),
        userId: adminId,
        now: NOW
      },
      { withTransaction: db.withTransaction, query: db.query }
    );

    const result = await loadSourceEventPlayers(
      {
        events: [
          'Winter Wonders 27 Premium Player',
          'Winter Wonders 27 Player',
          'Winter Wonders 27 Premium Hero Player',
          'Winter Wonders 27 Premium Icon Player',
          'Winter Wonders 27 Premium Classic Player'
        ],
        eventSeriesKey: 'winter-wonders',
        draftLetter: 'B'
      },
      { playerPool, query: db.query }
    );

    assert.deepEqual(result.players.map((p) => p.playerId), ['p1', 'p2', 'p4']);
    const sharedCard = result.players.find((p) => p.playerId === 'p1');
    assert.equal(sharedCard.isUntradable, false);
    assert.deepEqual(result.excludedEarlierCards.map((p) => p.playerId), ['p3']);
    assert.deepEqual(result.earlierDraftMap.p3, ['A']);
  });

  test('loadTopRankedPlayers returns deduped valid-artwork cards ordered by ovr DESC, date_added DESC, player_id ASC', async () => {
    const playerPool = createFakePlayerPool([
      makePlayerRow({ player_id: '10', ovr: 124, date_added: '2026-12-01T00:00:00Z' }),
      makePlayerRow({ player_id: '10', ovr: 123, date_added: '2026-12-05T00:00:00Z' }),
      makePlayerRow({ player_id: '20', ovr: 124, date_added: '2026-12-10T00:00:00Z' }),
      makePlayerRow({ player_id: '30', ovr: 125, player_image: '' }),
      makePlayerRow({ player_id: '05', ovr: 124, date_added: '2026-12-10T00:00:00Z' })
    ]);

    const result = await loadTopRankedPlayers({ limit: 50 }, { playerPool });
    assert.deepEqual(
      result.map((p) => p.playerId),
      ['05', '20', '10']
    );
  });
});

describe('repository transactional behaviors (fake-client suite)', () => {
  test('1. concurrent openDraftPacks(10) with 10 vouchers allows exactly 1 success and 1 INSUFFICIENT_VOUCHERS (409)', async () => {
    const db = createFakeBlogDb();
    const userId = randomUUID();
    const adminId = randomUUID();
    db.seedWallet({ user_id: userId, vouchers_remaining: 10 });

    const { event } = await createPackEventWithRevision(
      { payload: makeStandardEventPayload(), userId: adminId, now: NOW },
      { withTransaction: db.withTransaction, query: db.query }
    );

    const results = await Promise.allSettled([
      openDraftPacks(
        { userId, eventId: event.id, count: 10, idempotencyKey: 'open-race-1', now: NOW },
        { withTransaction: db.withTransaction, randFloat: () => 0.99 }
      ),
      openDraftPacks(
        { userId, eventId: event.id, count: 10, idempotencyKey: 'open-race-2', now: NOW },
        { withTransaction: db.withTransaction, randFloat: () => 0.99 }
      )
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, 'INSUFFICIENT_VOUCHERS');
    assert.equal(rejected[0].reason.status, 409);

    const wallet = db.getState().pack_user_wallets.find((w) => w.user_id === userId);
    assert.equal(wallet.vouchers_remaining, 0);

    // Verify lock ordering: INSERT ON CONFLICT DO NOTHING precedes SELECT ... FOR UPDATE.
    const insertIdx = db.eventsLog.findIndex((e) => e.sql.startsWith('INSERT INTO pack_user_wallets') && e.params[0] === userId);
    const lockIdx = db.eventsLog.findIndex((e) => e.sql.includes('FROM pack_user_wallets WHERE user_id = $1 FOR UPDATE') && e.params[0] === userId);
    assert.ok(insertIdx >= 0 && lockIdx > insertIdx);
    assert.ok(db.eventsLog.some((e) => e.sql === 'ROLLBACK'));
  });

  test('2. idempotency replay returns identical response and charges once; mutated payload throws 409 IDEMPOTENCY_KEY_REUSED', async () => {
    const db = createFakeBlogDb();
    const userId = randomUUID();
    const adminId = randomUUID();
    db.seedWallet({ user_id: userId, vouchers_remaining: 50 });

    const { event } = await createPackEventWithRevision(
      { payload: makeStandardEventPayload(), userId: adminId, now: NOW },
      { withTransaction: db.withTransaction, query: db.query }
    );

    const first = await openDraftPacks(
      { userId, eventId: event.id, count: 10, idempotencyKey: 'idem-same-key', now: NOW },
      { withTransaction: db.withTransaction, randFloat: () => 0.99 }
    );
    const replay = await openDraftPacks(
      { userId, eventId: event.id, count: 10, idempotencyKey: 'idem-same-key', now: NOW },
      { withTransaction: db.withTransaction, randFloat: () => 0.01 }
    );

    assert.deepEqual(replay, first);
    const wallet = db.getState().pack_user_wallets.find((w) => w.user_id === userId);
    assert.equal(wallet.vouchers_remaining, 40);
    assert.equal(wallet.total_pulls, 10);

    await assert.rejects(
      () => openDraftPacks(
        { userId, eventId: event.id, count: 1, idempotencyKey: 'idem-same-key', now: NOW },
        { withTransaction: db.withTransaction, randFloat: () => 0.99 }
      ),
      (err) => err instanceof PackOpenerError && err.status === 409 && err.code === 'IDEMPOTENCY_KEY_REUSED'
    );
  });

  test('3. 499/500 inventory cap holds under concurrent restore + openDraftPacks(1), and mixed foreign itemIds roll back atomically', async () => {
    const db = createFakeBlogDb();
    const userId = randomUUID();
    const otherUserId = randomUUID();
    const adminId = randomUUID();
    db.seedWallet({ user_id: userId, vouchers_remaining: 20 });
    db.seedWallet({ user_id: otherUserId, vouchers_remaining: 20 });

    const ownItems = db.seedInventory(userId, 499, 'C', 100);
    const deletedOwn = db.seedInventory(userId, 1, 'C', 101)[0];
    deletedOwn.deleted_at = NOW.toISOString();
    const foreignItem = db.seedInventory(otherUserId, 1, 'C', 102)[0];

    const { event } = await createPackEventWithRevision(
      { payload: makeStandardEventPayload(), userId: adminId, now: NOW },
      { withTransaction: db.withTransaction, query: db.query }
    );

    const results = await Promise.allSettled([
      restoreInventoryItem(
        { userId, itemId: deletedOwn.id, now: NOW },
        { withTransaction: db.withTransaction }
      ),
      openDraftPacks(
        { userId, eventId: event.id, count: 1, idempotencyKey: 'cap-open-1', now: NOW },
        { withTransaction: db.withTransaction, randFloat: () => 0.99 }
      )
    ]);

    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(results.filter((r) => r.status === 'rejected').length, 1);
    assert.equal(results.find((r) => r.status === 'rejected').reason.code, 'INVENTORY_FULL');

    const activeCount = db.getState().pack_inventory_items.filter(
      (i) => i.user_id === userId && i.deleted_at === null
    ).length;
    assert.equal(activeCount, 500);

    // Mixed valid + foreign itemIds in softDeleteInventoryItems must roll back cleanly.
    const validId = ownItems[0].id;
    await assert.rejects(
      () => softDeleteInventoryItems(
        { userId, itemIds: [validId, foreignItem.id], now: NOW },
        { withTransaction: db.withTransaction }
      ),
      (err) => err instanceof PackOpenerError && err.status === 404 && err.code === 'ITEM_NOT_FOUND'
    );
    assert.equal(db.getState().pack_inventory_items.find((i) => i.id === validId).deleted_at, null);
    assert.equal(db.getState().pack_inventory_items.find((i) => i.id === foreignItem.id).deleted_at, null);

    // Mixed valid + foreign itemIds in executeExchange must also roll back cleanly.
    const exchangeIds = [...ownItems.slice(0, 9).map((i) => i.id), foreignItem.id];
    await assert.rejects(
      () => executeExchange(
        { userId, targetEventId: event.id, recipe: 'pool_b', itemIds: exchangeIds, idempotencyKey: 'ex-foreign', now: NOW },
        { withTransaction: db.withTransaction, randFloat: () => 0.5 }
      ),
      (err) => err instanceof PackOpenerError && err.status === 404 && err.code === 'ITEM_NOT_FOUND'
    );
    for (const id of ownItems.slice(0, 9).map((i) => i.id)) {
      assert.equal(db.getState().pack_inventory_items.find((i) => i.id === id).deleted_at, null);
    }
  });

  test('4. preserve_clamped clamps pity_a_left on publish; DRAFT_PAUSED blocks new opens while claimExtraTimePick succeeds', async () => {
    const db = createFakeBlogDb();
    const userId = randomUUID();
    const adminId = randomUUID();
    db.seedWallet({ user_id: userId, vouchers_remaining: 300 });

    const { event } = await createPackEventWithRevision(
      { payload: makeStandardEventPayload({ guaranteeA: 70, guaranteeB: 10 }), userId: adminId, now: NOW },
      { withTransaction: db.withTransaction, query: db.query }
    );

    db.getState().pack_user_pity.push({
      user_id: userId,
      pity_group_id: event.pity_group_id,
      pity_a_left: 65,
      pity_b_left: 9,
      pulls_since_last_a: 5,
      total_group_pulls: 5,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString()
    });

    // Reject guarantee_b > guarantee_a and out-of-range guarantee bounds.
    await assert.rejects(
      () => publishNewPackEventRevision(
        {
          eventId: event.id,
          payload: makeStandardEventPayload({ guaranteeA: 20, guaranteeB: 25 }),
          pityMigrationPolicy: 'preserve_clamped',
          userId: adminId,
          now: NOW
        },
        { withTransaction: db.withTransaction }
      ),
      (err) => err instanceof PackOpenerError && err.status === 400
    );

    await assert.rejects(
      () => publishNewPackEventRevision(
        {
          eventId: event.id,
          payload: makeStandardEventPayload({ guaranteeA: 501, guaranteeB: 10 }),
          pityMigrationPolicy: 'preserve_clamped',
          userId: adminId,
          now: NOW
        },
        { withTransaction: db.withTransaction }
      ),
      (err) => err instanceof PackOpenerError && err.status === 400
    );

    const published = await publishNewPackEventRevision(
      {
        eventId: event.id,
        payload: makeStandardEventPayload({ guaranteeA: 50, guaranteeB: 8 }),
        pityMigrationPolicy: 'preserve_clamped',
        userId: adminId,
        now: NOW
      },
      { withTransaction: db.withTransaction }
    );
    assert.equal(published.revision.revision_number, 2);

    const pity = db.getState().pack_user_pity.find(
      (p) => p.user_id === userId && p.pity_group_id === event.pity_group_id
    );
    assert.equal(pity.pity_a_left, 50);
    assert.equal(pity.pity_b_left, 8);

    // Seed Extra Time pool and open a pending pick before pausing event.
    const etRows = [];
    for (let i = 1; i <= 10; i += 1) {
      etRows.push(makePlayerRow({ player_id: `et-${i}`, ovr: 125 - i }));
    }
    const playerPool = createFakePlayerPool(etRows);
    await refreshExtraTimePoolRevision(
      { poolType: 'top50', decay: 0.5, userId: adminId, now: NOW },
      { withTransaction: db.withTransaction, playerPool }
    );

    const openedPick = await openExtraTimePick(
      { userId, poolType: 'top50', idempotencyKey: 'et-before-pause', now: NOW },
      { withTransaction: db.withTransaction, randFloat: () => 0.1 }
    );

    await setPackEventPauseState(
      { eventId: event.id, paused: true, reason: 'Maintenance', userId: adminId, now: NOW },
      { withTransaction: db.withTransaction }
    );

    await assert.rejects(
      () => openDraftPacks(
        { userId, eventId: event.id, count: 1, idempotencyKey: 'paused-open', now: NOW },
        { withTransaction: db.withTransaction, randFloat: () => 0.99 }
      ),
      (err) => err instanceof PackOpenerError && err.status === 409 && err.code === 'DRAFT_PAUSED'
    );

    // Claiming an already-paid pending pick must still succeed while Draft is paused.
    const chosenId = openedPick.pendingPick.choices[0].playerId;
    const claimed = await claimExtraTimePick(
      { userId, pendingPickId: openedPick.pendingPick.id, playerId: chosenId, idempotencyKey: 'et-claim-paused', now: NOW },
      { withTransaction: db.withTransaction }
    );
    assert.equal(claimed.inventoryItem.sourceLabel, 'Extra Time Top 50');

    // Verify revision-belongs-to-event guard in SQL.
    assert.ok(db.eventsLog.some((e) => e.sql.includes('EXISTS (SELECT 1 FROM pack_event_revisions WHERE id = $1 AND event_id = $2)')));
  });

  test('5. Extra Time enforces pending pick lock, daily limits (top50=1, top100=2), and records source_label', async () => {
    const db = createFakeBlogDb();
    const userId = randomUUID();
    const adminId = randomUUID();
    db.seedWallet({ user_id: userId, vouchers_remaining: 650 });

    const etRows = [];
    for (let i = 1; i <= 12; i += 1) {
      etRows.push(makePlayerRow({ player_id: `et-${i}`, ovr: 126 - i }));
    }
    const playerPool = createFakePlayerPool(etRows);
    await refreshExtraTimePoolRevision(
      { poolType: 'top50', decay: 0.5, userId: adminId, now: NOW },
      { withTransaction: db.withTransaction, playerPool }
    );
    await refreshExtraTimePoolRevision(
      { poolType: 'top100', decay: 0.5, userId: adminId, now: NOW },
      { withTransaction: db.withTransaction, playerPool }
    );

    const pick50 = await openExtraTimePick(
      { userId, poolType: 'top50', idempotencyKey: 'et50-1', now: NOW },
      { withTransaction: db.withTransaction, randFloat: () => 0.1 }
    );
    assert.equal(pick50.pendingPick.choices.length, 4);

    await assert.rejects(
      () => openExtraTimePick(
        { userId, poolType: 'top50', idempotencyKey: 'et50-dup', now: NOW },
        { withTransaction: db.withTransaction, randFloat: () => 0.1 }
      ),
      (err) => err instanceof PackOpenerError && err.status === 409 && err.code === 'PENDING_PICK_EXISTS'
    );

    const claimed50 = await claimExtraTimePick(
      { userId, pendingPickId: pick50.pendingPick.id, playerId: pick50.pendingPick.choices[0].playerId, idempotencyKey: 'et50-claim-1', now: NOW },
      { withTransaction: db.withTransaction }
    );
    assert.equal(claimed50.inventoryItem.sourceLabel, 'Extra Time Top 50');

    await assert.rejects(
      () => openExtraTimePick(
        { userId, poolType: 'top50', idempotencyKey: 'et50-2', now: NOW },
        { withTransaction: db.withTransaction, randFloat: () => 0.1 }
      ),
      (err) => err instanceof PackOpenerError && err.status === 409 && err.code === 'DAILY_LIMIT_REACHED'
    );

    // Top 100 allows 2 per day.
    const pick100a = await openExtraTimePick(
      { userId, poolType: 'top100', idempotencyKey: 'et100-1', now: NOW },
      { withTransaction: db.withTransaction, randFloat: () => 0.2 }
    );
    await claimExtraTimePick(
      { userId, pendingPickId: pick100a.pendingPick.id, playerId: pick100a.pendingPick.choices[0].playerId, idempotencyKey: 'et100-claim-1', now: NOW },
      { withTransaction: db.withTransaction }
    );

    const pick100b = await openExtraTimePick(
      { userId, poolType: 'top100', idempotencyKey: 'et100-2', now: NOW },
      { withTransaction: db.withTransaction, randFloat: () => 0.3 }
    );
    await claimExtraTimePick(
      { userId, pendingPickId: pick100b.pendingPick.id, playerId: pick100b.pendingPick.choices[0].playerId, idempotencyKey: 'et100-claim-2', now: NOW },
      { withTransaction: db.withTransaction }
    );

    await assert.rejects(
      () => openExtraTimePick(
        { userId, poolType: 'top100', idempotencyKey: 'et100-3', now: NOW },
        { withTransaction: db.withTransaction, randFloat: () => 0.4 }
      ),
      (err) => err instanceof PackOpenerError && err.status === 409 && err.code === 'DAILY_LIMIT_REACHED'
    );

    const wallet = db.getState().pack_user_wallets.find((w) => w.user_id === userId);
    assert.equal(wallet.top50_used_today, 1);
    assert.equal(wallet.top100_used_today, 2);
    assert.equal(wallet.vouchers_remaining, 650 - 240 - 120 - 120);
  });

  test('6. total_duplicates_received counts historical pack_pull_history after delete; best_10x_opening_json updates strictly on better score', async () => {
    const db = createFakeBlogDb();
    const userId = randomUUID();
    const adminId = randomUUID();
    db.seedWallet({ user_id: userId, vouchers_remaining: 100 });

    const { event } = await createPackEventWithRevision(
      {
        payload: makeStandardEventPayload({
          poolAssignments: {
            A: [makePlayerRow({ player_id: 'only-a', ovr: 124, position: 'ST' })],
            B: [makePlayerRow({ player_id: 'only-b', ovr: 118, position: 'CM' })],
            C: [makePlayerRow({ player_id: 'only-c', ovr: 110, position: 'CB' })]
          }
        }),
        userId: adminId,
        now: NOW
      },
      { withTransaction: db.withTransaction, query: db.query }
    );

    const first = await openDraftPacks(
      { userId, eventId: event.id, count: 1, idempotencyKey: 'dup-1', now: NOW },
      { withTransaction: db.withTransaction, randFloat: () => 0.99 }
    );
    await softDeleteInventoryItems(
      { userId, itemIds: [first.inventoryItems[0].id], now: NOW },
      { withTransaction: db.withTransaction }
    );

    const second = await openDraftPacks(
      { userId, eventId: event.id, count: 1, idempotencyKey: 'dup-2', now: NOW },
      { withTransaction: db.withTransaction, randFloat: () => 0.99 }
    );
    assert.equal(second.pulls[0].isDuplicate, true);
    assert.equal(second.stats.totalDuplicatesReceived, 1);

    // Seed a strong best_10x_score as a Postgres bigint string (1 Pool A -> > 10_000_000_000).
    const walletRow = db.getState().pack_user_wallets.find((w) => w.user_id === userId);
    walletRow.best_10x_score = '10035001120';
    walletRow.best_10x_opening_json = { score: 10035001120, batchId: 'existing-best', openedAt: '2026-12-21T00:00:00.000Z' };

    // A 10x opening with only 0 Pool A (guaranteed B only) must NOT overwrite best_10x_opening_json.
    await openDraftPacks(
      { userId, eventId: event.id, count: 10, idempotencyKey: 'ten-worse', now: NOW },
      { withTransaction: db.withTransaction, randFloat: () => 0.99 }
    );
    assert.equal(walletRow.best_10x_opening_json.batchId, 'existing-best');

    // A 10x opening with 2 Pool A MUST overwrite best_10x_opening_json.
    let call = 0;
    const tenBetter = await openDraftPacks(
      { userId, eventId: event.id, count: 10, idempotencyKey: 'ten-better', now: new Date(NOW.getTime() + 1000) },
      {
        withTransaction: db.withTransaction,
        randFloat: () => {
          call += 1;
          return call <= 2 ? 0.001 : 0.99;
        }
      }
    );
    assert.equal(walletRow.best_10x_opening_json.batchId, tenBetter.batchId);
    assert.ok(BigInt(walletRow.best_10x_score) > 20_000_000_000n);
  });

  test('7. importGuestCollection prevents double welcome bonus, blocks second migration (409), and rebuilds snapshots from DB', async () => {
    const db = createFakeBlogDb();
    const userId = randomUUID();
    const playerPool = createFakePlayerPool([
      makePlayerRow({ player_id: 'real-1', name: 'Real Card', ovr: 112, position: 'LW' })
    ]);

    const imported = await importGuestCollection(
      {
        userId,
        verifiedGuestReceipt: { gid: 'g-1', welcomeBonusClaimed: true, vouchersRemaining: 10, lastGrantDateUtc: TODAY },
        guestItems: [
          {
            playerId: 'real-1',
            pool: 'C',
            // Tampered client fields must be ignored.
            ovr: 999,
            name: 'HACKED PLAYER',
            cardSnapshotJson: { name: 'HACKED', ovr: 999 }
          },
          {
            playerId: 'nonexistent-player',
            pool: 'A',
            ovr: 150,
            name: 'FAKE'
          }
        ],
        guestPity: {},
        now: NOW
      },
      { withTransaction: db.withTransaction, playerPool }
    );

    assert.equal(imported.wallet.vouchersRemaining, 10);
    assert.equal(imported.importedCount, 1);
    assert.equal(imported.skippedCount, 1);
    assert.equal(imported.importedItems[0].ovr, 112);
    assert.equal(imported.importedItems[0].cardSnapshot.name, 'Real Card');

    await assert.rejects(
      () => importGuestCollection(
        {
          userId,
          verifiedGuestReceipt: { gid: 'g-1', welcomeBonusClaimed: true, vouchersRemaining: 10, lastGrantDateUtc: TODAY },
          guestItems: [],
          guestPity: {},
          now: NOW
        },
        { withTransaction: db.withTransaction, playerPool }
      ),
      (err) => err instanceof PackOpenerError && err.status === 409 && err.code === 'ALREADY_MIGRATED'
    );
  });

  test('public/admin reads and user state/history helpers work end-to-end', async () => {
    const db = createFakeBlogDb();
    const userId = randomUUID();
    const adminId = randomUUID();

    const { event } = await createPackEventWithRevision(
      { payload: makeStandardEventPayload(), userId: adminId, now: NOW },
      { withTransaction: db.withTransaction, query: db.query }
    );

    const listPub = await listPublicPackEvents({ view: 'latest', now: NOW }, { query: db.query });
    assert.equal(listPub.events.length, 1);
    assert.ok(listPub.serverNowUtc);
    assert.ok(listPub.nextGrantAtUtc);

    const detail = await getPublicPackEventBySlug(event.slug, { query: db.query, now: NOW });
    assert.equal(detail.event.id, event.id);
    assert.equal(detail.players.length, 6);
    assert.ok(detail.odds.pools.A);

    const adminList = await listAdminPackEvents({ query: db.query });
    assert.equal(adminList.length, 1);
    const adminDetail = await getAdminPackEvent(event.id, { query: db.query });
    assert.equal(adminDetail.revisions.length, 1);

    const etPools = await getActiveExtraTimePools({ query: db.query, now: NOW });
    assert.deepEqual(etPools.pools, []);

    const stateRes = await getUserPackOpenerState(userId, NOW, { withTransaction: db.withTransaction });
    assert.equal(stateRes.wallet.vouchersRemaining, 250);
    assert.equal(stateRes.wallet.welcomeBonusClaimed, true);

    await openDraftPacks(
      { userId, eventId: event.id, count: 10, idempotencyKey: 'hist-10', now: NOW },
      { withTransaction: db.withTransaction, randFloat: () => 0.99 }
    );
    const page1 = await getUserPackPullHistory(userId, { limit: 4 }, { query: db.query });
    assert.equal(page1.items.length, 4);
    assert.ok(page1.nextCursor);
    const page2 = await getUserPackPullHistory(userId, { limit: 4, cursor: page1.nextCursor }, { query: db.query });
    assert.equal(page2.items.length, 4);
    assert.ok(!page2.items.some((i) => page1.items.some((p) => p.id === i.id)));
  });

  test('review fixes: executeExchange happy paths (pool_b, pool_a, max_ovr) and paused target rejection', async () => {
    const db = createFakeBlogDb();
    const userId = randomUUID();
    const adminId = randomUUID();
    db.seedWallet({ user_id: userId, vouchers_remaining: 50 });

    const { event } = await createPackEventWithRevision(
      { payload: makeStandardEventPayload(), userId: adminId, now: NOW },
      { withTransaction: db.withTransaction, query: db.query }
    );

    const poolCItems = db.seedInventory(userId, 10, 'C', 105);
    const poolBItems = db.seedInventory(userId, 10, 'B', 115);
    const poolAItems = db.seedInventory(userId, 2, 'A', 122);
    const poolBForMax = db.seedInventory(userId, 5, 'B', 116);

    const resB = await executeExchange(
      {
        userId,
        targetEventId: event.id,
        recipe: 'pool_b',
        itemIds: poolCItems.map((i) => i.id),
        idempotencyKey: 'ex-ok-b',
        now: NOW
      },
      { withTransaction: db.withTransaction, randFloat: () => 0.1 }
    );
    assert.equal(resB.rewardItem.pool, 'B');
    assert.equal(resB.rewardItem.sourceLabel, 'Exchange · Pool B');

    const resA = await executeExchange(
      {
        userId,
        targetEventId: event.id,
        recipe: 'pool_a',
        itemIds: poolBItems.map((i) => i.id),
        idempotencyKey: 'ex-ok-a',
        now: NOW
      },
      { withTransaction: db.withTransaction, randFloat: () => 0.1 }
    );
    assert.equal(resA.rewardItem.pool, 'A');
    assert.equal(resA.rewardItem.sourceLabel, 'Exchange · Pool A');

    const resMax = await executeExchange(
      {
        userId,
        targetEventId: event.id,
        recipe: 'max_ovr',
        itemIds: [...poolAItems.map((i) => i.id), ...poolBForMax.map((i) => i.id)],
        idempotencyKey: 'ex-ok-max',
        now: NOW
      },
      { withTransaction: db.withTransaction, randFloat: () => 0.1 }
    );
    assert.equal(resMax.rewardItem.pool, 'MAX');
    assert.equal(resMax.rewardItem.sourceLabel, 'Exchange · Max OVR');
    assert.equal(resMax.rewardItem.ovr, 124);

    // Pausing target must block subsequent exchanges with 409 DRAFT_PAUSED.
    const extraC = db.seedInventory(userId, 10, 'C', 104);
    await setPackEventPauseState(
      { eventId: event.id, paused: true, reason: 'Hotfix', userId: adminId, now: NOW },
      { withTransaction: db.withTransaction }
    );
    await assert.rejects(
      () => executeExchange(
        {
          userId,
          targetEventId: event.id,
          recipe: 'pool_b',
          itemIds: extraC.map((i) => i.id),
          idempotencyKey: 'ex-paused',
          now: NOW
        },
        { withTransaction: db.withTransaction, randFloat: () => 0.1 }
      ),
      (err) => err instanceof PackOpenerError && err.status === 409 && err.code === 'DRAFT_PAUSED'
    );
  });

  test('review fixes: resume archives expired paused events and rejects non-paused transitions', async () => {
    const db = createFakeBlogDb();
    const adminId = randomUUID();

    const { event: draftEvent } = await createPackEventWithRevision(
      {
        payload: makeStandardEventPayload({
          slug: 'draft-only-event',
          draftLetter: 'B',
          status: 'draft',
          expiresAt: '2026-12-20T00:00:00.000Z',
          startAt: '2026-12-01T00:00:00.000Z'
        }),
        userId: adminId,
        now: NOW
      },
      { withTransaction: db.withTransaction, query: db.query }
    );

    await assert.rejects(
      () => setPackEventPauseState(
        { eventId: draftEvent.id, paused: false, userId: adminId, now: NOW },
        { withTransaction: db.withTransaction }
      ),
      (err) => err instanceof PackOpenerError && err.status === 409 && err.code === 'INVALID_STATE_TRANSITION'
    );

    await setPackEventPauseState(
      { eventId: draftEvent.id, paused: true, reason: 'Check', userId: adminId, now: NOW },
      { withTransaction: db.withTransaction }
    );
    const resumedExpired = await setPackEventPauseState(
      { eventId: draftEvent.id, paused: false, userId: adminId, now: NOW },
      { withTransaction: db.withTransaction }
    );
    assert.equal(resumedExpired.event.status, 'archived');
    assert.equal(resumedExpired.event.pause_reason, null);
    assert.equal(resumedExpired.event.paused_at, null);
  });

  test('review fixes: reset_to_new_guarantee resets pity; openDraftPacks acquires FOR SHARE on pack_events', async () => {
    const db = createFakeBlogDb();
    const userId = randomUUID();
    const adminId = randomUUID();
    db.seedWallet({ user_id: userId, vouchers_remaining: 50 });

    const { event } = await createPackEventWithRevision(
      { payload: makeStandardEventPayload({ guaranteeA: 70, guaranteeB: 10 }), userId: adminId, now: NOW },
      { withTransaction: db.withTransaction, query: db.query }
    );

    db.getState().pack_user_pity.push({
      user_id: userId,
      pity_group_id: event.pity_group_id,
      pity_a_left: 12,
      pity_b_left: 3,
      pulls_since_last_a: 58,
      total_group_pulls: 58,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString()
    });

    await publishNewPackEventRevision(
      {
        eventId: event.id,
        payload: makeStandardEventPayload({ guaranteeA: 45, guaranteeB: 7 }),
        pityMigrationPolicy: 'reset_to_new_guarantee',
        userId: adminId,
        now: NOW
      },
      { withTransaction: db.withTransaction }
    );

    const pity = db.getState().pack_user_pity.find(
      (p) => p.user_id === userId && p.pity_group_id === event.pity_group_id
    );
    assert.equal(pity.pity_a_left, 45);
    assert.equal(pity.pity_b_left, 7);
    assert.equal(pity.pulls_since_last_a, 0);

    await openDraftPacks(
      { userId, eventId: event.id, count: 1, idempotencyKey: 'for-share-check', now: NOW },
      { withTransaction: db.withTransaction, randFloat: () => 0.99 }
    );

    const walletLockIdx = db.eventsLog.findIndex(
      (e) => e.sql.includes('FROM pack_user_wallets WHERE user_id = $1 FOR UPDATE') && e.params[0] === userId
    );
    const eventShareIdx = db.eventsLog.findIndex(
      (e) => e.sql.includes('FROM pack_events WHERE id = $1 LIMIT 1 FOR SHARE') && e.params[0] === event.id
    );
    assert.ok(walletLockIdx >= 0 && eventShareIdx > walletLockIdx);
  });

  test('review fixes: loadPlayersByIds skips ovr<=0; importGuestCollection clamps guestPity and handles welcomeBonusClaimed:false/null', async () => {
    const playerPool = createFakePlayerPool([
      makePlayerRow({ player_id: 'good-1', ovr: 112 }),
      makePlayerRow({ player_id: 'zero-ovr', ovr: 0 }),
      makePlayerRow({ player_id: 'neg-ovr', ovr: -5 })
    ]);

    const loaded = await loadPlayersByIds(['good-1', 'zero-ovr', 'neg-ovr'], { playerPool });
    assert.equal(loaded.has('good-1'), true);
    assert.equal(loaded.has('zero-ovr'), false);
    assert.equal(loaded.has('neg-ovr'), false);

    const db = createFakeBlogDb();
    const adminId = randomUUID();
    const { event } = await createPackEventWithRevision(
      { payload: makeStandardEventPayload({ guaranteeA: 60, guaranteeB: 8 }), userId: adminId, now: NOW },
      { withTransaction: db.withTransaction, query: db.query }
    );

    const userA = randomUUID();
    const importNull = await importGuestCollection(
      {
        userId: userA,
        verifiedGuestReceipt: null,
        guestItems: [
          { playerId: 'good-1', pool: 'B' },
          { playerId: 'zero-ovr', pool: 'A' }
        ],
        guestPity: {
          [event.pity_group_id]: { pityALeft: 999, pityBLeft: 0 }
        },
        now: NOW
      },
      { withTransaction: db.withTransaction, playerPool }
    );
    assert.equal(importNull.wallet.vouchersRemaining, 250);
    assert.equal(importNull.importedCount, 1);
    assert.equal(importNull.skippedCount, 1);

    const clampedPity = db.getState().pack_user_pity.find(
      (p) => p.user_id === userA && p.pity_group_id === event.pity_group_id
    );
    assert.equal(clampedPity.pity_a_left, 60);
    assert.equal(clampedPity.pity_b_left, 1);

    const userB = randomUUID();
    const importFalse = await importGuestCollection(
      {
        userId: userB,
        verifiedGuestReceipt: { gid: 'g-2', welcomeBonusClaimed: false, vouchersRemaining: 0, lastGrantDateUtc: null },
        guestItems: [],
        guestPity: {},
        now: NOW
      },
      { withTransaction: db.withTransaction, playerPool }
    );
    assert.equal(importFalse.wallet.vouchersRemaining, 250);
    assert.equal(importFalse.wallet.welcomeBonusClaimed, true);
  });

  test('review fixes: tied microsecond timestamps paginate cleanly via verbatim ::timestamptz cursor', async () => {
    const db = createFakeBlogDb();
    const userId = randomUUID();
    const tiedTs = '2026-12-22 12:00:00.123456+00';
    const expectedIds = [];
    for (let i = 1; i <= 10; i += 1) {
      const id = `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
      expectedIds.push(id);
      db.getState().pack_pull_history.push({
        id,
        user_id: userId,
        event_id: null,
        event_revision_id: null,
        pool_revision_id: null,
        batch_id: null,
        slot_index: i,
        player_id: `p-${i}`,
        pool: 'C',
        ovr: 110,
        is_tradable: false,
        trigger_reason: 'rng',
        is_duplicate: false,
        base_odds_ppm: 100000,
        effective_odds_ppm: 100000,
        acquired_via: 'draft_10x',
        card_snapshot_json: makeSnapshot(`p-${i}`, 110, 'ST'),
        created_at: tiedTs
      });
    }
    expectedIds.sort((a, b) => b.localeCompare(a));

    const collected = [];
    let cursor = null;
    do {
      const page = await getUserPackPullHistory(userId, { limit: 3, cursor }, { query: db.query });
      collected.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      if (cursor) {
        const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
        assert.equal(decoded.createdAt, tiedTs);
      }
    } while (cursor);

    assert.deepEqual(collected, expectedIds);
    assert.ok(db.eventsLog.some((e) => e.sql.includes('created_at::text AS cursor_created_at')));
    assert.ok(db.eventsLog.some((e) => e.sql.includes('$2::timestamptz')));
  });

  test('review fixes: publishNewPackEventRevision rejects unpausing a paused draft (403 ADMIN_ONLY_UNPAUSE)', async () => {
    const db = createFakeBlogDb();
    const adminId = randomUUID();

    const { event } = await createPackEventWithRevision(
      { payload: makeStandardEventPayload({ status: 'active' }), userId: adminId, now: NOW },
      { withTransaction: db.withTransaction, query: db.query }
    );

    await setPackEventPauseState(
      { eventId: event.id, paused: true, reason: 'Balance audit', userId: adminId, now: NOW },
      { withTransaction: db.withTransaction }
    );

    for (const attemptedStatus of ['active', 'upcoming', 'draft']) {
      await assert.rejects(
        () => publishNewPackEventRevision(
          {
            eventId: event.id,
            payload: makeStandardEventPayload({ status: attemptedStatus }),
            userId: adminId,
            now: NOW
          },
          { withTransaction: db.withTransaction }
        ),
        (err) => err instanceof PackOpenerError && err.status === 403 && err.code === 'ADMIN_ONLY_UNPAUSE'
      );
    }

    // Omitting status or explicitly keeping 'paused' still lets admins edit pools without unpausing.
    const implicitPayload = makeStandardEventPayload({ guaranteeA: 60, guaranteeB: 10 });
    delete implicitPayload.status;
    const keepPausedImplicit = await publishNewPackEventRevision(
      {
        eventId: event.id,
        payload: implicitPayload,
        userId: adminId,
        now: NOW
      },
      { withTransaction: db.withTransaction }
    );
    assert.equal(keepPausedImplicit.event.status, 'paused');
    assert.equal(keepPausedImplicit.revision.revision_number, 2);

    const keepPausedExplicit = await publishNewPackEventRevision(
      {
        eventId: event.id,
        payload: makeStandardEventPayload({ status: 'paused', guaranteeA: 55, guaranteeB: 10 }),
        userId: adminId,
        now: NOW
      },
      { withTransaction: db.withTransaction }
    );
    assert.equal(keepPausedExplicit.event.status, 'paused');
    assert.equal(keepPausedExplicit.revision.revision_number, 3);

    // Non-paused event cannot be paused via revision publish (must use admin /pause endpoint).
    const { event: activeEvent } = await createPackEventWithRevision(
      { payload: makeStandardEventPayload({ slug: 'non-paused-event', status: 'active' }), userId: adminId, now: NOW },
      { withTransaction: db.withTransaction, query: db.query }
    );
    await assert.rejects(
      () => publishNewPackEventRevision(
        {
          eventId: activeEvent.id,
          payload: makeStandardEventPayload({ status: 'paused' }),
          userId: adminId,
          now: NOW
        },
        { withTransaction: db.withTransaction }
      ),
      (err) => err instanceof PackOpenerError && err.status === 400 && err.code === 'INVALID_STATUS'
    );
  });

  test('review fixes: manual weightPpm overrides persist normalized to 1_000_000 and reject invalid weights', async () => {
    const db = createFakeBlogDb();
    const adminId = randomUUID();

    // All-manual weights in Pool A (1:3 ratio => 250_000 and 750_000) and mixed in Pool B.
    const manualPayload = makeStandardEventPayload({
      slug: 'manual-weight-event',
      poolAssignments: {
        A: [
          { ...makeSnapshot('a-1', 112, 'ST'), weightPpm: 1 },
          { ...makeSnapshot('a-2', 110, 'LW'), weightPpm: 3 }
        ],
        B: [
          { ...makeSnapshot('b-1', 108, 'CM'), weightPpm: 2_000_000 },
          makeSnapshot('b-2', 107, 'CB')
        ],
        C: [
          makeSnapshot('c-1', 104, 'GK'),
          makeSnapshot('c-2', 103, 'RB')
        ]
      }
    });

    const { revision } = await createPackEventWithRevision(
      { payload: manualPayload, userId: adminId, now: NOW },
      { withTransaction: db.withTransaction, query: db.query }
    );

    const saved = db.getState().pack_event_revision_players.filter((p) => p.revision_id === revision.id);
    const poolA = saved.filter((p) => p.pool === 'A');
    const poolB = saved.filter((p) => p.pool === 'B');
    const poolC = saved.filter((p) => p.pool === 'C');

    assert.equal(poolA.find((p) => p.player_id === 'a-1').weight_ppm, 250_000);
    assert.equal(poolA.find((p) => p.player_id === 'a-2').weight_ppm, 750_000);
    assert.equal(poolA.reduce((sum, p) => sum + p.weight_ppm, 0), 1_000_000);

    // Pool B mixes manual override (2_000_000) with ovrDecay baseline, normalized to 1_000_000.
    assert.equal(poolB.reduce((sum, p) => sum + p.weight_ppm, 0), 1_000_000);
    assert.ok(poolB.find((p) => p.player_id === 'b-1').weight_ppm > poolB.find((p) => p.player_id === 'b-2').weight_ppm);
    assert.equal(poolC.reduce((sum, p) => sum + p.weight_ppm, 0), 1_000_000);

    for (const badWeight of [0, -10, 1.5, 'abc']) {
      await assert.rejects(
        () => createPackEventWithRevision(
          {
            payload: makeStandardEventPayload({
              slug: `bad-weight-${String(badWeight).replace(/[^a-z0-9]/gi, 'x')}`,
              poolAssignments: {
                ...makeStandardEventPayload().poolAssignments,
                A: [
                  { ...makeSnapshot('a-1', 112, 'ST'), weightPpm: badWeight }
                ]
              }
            }),
            userId: adminId,
            now: NOW
          },
          { withTransaction: db.withTransaction, query: db.query }
        ),
        (err) => err instanceof PackOpenerError && err.status === 400 && err.code === 'INVALID_WEIGHT'
      );
    }
  });

  test('review fixes: restoreInventoryItem enforces 10s UNDO_EXPIRED TTL (409)', async () => {
    const db = createFakeBlogDb();
    const userId = randomUUID();
    db.seedWallet({ user_id: userId, vouchers_remaining: 20 });

    const [itemOk, itemExpired] = db.seedInventory(userId, 2, 'C', 100);
    await softDeleteInventoryItems(
      { userId, itemIds: [itemOk.id, itemExpired.id], now: NOW },
      { withTransaction: db.withTransaction }
    );

    const at10s = new Date(NOW.getTime() + 10_000);
    const restored = await restoreInventoryItem(
      { userId, itemId: itemOk.id, now: at10s },
      { withTransaction: db.withTransaction }
    );
    assert.equal(restored.item.id, itemOk.id);
    assert.equal(restored.activeInventoryCount, 1);

    const at11s = new Date(NOW.getTime() + 11_000);
    await assert.rejects(
      () => restoreInventoryItem(
        { userId, itemId: itemExpired.id, now: at11s },
        { withTransaction: db.withTransaction }
      ),
      (err) => (
        err instanceof PackOpenerError
        && err.status === 409
        && err.code === 'UNDO_EXPIRED'
        && err.message === 'Undo window expired (10 seconds).'
      )
    );
    assert.ok(db.getState().pack_inventory_items.find((i) => i.id === itemExpired.id).deleted_at !== null);
  });
});

describe(
  'real Postgres integration tests (TEST_DATABASE_URL only)',
  { skip: !process.env.TEST_DATABASE_URL },
  () => {
    const schemaPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '..',
      'scripts',
      'db',
      '018_pack_opener_schema.sql'
    );
    let pool;
    let pgQuery;
    let withPgTransaction;

    const createTestUser = async () => {
      const id = randomUUID();
      await pool.query(
        `INSERT INTO users (id, email) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
        [id, `pack-test-${id}@example.test`]
      );
      return id;
    };

    const seedWalletDirect = async (userId, vouchersRemaining) => {
      await pool.query(
        `
          INSERT INTO pack_user_wallets (
            user_id, daily_grant, max_vouchers, welcome_bonus_claimed,
            vouchers_remaining, last_grant_date_utc, pick_reset_date_utc,
            top50_used_today, top100_used_today
          )
          VALUES ($1, 70, 650, TRUE, $2, $3, $3, 0, 0)
          ON CONFLICT (user_id) DO UPDATE
            SET welcome_bonus_claimed = TRUE,
                vouchers_remaining = EXCLUDED.vouchers_remaining,
                last_grant_date_utc = EXCLUDED.last_grant_date_utc,
                pick_reset_date_utc = EXCLUDED.pick_reset_date_utc,
                top50_used_today = 0,
                top100_used_today = 0
        `,
        [userId, vouchersRemaining, TODAY]
      );
    };

    const makeUniqueEventPayload = (overrides = {}) => {
      const suffix = randomUUID().slice(0, 8);
      return makeStandardEventPayload({
        slug: `pg-event-${suffix}`,
        eventSeriesKey: `pg-series-${suffix}`,
        pityGroupId: `pg-series-${suffix}:A`,
        ...overrides
      });
    };

    before(async () => {
      pool = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 6 });
      pgQuery = (sql, params = []) => pool.query(sql, params);
      withPgTransaction = async (callback) => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await callback(client);
          await client.query('COMMIT');
          return result;
        } catch (err) {
          try {
            await client.query('ROLLBACK');
          } catch {
            // Preserve original failure.
          }
          throw err;
        } finally {
          client.release();
        }
      };

      await pool.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS users (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          email text UNIQUE
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS player_stats (
          id text PRIMARY KEY,
          player_id text NOT NULL,
          name text NOT NULL,
          ovr integer NOT NULL,
          position text,
          alternate_position text,
          event text,
          nation_region text,
          team text,
          league text,
          card_background text,
          player_image text,
          nation_flag text,
          club_flag text,
          league_image text,
          color_rating text,
          color_position text,
          color_name text,
          rank integer NOT NULL DEFAULT 0,
          is_untradable boolean DEFAULT FALSE,
          date_added timestamptz
        )
      `);
      const ddl = await readFile(schemaPath, 'utf8');
      await pool.query(ddl);
    });

    after(async () => {
      if (pool) {
        await pool.end();
      }
    });

    test('1. concurrent openDraftPacks(10) across two Postgres connections allows exactly 1 success and 1 409', async () => {
      const userId = await createTestUser();
      const adminId = await createTestUser();
      await seedWalletDirect(userId, 10);

      const { event } = await createPackEventWithRevision(
        { payload: makeUniqueEventPayload(), userId: adminId, now: NOW },
        { withTransaction: withPgTransaction, query: pgQuery }
      );

      const results = await Promise.allSettled([
        openDraftPacks(
          { userId, eventId: event.id, count: 10, idempotencyKey: `pg-race-${randomUUID()}`, now: NOW },
          { withTransaction: withPgTransaction, randFloat: () => 0.99 }
        ),
        openDraftPacks(
          { userId, eventId: event.id, count: 10, idempotencyKey: `pg-race-${randomUUID()}`, now: NOW },
          { withTransaction: withPgTransaction, randFloat: () => 0.99 }
        )
      ]);

      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      const failed = results.filter((r) => r.status === 'rejected');
      assert.equal(failed.length, 1);
      assert.equal(failed[0].reason.code, 'INSUFFICIENT_VOUCHERS');
      assert.equal(failed[0].reason.status, 409);
    });

    test('2. idempotency replay returns identical response and rejects mutated payload with 409', async () => {
      const userId = await createTestUser();
      const adminId = await createTestUser();
      await seedWalletDirect(userId, 50);

      const { event } = await createPackEventWithRevision(
        { payload: makeUniqueEventPayload(), userId: adminId, now: NOW },
        { withTransaction: withPgTransaction, query: pgQuery }
      );
      const key = `pg-idem-${randomUUID()}`;

      const first = await openDraftPacks(
        { userId, eventId: event.id, count: 10, idempotencyKey: key, now: NOW },
        { withTransaction: withPgTransaction, randFloat: () => 0.99 }
      );
      const replay = await openDraftPacks(
        { userId, eventId: event.id, count: 10, idempotencyKey: key, now: NOW },
        { withTransaction: withPgTransaction, randFloat: () => 0.01 }
      );
      assert.deepEqual(replay, first);

      await assert.rejects(
        () => openDraftPacks(
          { userId, eventId: event.id, count: 1, idempotencyKey: key, now: NOW },
          { withTransaction: withPgTransaction, randFloat: () => 0.99 }
        ),
        (err) => err instanceof PackOpenerError && err.status === 409 && err.code === 'IDEMPOTENCY_KEY_REUSED'
      );
    });

    test('3. concurrent restore + openDraftPacks(1) at 499/500 and foreign itemId rollback', async () => {
      const userId = await createTestUser();
      const otherUserId = await createTestUser();
      const adminId = await createTestUser();
      await seedWalletDirect(userId, 20);
      await seedWalletDirect(otherUserId, 20);

      const { event } = await createPackEventWithRevision(
        { payload: makeUniqueEventPayload(), userId: adminId, now: NOW },
        { withTransaction: withPgTransaction, query: pgQuery }
      );

      let firstOwnId;
      for (let i = 0; i < 499; i += 1) {
        const res = await pool.query(
          `INSERT INTO pack_inventory_items (user_id, source_label, player_id, pool, ovr, position, acquired_via, card_snapshot_json)
           VALUES ($1, 'Seed', $2, 'C', 100, 'CM', 'draft_1x', $3::jsonb) RETURNING id`,
          [userId, `pg-seed-${i}`, JSON.stringify(makeSnapshot(`pg-seed-${i}`, 100, 'CM'))]
        );
        if (i === 0) firstOwnId = res.rows[0].id;
      }
      const deletedRes = await pool.query(
        `INSERT INTO pack_inventory_items (user_id, source_label, player_id, pool, ovr, position, acquired_via, card_snapshot_json, deleted_at)
         VALUES ($1, 'Seed', 'pg-del', 'C', 100, 'CM', 'draft_1x', $2::jsonb, NOW()) RETURNING id`,
        [userId, JSON.stringify(makeSnapshot('pg-del', 100, 'CM'))]
      );
      const foreignRes = await pool.query(
        `INSERT INTO pack_inventory_items (user_id, source_label, player_id, pool, ovr, position, acquired_via, card_snapshot_json)
         VALUES ($1, 'Seed', 'pg-foreign', 'C', 100, 'CM', 'draft_1x', $2::jsonb) RETURNING id`,
        [otherUserId, JSON.stringify(makeSnapshot('pg-foreign', 100, 'CM'))]
      );

      const race = await Promise.allSettled([
        restoreInventoryItem(
          { userId, itemId: deletedRes.rows[0].id, now: NOW },
          { withTransaction: withPgTransaction }
        ),
        openDraftPacks(
          { userId, eventId: event.id, count: 1, idempotencyKey: `pg-cap-${randomUUID()}`, now: NOW },
          { withTransaction: withPgTransaction, randFloat: () => 0.99 }
        )
      ]);
      assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
      assert.equal(race.find((r) => r.status === 'rejected').reason.code, 'INVENTORY_FULL');

      await assert.rejects(
        () => softDeleteInventoryItems(
          { userId, itemIds: [firstOwnId, foreignRes.rows[0].id], now: NOW },
          { withTransaction: withPgTransaction }
        ),
        (err) => err instanceof PackOpenerError && err.status === 404 && err.code === 'ITEM_NOT_FOUND'
      );

      const nineOwnIds = (await pool.query(
        `SELECT id FROM pack_inventory_items WHERE user_id = $1 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 9`,
        [userId]
      )).rows.map((r) => r.id);
      await assert.rejects(
        () => executeExchange(
          {
            userId,
            targetEventId: event.id,
            recipe: 'pool_b',
            itemIds: [...nineOwnIds, foreignRes.rows[0].id],
            idempotencyKey: `pg-ex-foreign-${randomUUID()}`,
            now: NOW
          },
          { withTransaction: withPgTransaction, randFloat: () => 0.5 }
        ),
        (err) => err instanceof PackOpenerError && err.status === 404 && err.code === 'ITEM_NOT_FOUND'
      );
    });

    test('4. preserve_clamped, DRAFT_PAUSED, and claimExtraTimePick while paused', async () => {
      const userId = await createTestUser();
      const adminId = await createTestUser();
      await seedWalletDirect(userId, 300);

      for (let i = 1; i <= 12; i += 1) {
        const pid = `pg-et-${i}`;
        await pool.query(
          `INSERT INTO player_stats (id, player_id, name, ovr, position, event, card_background, player_image, rank, date_added)
           VALUES ($1, $1, $2, $3, 'ST', 'ET', $4, $5, 0, NOW())
           ON CONFLICT (id) DO NOTHING`,
          [pid, `ET ${i}`, 126 - i, `https://cdn.example/bg/${pid}.png`, `https://cdn.example/p/${pid}.png`]
        );
      }
      await refreshExtraTimePoolRevision(
        { poolType: 'top50', decay: 0.5, userId: adminId, now: NOW },
        { withTransaction: withPgTransaction, playerPool: pool }
      );

      const { event } = await createPackEventWithRevision(
        { payload: makeUniqueEventPayload({ guaranteeA: 70, guaranteeB: 10 }), userId: adminId, now: NOW },
        { withTransaction: withPgTransaction, query: pgQuery }
      );
      await pool.query(
        `INSERT INTO pack_user_pity (user_id, pity_group_id, pity_a_left, pity_b_left, pulls_since_last_a, total_group_pulls)
         VALUES ($1, $2, 65, 9, 5, 5)`,
        [userId, event.pity_group_id]
      );

      await publishNewPackEventRevision(
        {
          eventId: event.id,
          payload: makeUniqueEventPayload({ slug: event.slug, eventSeriesKey: event.event_series_key, pityGroupId: event.pity_group_id, guaranteeA: 50, guaranteeB: 8 }),
          pityMigrationPolicy: 'preserve_clamped',
          userId: adminId,
          now: NOW
        },
        { withTransaction: withPgTransaction }
      );
      const pityRow = (await pool.query(
        `SELECT pity_a_left, pity_b_left FROM pack_user_pity WHERE user_id = $1 AND pity_group_id = $2`,
        [userId, event.pity_group_id]
      )).rows[0];
      assert.equal(pityRow.pity_a_left, 50);
      assert.equal(pityRow.pity_b_left, 8);

      const pick = await openExtraTimePick(
        { userId, poolType: 'top50', idempotencyKey: `pg-et50-${randomUUID()}`, now: NOW },
        { withTransaction: withPgTransaction, randFloat: () => 0.1 }
      );
      await setPackEventPauseState(
        { eventId: event.id, paused: true, reason: 'Ops pause', userId: adminId, now: NOW },
        { withTransaction: withPgTransaction }
      );

      await assert.rejects(
        () => openDraftPacks(
          { userId, eventId: event.id, count: 1, idempotencyKey: `pg-paused-${randomUUID()}`, now: NOW },
          { withTransaction: withPgTransaction, randFloat: () => 0.99 }
        ),
        (err) => err instanceof PackOpenerError && err.status === 409 && err.code === 'DRAFT_PAUSED'
      );

      const claimed = await claimExtraTimePick(
        { userId, pendingPickId: pick.pendingPick.id, playerId: pick.pendingPick.choices[0].playerId, idempotencyKey: `pg-claim-${randomUUID()}`, now: NOW },
        { withTransaction: withPgTransaction }
      );
      assert.equal(claimed.inventoryItem.sourceLabel, 'Extra Time Top 50');
    });

    test('5-7. Extra Time daily limits, duplicate history + best_10x, and guest import anti-tamper', async () => {
      const userId = await createTestUser();
      const adminId = await createTestUser();
      await seedWalletDirect(userId, 650);

      await refreshExtraTimePoolRevision(
        { poolType: 'top100', decay: 0.5, userId: adminId, now: NOW },
        { withTransaction: withPgTransaction, playerPool: pool }
      );
      const p1 = await openExtraTimePick(
        { userId, poolType: 'top100', idempotencyKey: `pg-et100a-${randomUUID()}`, now: NOW },
        { withTransaction: withPgTransaction, randFloat: () => 0.1 }
      );
      await assert.rejects(
        () => openExtraTimePick(
          { userId, poolType: 'top100', idempotencyKey: `pg-et100dup-${randomUUID()}`, now: NOW },
          { withTransaction: withPgTransaction, randFloat: () => 0.1 }
        ),
        (err) => err instanceof PackOpenerError && err.status === 409 && err.code === 'PENDING_PICK_EXISTS'
      );
      await claimExtraTimePick(
        { userId, pendingPickId: p1.pendingPick.id, playerId: p1.pendingPick.choices[0].playerId, idempotencyKey: `pg-et100ac-${randomUUID()}`, now: NOW },
        { withTransaction: withPgTransaction }
      );
      const p2 = await openExtraTimePick(
        { userId, poolType: 'top100', idempotencyKey: `pg-et100b-${randomUUID()}`, now: NOW },
        { withTransaction: withPgTransaction, randFloat: () => 0.2 }
      );
      await claimExtraTimePick(
        { userId, pendingPickId: p2.pendingPick.id, playerId: p2.pendingPick.choices[0].playerId, idempotencyKey: `pg-et100bc-${randomUUID()}`, now: NOW },
        { withTransaction: withPgTransaction }
      );
      await assert.rejects(
        () => openExtraTimePick(
          { userId, poolType: 'top100', idempotencyKey: `pg-et100c-${randomUUID()}`, now: NOW },
          { withTransaction: withPgTransaction, randFloat: () => 0.3 }
        ),
        (err) => err instanceof PackOpenerError && err.status === 409 && err.code === 'DAILY_LIMIT_REACHED'
      );

      await refreshExtraTimePoolRevision(
        { poolType: 'top50', decay: 0.5, userId: adminId, now: NOW },
        { withTransaction: withPgTransaction, playerPool: pool }
      );
      const p50 = await openExtraTimePick(
        { userId, poolType: 'top50', idempotencyKey: `pg-et50a-${randomUUID()}`, now: NOW },
        { withTransaction: withPgTransaction, randFloat: () => 0.1 }
      );
      await claimExtraTimePick(
        { userId, pendingPickId: p50.pendingPick.id, playerId: p50.pendingPick.choices[0].playerId, idempotencyKey: `pg-et50ac-${randomUUID()}`, now: NOW },
        { withTransaction: withPgTransaction }
      );
      await assert.rejects(
        () => openExtraTimePick(
          { userId, poolType: 'top50', idempotencyKey: `pg-et50b-${randomUUID()}`, now: NOW },
          { withTransaction: withPgTransaction, randFloat: () => 0.1 }
        ),
        (err) => err instanceof PackOpenerError && err.status === 409 && err.code === 'DAILY_LIMIT_REACHED'
      );

      const { event } = await createPackEventWithRevision(
        {
          payload: makeUniqueEventPayload({
            poolAssignments: {
              A: [makePlayerRow({ player_id: 'pg-only-a', ovr: 124, position: 'ST' })],
              B: [makePlayerRow({ player_id: 'pg-only-b', ovr: 118, position: 'CM' })],
              C: [makePlayerRow({ player_id: 'pg-only-c', ovr: 110, position: 'CB' })]
            }
          }),
          userId: adminId,
          now: NOW
        },
        { withTransaction: withPgTransaction, query: pgQuery }
      );
      const d1 = await openDraftPacks(
        { userId, eventId: event.id, count: 1, idempotencyKey: `pg-d1-${randomUUID()}`, now: NOW },
        { withTransaction: withPgTransaction, randFloat: () => 0.99 }
      );
      await softDeleteInventoryItems(
        { userId, itemIds: [d1.inventoryItems[0].id], now: NOW },
        { withTransaction: withPgTransaction }
      );
      const d2 = await openDraftPacks(
        { userId, eventId: event.id, count: 1, idempotencyKey: `pg-d2-${randomUUID()}`, now: NOW },
        { withTransaction: withPgTransaction, randFloat: () => 0.99 }
      );
      assert.equal(d2.pulls[0].isDuplicate, true);

      await pool.query(
        `UPDATE pack_user_wallets
         SET best_10x_score = 10035001120,
             best_10x_opening_json = '{"score":10035001120,"batchId":"pg-existing"}'::jsonb
         WHERE user_id = $1`,
        [userId]
      );
      await openDraftPacks(
        { userId, eventId: event.id, count: 10, idempotencyKey: `pg-ten-worse-${randomUUID()}`, now: NOW },
        { withTransaction: withPgTransaction, randFloat: () => 0.99 }
      );
      const afterWorse = (await pool.query(`SELECT best_10x_opening_json FROM pack_user_wallets WHERE user_id = $1`, [userId])).rows[0];
      assert.equal(afterWorse.best_10x_opening_json.batchId, 'pg-existing');

      let call = 0;
      const tenBetter = await openDraftPacks(
        { userId, eventId: event.id, count: 10, idempotencyKey: `pg-ten-better-${randomUUID()}`, now: new Date(NOW.getTime() + 1000) },
        { withTransaction: withPgTransaction, randFloat: () => (++call <= 2 ? 0.001 : 0.99) }
      );
      const afterBetter = (await pool.query(`SELECT best_10x_opening_json FROM pack_user_wallets WHERE user_id = $1`, [userId])).rows[0];
      assert.equal(afterBetter.best_10x_opening_json.batchId, tenBetter.batchId);

      const guestUserId = await createTestUser();
      await pool.query(
        `INSERT INTO player_stats (id, player_id, name, ovr, position, event, card_background, player_image, rank, date_added)
         VALUES ('pg-real', 'pg-real', 'DB Card', 115, 'LW', 'ET', 'https://cdn.example/bg/r.png', 'https://cdn.example/p/r.png', 0, NOW()),
                ('pg-zero', 'pg-zero', 'Zero Card', 0, 'LW', 'ET', 'https://cdn.example/bg/z.png', 'https://cdn.example/p/z.png', 0, NOW())
         ON CONFLICT (id) DO NOTHING`
      );
      const imported = await importGuestCollection(
        {
          userId: guestUserId,
          verifiedGuestReceipt: { gid: 'pg-g1', welcomeBonusClaimed: true, vouchersRemaining: 10, lastGrantDateUtc: TODAY },
          guestItems: [
            { playerId: 'pg-real', pool: 'C', ovr: 999, name: 'HACKED' },
            { playerId: 'pg-zero', pool: 'A', ovr: 999, name: 'BAD_OVR' }
          ],
          guestPity: {},
          now: NOW
        },
        { withTransaction: withPgTransaction, playerPool: pool }
      );
      assert.equal(imported.wallet.vouchersRemaining, 10);
      assert.equal(imported.importedCount, 1);
      assert.equal(imported.skippedCount, 1);
      assert.equal(imported.importedItems[0].ovr, 115);

      await assert.rejects(
        () => importGuestCollection(
          {
            userId: guestUserId,
            verifiedGuestReceipt: { gid: 'pg-g1', welcomeBonusClaimed: true, vouchersRemaining: 10, lastGrantDateUtc: TODAY },
            guestItems: [],
            guestPity: {},
            now: NOW
          },
          { withTransaction: withPgTransaction, playerPool: pool }
        ),
        (err) => err instanceof PackOpenerError && err.status === 409 && err.code === 'ALREADY_MIGRATED'
      );
    });
  }
);

describe('Pack Opener API Route Handlers (Task 6)', () => {
  const ROUTE_BLOG_SECRET = 'test-pack-opener-blog-secret-32-chars-min';
  const ROUTE_GUEST_SECRET = 'test-pack-opener-guest-secret-32-chars-min';
  const ROUTE_EDITOR_ID = '11111111-1111-4111-8111-111111111111';
  const ROUTE_ADMIN_ID = '22222222-2222-4222-8222-222222222222';
  const ROUTE_USER_ID = '33333333-3333-4333-8333-333333333333';
  const ROUTE_USER_SESSION_TOKEN = 'test-user-session-token-route-suite';

  let hooksInstalled = false;
  let prevEnv;
  let prevBlogPool;
  let prevPlayerPool;
  let revalidatedPaths;
  let routeDb;
  let routePlayerPool;
  let createSignedBlogSessionToken;
  let signGuestReceipt;
  let GUEST_RECEIPT_COOKIE;
  let routes;
  let seededEventId;
  let seededEventSlug;
  let editorToken;
  let adminToken;

  function makeFakeUserPool(baseDb, usersById, sessionsByToken) {
    return {
      async query(sql, params = []) {
        const normalized = sql.replace(/\s+/g, ' ').trim();
        if (normalized.includes('FROM users WHERE id = $1')) {
          const user = usersById.get(params[0]) || null;
          return { rows: user ? [{ ...user }] : [], rowCount: user ? 1 : 0 };
        }
        if (normalized.includes('FROM sessions s') && normalized.includes('JOIN users u')) {
          const session = sessionsByToken.get(params[0]) || null;
          if (!session) return { rows: [], rowCount: 0 };
          const user = usersById.get(session.user_id) || null;
          if (!user) return { rows: [], rowCount: 0 };
          return {
            rows: [{
              session_id: session.id,
              session_user_id: session.user_id,
              session_token: session.session_token,
              user_agent: null,
              ip_address: null,
              expires_at: session.expires_at,
              session_created_at: NOW.toISOString(),
              session_updated_at: NOW.toISOString(),
              user_id: user.id,
              name: user.name,
              display_name: user.name,
              email: user.email,
              password_hash: null,
              role: user.role,
              is_active: user.is_active,
              session_version: user.session_version,
              avatar_url: null,
              user_created_at: NOW.toISOString(),
              user_updated_at: NOW.toISOString()
            }],
            rowCount: 1
          };
        }
        if (normalized.includes('FROM oauth_accounts WHERE user_id = $1')) {
          return { rows: [], rowCount: 0 };
        }
        return baseDb.query(sql, params);
      },
      async connect() {
        return {
          query: (sql, params = []) => {
            const normalized = sql.replace(/\s+/g, ' ').trim();
            if (normalized.includes('FROM users WHERE id = $1')) {
              const user = usersById.get(params[0]) || null;
              return Promise.resolve({ rows: user ? [{ ...user }] : [], rowCount: user ? 1 : 0 });
            }
            return baseDb.query(sql, params);
          },
          release: () => {}
        };
      }
    };
  }

  function makeEventBody(overrides = {}) {
    return {
      slug: overrides.slug || `route-event-${randomUUID().slice(0, 8)}`,
      name: overrides.name || 'Route Test Event',
      eventSeriesKey: overrides.eventSeriesKey || `route-series-${randomUUID().slice(0, 8)}`,
      draftLetter: overrides.draftLetter || 'A',
      source: 'fc_mobile_event',
      status: overrides.status || 'active',
      probAPpm: 15_000,
      probBPpm: 180_000,
      probCPpm: 805_000,
      guaranteeA: 70,
      guaranteeB: 10,
      ovrDecayA: 0.5,
      ovrDecayB: 0.5,
      ovrDecayC: 0.5,
      tradableChancePpm: 100_000,
      bonusCoins: 1000,
      poolAssignments: {
        A: [makePlayerRow({ player_id: 'rt-a1', ovr: 124, position: 'ST' })],
        B: [makePlayerRow({ player_id: 'rt-b1', ovr: 118, position: 'CM' })],
        C: [makePlayerRow({ player_id: 'rt-c1', ovr: 110, position: 'CB' })]
      },
      ...overrides
    };
  }

  before(async () => {
    prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      BLOG_DATABASE_URL: process.env.BLOG_DATABASE_URL,
      BLOG_SESSION_SECRET: process.env.BLOG_SESSION_SECRET,
      AUTH_SECRET: process.env.AUTH_SECRET,
      NODE_ENV: process.env.NODE_ENV
    };
    process.env.DATABASE_URL = 'postgres://unused-test:unused@127.0.0.1:5432/unused';
    process.env.BLOG_DATABASE_URL = 'postgres://unused-test:unused@127.0.0.1:5432/unused';
    process.env.BLOG_SESSION_SECRET = ROUTE_BLOG_SECRET;
    process.env.AUTH_SECRET = ROUTE_GUEST_SECRET;
    process.env.NODE_ENV = 'test';

    prevBlogPool = globalThis.__zenithBlogDatabasePool;
    prevPlayerPool = globalThis.__zenithPlayerSlugResolverPool;
    revalidatedPaths = [];
    globalThis.__packOpenerTestRevalidatedPaths = revalidatedPaths;
    globalThis.__packOpenerTestCookies = {};

    if (!hooksInstalled) {
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === 'next/server') {
            return nextResolve('next/server.js', context);
          }
          if (specifier === 'next/cache') {
            return { url: 'virtual:pack-opener-next-cache', shortCircuit: true };
          }
          if (specifier === 'next/headers') {
            return { url: 'virtual:pack-opener-next-headers', shortCircuit: true };
          }
          return nextResolve(specifier, context);
        },
        load(url, context, nextLoad) {
          if (url === 'virtual:pack-opener-next-cache') {
            return {
              format: 'module',
              shortCircuit: true,
              source: `export function revalidatePath(p) {
                if (Array.isArray(globalThis.__packOpenerTestRevalidatedPaths)) {
                  globalThis.__packOpenerTestRevalidatedPaths.push(p);
                }
              }`
            };
          }
          if (url === 'virtual:pack-opener-next-headers') {
            return {
              format: 'module',
              shortCircuit: true,
              source: `export function cookies() {
                return {
                  get(name) {
                    const bag = globalThis.__packOpenerTestCookies || {};
                    return Object.hasOwn(bag, name) ? { name, value: bag[name] } : undefined;
                  }
                };
              }`
            };
          }
          return nextLoad(url, context, nextLoad);
        }
      });
      hooksInstalled = true;
    }

    const sessionMod = await import('../src/lib/server/blog/session.mjs');
    createSignedBlogSessionToken = sessionMod.createSignedBlogSessionToken;
    const guestMod = await import('../src/lib/server/pack-opener/guest-token.mjs');
    signGuestReceipt = guestMod.signGuestReceipt;
    GUEST_RECEIPT_COOKIE = guestMod.GUEST_RECEIPT_COOKIE;

    editorToken = await createSignedBlogSessionToken(
      { userId: ROUTE_EDITOR_ID, role: 'editor', sessionVersion: 1 },
      process.env
    );
    adminToken = await createSignedBlogSessionToken(
      { userId: ROUTE_ADMIN_ID, role: 'admin', sessionVersion: 1 },
      process.env
    );

    routeDb = createFakeBlogDb();
    routePlayerPool = createFakePlayerPool([
      makePlayerRow({ player_id: 'rt-import-1', name: 'Legit Card', ovr: 114, position: 'ST', event: 'Winter Wonders' }),
      makePlayerRow({ player_id: 'rt-et-1', name: 'ET 1', ovr: 120, position: 'ST', event: 'Winter Wonders' }),
      makePlayerRow({ player_id: 'rt-et-2', name: 'ET 2', ovr: 119, position: 'LW', event: 'Winter Wonders' }),
      makePlayerRow({ player_id: 'rt-et-3', name: 'ET 3', ovr: 118, position: 'CM', event: 'Winter Wonders' }),
      makePlayerRow({ player_id: 'rt-et-4', name: 'ET 4', ovr: 117, position: 'CB', event: 'Winter Wonders' })
    ]);

    const usersById = new Map([
      [ROUTE_EDITOR_ID, {
        id: ROUTE_EDITOR_ID,
        name: 'Editor User',
        email: 'editor@example.test',
        role: 'editor',
        is_active: true,
        session_version: 1,
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString()
      }],
      [ROUTE_ADMIN_ID, {
        id: ROUTE_ADMIN_ID,
        name: 'Admin User',
        email: 'admin@example.test',
        role: 'admin',
        is_active: true,
        session_version: 1,
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString()
      }],
      [ROUTE_USER_ID, {
        id: ROUTE_USER_ID,
        name: 'Player User',
        email: 'player@example.test',
        role: 'user',
        is_active: true,
        session_version: 1,
        created_at: NOW.toISOString(),
        updated_at: NOW.toISOString()
      }]
    ]);

    const sessionsByToken = new Map([
      [ROUTE_USER_SESSION_TOKEN, {
        id: '44444444-4444-4444-8444-444444444444',
        user_id: ROUTE_USER_ID,
        session_token: ROUTE_USER_SESSION_TOKEN,
        expires_at: new Date(Date.now() + 86_400_000).toISOString()
      }]
    ]);

    globalThis.__zenithBlogDatabasePool = makeFakeUserPool(routeDb, usersById, sessionsByToken);
    globalThis.__zenithPlayerSlugResolverPool = routePlayerPool;

    const seeded = await createPackEventWithRevision(
      {
        payload: makeEventBody({ slug: 'route-seeded-event', eventSeriesKey: 'route-seeded-series' }),
        userId: ROUTE_ADMIN_ID,
        now: NOW
      },
      { withTransaction: routeDb.withTransaction }
    );
    seededEventId = seeded.event.id;
    seededEventSlug = seeded.event.slug;

    routes = {
      publicEvents: await import('../app/api/pack-opener/events/route.js'),
      publicEventBySlug: await import('../app/api/pack-opener/events/[slug]/route.js'),
      publicExtraTime: await import('../app/api/pack-opener/extra-time/route.js'),
      guestSession: await import('../app/api/pack-opener/guest-session/route.js'),
      state: await import('../app/api/pack-opener/state/route.js'),
      history: await import('../app/api/pack-opener/history/route.js'),
      open: await import('../app/api/pack-opener/open/route.js'),
      exchange: await import('../app/api/pack-opener/exchange/route.js'),
      extraTimeOpen: await import('../app/api/pack-opener/extra-time/open/route.js'),
      extraTimeClaim: await import('../app/api/pack-opener/extra-time/claim/route.js'),
      inventoryItem: await import('../app/api/pack-opener/inventory/[id]/route.js'),
      inventoryRestore: await import('../app/api/pack-opener/inventory/[id]/restore/route.js'),
      inventoryBatchDelete: await import('../app/api/pack-opener/inventory/batch-delete/route.js'),
      guestImport: await import('../app/api/pack-opener/guest-import/route.js'),
      adminSourceEvents: await import('../app/api/admin/pack-opener/source-events/route.js'),
      adminSourcePlayers: await import('../app/api/admin/pack-opener/source-events/players/route.js'),
      adminEvents: await import('../app/api/admin/pack-opener/events/route.js'),
      adminEventById: await import('../app/api/admin/pack-opener/events/[id]/route.js'),
      adminPublish: await import('../app/api/admin/pack-opener/events/[id]/publish/route.js'),
      adminPause: await import('../app/api/admin/pack-opener/events/[id]/pause/route.js'),
      adminExtraTimeRefresh: await import('../app/api/admin/pack-opener/extra-time/refresh/route.js')
    };
  });

  after(() => {
    if (prevBlogPool === undefined) delete globalThis.__zenithBlogDatabasePool;
    else globalThis.__zenithBlogDatabasePool = prevBlogPool;
    if (prevPlayerPool === undefined) delete globalThis.__zenithPlayerSlugResolverPool;
    else globalThis.__zenithPlayerSlugResolverPool = prevPlayerPool;
    delete globalThis.__packOpenerTestCookies;
    delete globalThis.__packOpenerTestRevalidatedPaths;

    for (const [key, value] of Object.entries(prevEnv || {})) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test('unauthenticated POST /api/admin/pack-opener/events returns 401 JSON (never 307/500)', async () => {
    globalThis.__packOpenerTestCookies = {};
    const req = new Request('http://localhost/api/admin/pack-opener/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(makeEventBody())
    });

    const res = await routes.adminEvents.POST(req);
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.equal(typeof body.error, 'string');
    assert.equal(res.headers.get('location'), null);
  });

  test('editor calling admin pause route returns 403 JSON; admin succeeds with 200 and revalidates', async () => {
    revalidatedPaths.length = 0;

    globalThis.__packOpenerTestCookies = { zenith_blog_admin_session: editorToken };
    const editorRes = await routes.adminPause.POST(
      new Request(`http://localhost/api/admin/pack-opener/events/${seededEventId}/pause`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paused: true, reason: 'Editor attempt' })
      }),
      { params: { id: seededEventId } }
    );
    assert.equal(editorRes.status, 403);
    assert.equal(revalidatedPaths.length, 0);

    globalThis.__packOpenerTestCookies = { zenith_blog_admin_session: adminToken };
    const adminPauseRes = await routes.adminPause.POST(
      new Request(`http://localhost/api/admin/pack-opener/events/${seededEventId}/pause`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paused: true, reason: 'Maintenance check' })
      }),
      { params: { id: seededEventId } }
    );
    assert.equal(adminPauseRes.status, 200);
    const pausedPayload = await adminPauseRes.json();
    assert.equal(pausedPayload.event.status, 'paused');
    assert.ok(revalidatedPaths.includes('/tools/pack-opener'));

    const adminResumeRes = await routes.adminPause.POST(
      new Request(`http://localhost/api/admin/pack-opener/events/${seededEventId}/pause`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ paused: false })
      }),
      { params: { id: seededEventId } }
    );
    assert.equal(adminResumeRes.status, 200);
    const resumedPayload = await adminResumeRes.json();
    assert.equal(resumedPayload.event.status, 'active');
  });

  test('garbage zenith_pack_guest cookie fails closed cleanly on /state, /guest-session, and /guest-import', async () => {
    const garbageCookie = `${GUEST_RECEIPT_COOKIE}=corrupt.%E0%A4%A.not-hmac!!!`;

    const stateRes = await routes.state.GET(
      new Request('http://localhost/api/pack-opener/state', {
        headers: { cookie: garbageCookie }
      })
    );
    assert.equal(stateRes.status, 401);
    const stateBody = await stateRes.json();
    assert.equal(typeof stateBody.error, 'string');

    const getGuestRes = await routes.guestSession.GET(
      new Request('http://localhost/api/pack-opener/guest-session', {
        headers: { cookie: garbageCookie }
      })
    );
    assert.equal(getGuestRes.status, 200);
    const getGuestBody = await getGuestRes.json();
    assert.equal(getGuestBody.hasReceipt, false);
    assert.equal(getGuestBody.receipt, null);
    assert.equal(getGuestBody.invalidCookie, true);
    assert.equal(getGuestRes.headers.get('set-cookie'), null);

    const postGuestRes = await routes.guestSession.POST(
      new Request('http://localhost/api/pack-opener/guest-session', {
        method: 'POST',
        headers: { cookie: garbageCookie, 'content-type': 'application/json' },
        body: JSON.stringify({ vouchersRemaining: 650, welcomeBonusClaimed: false })
      })
    );
    assert.equal(postGuestRes.status, 200);
    const postGuestBody = await postGuestRes.json();
    assert.equal(postGuestBody.hasReceipt, true);
    assert.equal(postGuestBody.receipt.welcomeBonusClaimed, true);
    assert.equal(postGuestBody.receipt.vouchersRemaining, 250);
    assert.match(postGuestRes.headers.get('set-cookie') || '', /zenith_pack_guest=/);

    const importRes = await routes.guestImport.POST(
      new Request('http://localhost/api/pack-opener/guest-import', {
        method: 'POST',
        headers: {
          cookie: `${garbageCookie}; zenith_session=${ROUTE_USER_SESSION_TOKEN}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          vouchersRemaining: 650,
          welcomeBonusClaimed: false,
          guestItems: [{ playerId: 'rt-import-1', pool: 'C', ovr: 999, name: 'SPOOFED' }],
          guestPity: {}
        })
      })
    );
    assert.equal(importRes.status, 200);
    const importBody = await importRes.json();
    // Corrupt receipt passes null so server grants single initial 250, ignoring spoofed 650.
    assert.equal(importBody.wallet.vouchersRemaining, 250);
    assert.equal(importBody.importedCount, 1);
    assert.equal(importBody.importedItems[0].ovr, 114);
    assert.match(importRes.headers.get('set-cookie') || '', /Max-Age=0/i);
  });

  test('valid guest receipt cookie cannot be inflated on POST /guest-session', async () => {
    const validToken = signGuestReceipt(
      {
        gid: 'guest-route-1',
        welcomeBonusClaimed: true,
        vouchersRemaining: 120,
        lastGrantDateUtc: new Date().toISOString().slice(0, 10)
      },
      ROUTE_GUEST_SECRET
    );
    const res = await routes.guestSession.POST(
      new Request('http://localhost/api/pack-opener/guest-session', {
        method: 'POST',
        headers: {
          cookie: `${GUEST_RECEIPT_COOKIE}=${validToken}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({ vouchersRemaining: 650, welcomeBonusClaimed: false })
      })
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.receipt.vouchersRemaining, 120);
    assert.equal(body.receipt.welcomeBonusClaimed, true);
  });

  test('guest-session applies downward clamp before UTC daily grant (never loses +70 or inflates)', async () => {
    const yesterdayUtc = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const priorDayToken = signGuestReceipt(
      {
        gid: 'guest-rollover-1',
        welcomeBonusClaimed: true,
        vouchersRemaining: 120,
        lastGrantDateUtc: yesterdayUtc
      },
      ROUTE_GUEST_SECRET
    );

    const spentRes = await routes.guestSession.POST(
      new Request('http://localhost/api/pack-opener/guest-session', {
        method: 'POST',
        headers: {
          cookie: `${GUEST_RECEIPT_COOKIE}=${priorDayToken}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({ vouchersRemaining: 100, welcomeBonusClaimed: false })
      })
    );
    assert.equal(spentRes.status, 200);
    const spentBody = await spentRes.json();
    assert.equal(spentBody.receipt.vouchersRemaining, 170);
    assert.equal(spentBody.grantedAmount, 70);
    assert.equal(spentBody.walletFull, false);
    assert.equal(spentBody.receipt.welcomeBonusClaimed, true);

    const zeroRes = await routes.guestSession.POST(
      new Request('http://localhost/api/pack-opener/guest-session', {
        method: 'POST',
        headers: {
          cookie: `${GUEST_RECEIPT_COOKIE}=${priorDayToken}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({ vouchersRemaining: 0 })
      })
    );
    assert.equal(zeroRes.status, 200);
    const zeroBody = await zeroRes.json();
    assert.equal(zeroBody.receipt.vouchersRemaining, 70);
    assert.equal(zeroBody.grantedAmount, 70);
    assert.equal(zeroBody.walletFull, false);

    const spoofRes = await routes.guestSession.POST(
      new Request('http://localhost/api/pack-opener/guest-session', {
        method: 'POST',
        headers: {
          cookie: `${GUEST_RECEIPT_COOKIE}=${priorDayToken}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({ vouchersRemaining: 650, welcomeBonusClaimed: false })
      })
    );
    assert.equal(spoofRes.status, 200);
    const spoofBody = await spoofRes.json();
    assert.equal(spoofBody.receipt.vouchersRemaining, 190);
    assert.equal(spoofBody.grantedAmount, 70);
    assert.equal(spoofBody.walletFull, false);
    assert.equal(spoofBody.receipt.welcomeBonusClaimed, true);
  });

  test('Idempotency-Key validation and INVALID_JSON handling on mutating user routes', async () => {
    const authHeaders = {
      cookie: `zenith_session=${ROUTE_USER_SESSION_TOKEN}`,
      'content-type': 'application/json'
    };

    const missingKeyRes = await routes.open.POST(
      new Request('http://localhost/api/pack-opener/open', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ eventId: seededEventId, count: 1 })
      })
    );
    assert.equal(missingKeyRes.status, 400);
    assert.equal((await missingKeyRes.json()).code, 'MISSING_IDEMPOTENCY_KEY');

    const longKeyRes = await routes.open.POST(
      new Request('http://localhost/api/pack-opener/open', {
        method: 'POST',
        headers: { ...authHeaders, 'Idempotency-Key': 'x'.repeat(256) },
        body: JSON.stringify({ eventId: seededEventId, count: 1 })
      })
    );
    assert.equal(longKeyRes.status, 400);
    assert.equal((await longKeyRes.json()).code, 'INVALID_IDEMPOTENCY_KEY');

    for (const [handler, url, payload] of [
      [routes.exchange.POST, 'http://localhost/api/pack-opener/exchange', { targetEventId: seededEventId, recipe: 'pool_b', itemIds: ['a'] }],
      [routes.extraTimeOpen.POST, 'http://localhost/api/pack-opener/extra-time/open', { poolType: 'top50' }],
      [routes.extraTimeClaim.POST, 'http://localhost/api/pack-opener/extra-time/claim', { pendingPickId: 'p1', playerId: '1' }]
    ]) {
      const res = await handler(
        new Request(url, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify(payload)
        })
      );
      assert.equal(res.status, 400);
      assert.equal((await res.json()).code, 'MISSING_IDEMPOTENCY_KEY');
    }

    const badJsonRes = await routes.open.POST(
      new Request('http://localhost/api/pack-opener/open', {
        method: 'POST',
        headers: { ...authHeaders, 'Idempotency-Key': 'valid-key-1' },
        body: '{not-valid-json'
      })
    );
    assert.equal(badJsonRes.status, 400);
    assert.equal((await badJsonRes.json()).code, 'INVALID_JSON');
  });

  test('public GET routes set Cache-Control and return serverNowUtc + nextGrantAtUtc', async () => {
    const eventsRes = await routes.publicEvents.GET(new Request('http://localhost/api/pack-opener/events?view=all'));
    assert.equal(eventsRes.status, 200);
    assert.equal(eventsRes.headers.get('cache-control'), 'public, s-maxage=60, stale-while-revalidate=300');
    const eventsBody = await eventsRes.json();
    assert.ok(Array.isArray(eventsBody.events));
    assert.ok(eventsBody.serverNowUtc);
    assert.ok(eventsBody.nextGrantAtUtc);

    const detailRes = await routes.publicEventBySlug.GET(
      new Request(`http://localhost/api/pack-opener/events/${seededEventSlug}`),
      { params: { slug: seededEventSlug } }
    );
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.headers.get('cache-control'), 'public, s-maxage=60, stale-while-revalidate=300');
    const detailBody = await detailRes.json();
    assert.equal(detailBody.event.slug, seededEventSlug);
    assert.ok(detailBody.serverNowUtc);
    assert.ok(detailBody.nextGrantAtUtc);

    assert.equal(routes.publicExtraTime.dynamic, 'force-dynamic');
    const etRes = await routes.publicExtraTime.GET(new Request('http://localhost/api/pack-opener/extra-time'));
    assert.equal(etRes.status, 200);
    assert.equal(etRes.headers.get('cache-control'), 'public, s-maxage=60, stale-while-revalidate=300');
    const etBody = await etRes.json();
    assert.ok(Array.isArray(etBody.pools));
    assert.ok(etBody.serverNowUtc);
    assert.ok(etBody.nextGrantAtUtc);
  });

  test('admin routes validate guaranteeA/guaranteeB bounds and revalidate on create/publish/refresh', async () => {
    globalThis.__packOpenerTestCookies = { zenith_blog_admin_session: editorToken };
    revalidatedPaths.length = 0;

    const badBoundsRes = await routes.adminEvents.POST(
      new Request('http://localhost/api/admin/pack-opener/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(makeEventBody({ guaranteeA: 10, guaranteeB: 15 }))
      })
    );
    assert.equal(badBoundsRes.status, 400);
    assert.equal((await badBoundsRes.json()).code, 'INVALID_GUARANTEE');

    const overMaxRes = await routes.adminEvents.POST(
      new Request('http://localhost/api/admin/pack-opener/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(makeEventBody({ guaranteeA: 501, guaranteeB: 10 }))
      })
    );
    assert.equal(overMaxRes.status, 400);
    assert.equal((await overMaxRes.json()).code, 'INVALID_GUARANTEE');

    const createRes = await routes.adminEvents.POST(
      new Request('http://localhost/api/admin/pack-opener/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(makeEventBody({ slug: 'route-created-event' }))
      })
    );
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    assert.equal(created.event.slug, 'route-created-event');
    assert.ok(revalidatedPaths.includes('/tools/pack-opener'));

    revalidatedPaths.length = 0;
    const refreshRes = await routes.adminExtraTimeRefresh.POST(
      new Request('http://localhost/api/admin/pack-opener/extra-time/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ poolType: 'top50', decay: 0.5 })
      })
    );
    assert.equal(refreshRes.status, 200);
    assert.ok(revalidatedPaths.includes('/tools/pack-opener'));

    const sourceEventsRes = await routes.adminSourceEvents.GET(
      new Request('http://localhost/api/admin/pack-opener/source-events?query=Winter&limit=10')
    );
    assert.equal(sourceEventsRes.status, 200);
    assert.ok((await sourceEventsRes.json()).events.length >= 1);

    const sourcePlayersRes = await routes.adminSourcePlayers.GET(
      new Request('http://localhost/api/admin/pack-opener/source-events/players?event=Winter%20Wonders')
    );
    assert.equal(sourcePlayersRes.status, 200);
    assert.ok((await sourcePlayersRes.json()).players.length >= 1);

    const listAdminRes = await routes.adminEvents.GET();
    assert.equal(listAdminRes.status, 200);
    assert.ok((await listAdminRes.json()).events.length >= 2);

    const getAdminRes = await routes.adminEventById.GET(
      new Request(`http://localhost/api/admin/pack-opener/events/${created.event.id}`),
      { params: { id: created.event.id } }
    );
    assert.equal(getAdminRes.status, 200);

    revalidatedPaths.length = 0;
    const publishRes = await routes.adminPublish.POST(
      new Request(`http://localhost/api/admin/pack-opener/events/${created.event.id}/publish`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(makeEventBody({ guaranteeA: 50, guaranteeB: 10 }))
      }),
      { params: { id: created.event.id } }
    );
    assert.equal(publishRes.status, 200);
    assert.equal((await publishRes.json()).revision.revision_number, 2);
    assert.ok(revalidatedPaths.includes('/tools/pack-opener'));

    revalidatedPaths.length = 0;
    const patchRes = await routes.adminEventById.PATCH(
      new Request(`http://localhost/api/admin/pack-opener/events/${created.event.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(makeEventBody({ guaranteeA: 40, guaranteeB: 10 }))
      }),
      { params: { id: created.event.id } }
    );
    assert.equal(patchRes.status, 200);
    assert.equal((await patchRes.json()).revision.revision_number, 3);
    assert.ok(revalidatedPaths.includes('/tools/pack-opener'));
  });

  test('authenticated user routes execute open, history, inventory delete/restore/batch-delete, extra-time, and exchange', async () => {
    const authCookie = `zenith_session=${ROUTE_USER_SESSION_TOKEN}`;
    const jsonHeaders = (key) => ({
      cookie: authCookie,
      'content-type': 'application/json',
      ...(key ? { 'Idempotency-Key': key } : {})
    });

    const stateRes = await routes.state.GET(
      new Request('http://localhost/api/pack-opener/state', { headers: { cookie: authCookie } })
    );
    assert.equal(stateRes.status, 200);
    const stateBody = await stateRes.json();
    assert.equal(stateBody.wallet.userId, ROUTE_USER_ID);
    assert.equal(stateBody.wallet.vouchersRemaining, 250);

    const openRes = await routes.open.POST(
      new Request('http://localhost/api/pack-opener/open', {
        method: 'POST',
        headers: jsonHeaders('rt-open-10'),
        body: JSON.stringify({ eventId: seededEventId, count: 10 })
      })
    );
    assert.equal(openRes.status, 200);
    const opened = await openRes.json();
    assert.equal(opened.pulls.length, 10);

    const historyRes = await routes.history.GET(
      new Request('http://localhost/api/pack-opener/history?limit=5', { headers: { cookie: authCookie } })
    );
    assert.equal(historyRes.status, 200);
    const historyBody = await historyRes.json();
    assert.equal(historyBody.items.length, 5);
    assert.ok(historyBody.nextCursor);

    const badLimitRes = await routes.history.GET(
      new Request('http://localhost/api/pack-opener/history?limit=abc', { headers: { cookie: authCookie } })
    );
    assert.equal(badLimitRes.status, 400);

    const firstId = opened.inventoryItems[0].id;
    const delRes = await routes.inventoryItem.DELETE(
      new Request(`http://localhost/api/pack-opener/inventory/${firstId}`, {
        method: 'DELETE',
        headers: { cookie: authCookie }
      }),
      { params: { id: firstId } }
    );
    assert.equal(delRes.status, 200);

    const restoreRes = await routes.inventoryRestore.POST(
      new Request(`http://localhost/api/pack-opener/inventory/${firstId}/restore`, {
        method: 'POST',
        headers: { cookie: authCookie }
      }),
      { params: { id: firstId } }
    );
    assert.equal(restoreRes.status, 200);

    const batchRes = await routes.inventoryBatchDelete.POST(
      new Request('http://localhost/api/pack-opener/inventory/batch-delete', {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify({ itemIds: [firstId] })
      })
    );
    assert.equal(batchRes.status, 200);

    const etOpenRes = await routes.extraTimeOpen.POST(
      new Request('http://localhost/api/pack-opener/extra-time/open', {
        method: 'POST',
        headers: jsonHeaders('rt-et-open-1'),
        body: JSON.stringify({ poolType: 'top50' })
      })
    );
    assert.equal(etOpenRes.status, 200);
    const etOpened = await etOpenRes.json();
    assert.equal(etOpened.pendingPick.choices.length, 4);

    const etClaimRes = await routes.extraTimeClaim.POST(
      new Request('http://localhost/api/pack-opener/extra-time/claim', {
        method: 'POST',
        headers: jsonHeaders('rt-et-claim-1'),
        body: JSON.stringify({
          pendingPickId: etOpened.pendingPick.id,
          playerId: etOpened.pendingPick.choices[0].playerId
        })
      })
    );
    assert.equal(etClaimRes.status, 200);
    assert.equal((await etClaimRes.json()).inventoryItem.sourceLabel, 'Extra Time Top 50');

    // Seed 10 Pool C cards for a quick exchange route smoke test.
    const fodderIds = routeDb.seedInventory(ROUTE_USER_ID, 10, 'C', 108).map((i) => i.id);
    const exRes = await routes.exchange.POST(
      new Request('http://localhost/api/pack-opener/exchange', {
        method: 'POST',
        headers: jsonHeaders('rt-ex-1'),
        body: JSON.stringify({ targetEventId: seededEventId, recipe: 'pool_b', itemIds: fodderIds })
      })
    );
    const exBody = await exRes.json();
    assert.equal(exRes.status, 200, JSON.stringify(exBody));
    assert.equal(exBody.rewardItem.pool, 'B');
  });

  test('twin dedupe collapses same (name, ovr, event) cards across tradable/untradable split', async () => {
    const keyTradable = buildCardIdentityKey({
      name: 'Courtois',
      ovr: 124,
      position: 'ST',
      eventName: 'Shapeshifters',
      isUntradable: false
    });
    const keyUntradable = buildCardIdentityKey({
      name: '  coúrtois  ',
      ovr: 124,
      position: 'GK',
      eventName: 'SHAPESHIFTERS',
      isUntradable: true
    });
    const keyDifferentOvr = buildCardIdentityKey({
      name: 'Courtois',
      ovr: 123,
      eventName: 'Shapeshifters'
    });
    const keyDifferentEvent = buildCardIdentityKey({
      name: 'Courtois',
      ovr: 124,
      eventName: 'TOTY'
    });
    assert.equal(keyTradable, 'courtois|124|shapeshifters');
    assert.equal(keyTradable, keyUntradable);
    assert.notEqual(keyTradable, keyDifferentOvr);
    assert.notEqual(keyTradable, keyDifferentEvent);

    const db = createFakeBlogDb();
    const adminId = randomUUID();
    const userId = randomUUID();
    db.seedWallet({ user_id: userId, vouchers_remaining: 50 });

    const { event, revision } = await createPackEventWithRevision(
      {
        payload: makeStandardEventPayload({
          slug: 'shapeshifters-draft-a',
          poolAssignments: {
            A: [
              makePlayerRow({ player_id: 'c-untrad', name: 'Courtois', ovr: 124, position: 'ST', event: 'Shapeshifters', is_untradable: true }),
              makePlayerRow({ player_id: 'c-trad', name: 'Courtois', ovr: 124, position: 'ST', event: 'Shapeshifters', is_untradable: false })
            ],
            B: [
              makePlayerRow({ player_id: 'd-untrad', name: 'Davies', ovr: 123, position: 'ST', event: 'Shapeshifters', is_untradable: true }),
              makePlayerRow({ player_id: 'd-trad', name: 'Davies', ovr: 123, position: 'ST', event: 'Shapeshifters', is_untradable: false }),
              makePlayerRow({ player_id: 'p-trad', name: 'Pedri', ovr: 123, position: 'RW', event: 'Shapeshifters', is_untradable: false })
            ],
            C: [
              makePlayerRow({ player_id: 'k-untrad', name: 'Kahn', ovr: 118, position: 'GK', event: 'Shapeshifters', is_untradable: true }),
              makePlayerRow({ player_id: 'k-trad', name: 'Kahn', ovr: 118, position: 'GK', event: 'Shapeshifters', is_untradable: false })
            ]
          }
        }),
        userId: adminId,
        now: NOW
      },
      { withTransaction: db.withTransaction, query: db.query }
    );

    // 1. Publishing collapses twins so only 1 tradable row per card is stored.
    const saved = db.getState().pack_event_revision_players.filter((p) => p.revision_id === revision.id);
    assert.equal(saved.length, 4);
    assert.equal(saved.find((p) => p.pool === 'A').player_id, 'c-trad');

    // 2. Inject a legacy untradable twin directly to simulate pre-fix revisions.
    db.getState().pack_event_revision_players.push({
      id: randomUUID(),
      revision_id: revision.id,
      player_id: 'c-legacy-untrad',
      pool: 'A',
      ovr: 124,
      position: 'ST',
      is_max_ovr: false,
      weight_ppm: 1_000_000,
      card_snapshot_json: {
        playerId: 'c-legacy-untrad',
        name: 'Courtois',
        ovr: 124,
        position: 'ST',
        eventName: 'Shapeshifters',
        cardBackground: 'https://cdn.example/bg.png',
        playerImage: 'https://cdn.example/player.png',
        isUntradable: true
      }
    });

    const detail = await getPublicPackEventBySlug('shapeshifters-draft-a', { query: db.query, now: NOW });
    assert.equal(detail.players.filter((p) => p.pool === 'A').length, 1);
    assert.equal(detail.players.filter((p) => p.pool === 'A')[0].playerId, 'c-trad');
    assert.equal(detail.players.length, 4);

    // 3. Opening packs only draws the canonical deduped card.
    const opened = await openDraftPacks(
      { userId, eventId: event.id, count: 10, idempotencyKey: 'twin-open-1', now: NOW },
      { withTransaction: db.withTransaction, randFloat: () => 0.0 }
    );
    const poolAPulls = opened.pulls.filter((p) => p.pool === 'A');
    assert.ok(poolAPulls.length >= 1);
    assert.ok(poolAPulls.every((p) => p.playerId === 'c-trad'));
  });
});
