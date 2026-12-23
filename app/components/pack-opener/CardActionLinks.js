'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { buildPlayerPath } from '../../../src/lib/player-slug.mjs';
import styles from './PackOpener.module.css';

const WATCHLIST_IDS_KEY = 'watchlist';
const WATCHLIST_PLAYERS_KEY = 'watchlistPlayers';
const WATCHLIST_UPDATED_EVENT = 'watchlist-updated';
const COMPARE_PENDING_ADD_KEY = 'compare_pending_add';
const SQUAD_BUILDER_PENDING_PICK_KEY = 'squad_builder_pending_pick';
const PPM_SCALE = 1_000_000;

function toText(value) {
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

function toPositiveInt(value) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
}

export function formatOddsPercent(oddsPpm) {
  const ppm = Number(oddsPpm);
  if (!Number.isFinite(ppm) || ppm <= 0) return '—';
  const pct = ppm / 10_000;
  if (pct < 0.001) return '<0.001%';
  if (pct < 1) return `${pct.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')}%`;
  return `${pct.toFixed(2).replace(/\.00$/, '')}%`;
}

export function formatOddsOneIn(oddsPpm) {
  const ppm = Number(oddsPpm);
  if (!Number.isFinite(ppm) || ppm <= 0) return '—';
  const oneIn = PPM_SCALE / ppm;
  if (oneIn < 10) {
    return `1 in ${oneIn.toFixed(1).replace(/\.0$/, '')}`;
  }
  return `1 in ${Math.round(oneIn).toLocaleString('en-US')}`;
}

export function formatOddsCombined(oddsPpm) {
  const ppm = Number(oddsPpm);
  if (!Number.isFinite(ppm) || ppm <= 0) return '—';
  return `${formatOddsPercent(ppm)} (${formatOddsOneIn(ppm)})`;
}

export function normalizeCardData(card) {
  const source = card && typeof card === 'object' ? card : {};
  const rawSnapshot = source.cardSnapshot && typeof source.cardSnapshot === 'object'
    ? source.cardSnapshot
    : source;

  const playerId = toText(
    source.playerId
      ?? source.player_id
      ?? rawSnapshot.playerId
      ?? rawSnapshot.player_id
      ?? source.id
  );
  const recordId = toText(source.recordId ?? source.record_id ?? rawSnapshot.recordId ?? rawSnapshot.record_id);
  const ovr = toPositiveInt(source.ovr || rawSnapshot.ovr || rawSnapshot.overallrating || source.overallrating);
  const position = toText(source.position || rawSnapshot.position).toUpperCase();
  const name = toText(rawSnapshot.name || source.name) || (playerId ? `Player ${playerId}` : 'Player Card');
  const isUntradable = typeof source.isTradable === 'boolean'
    ? !source.isTradable
    : Boolean(rawSnapshot.isUntradable ?? rawSnapshot.is_untradable ?? source.isUntradable ?? source.is_untradable);
  const club = toText(rawSnapshot.club || rawSnapshot.team || source.club || source.team);
  const league = toText(rawSnapshot.league || source.league);
  const nation = toText(rawSnapshot.nation || rawSnapshot.nation_region || source.nation);
  const eventName = toText(rawSnapshot.eventName || rawSnapshot.event || source.eventName || source.event);
  const sourceLabel = toText(source.sourceLabel || eventName);
  const cardBackground = toText(rawSnapshot.cardBackground || rawSnapshot.card_background || source.cardBackground);
  const playerImage = toText(rawSnapshot.playerImage || rawSnapshot.player_image || source.playerImage);
  const nationFlag = toText(rawSnapshot.nationFlag || rawSnapshot.nation_flag || source.nationFlag);
  const clubFlag = toText(rawSnapshot.clubFlag || rawSnapshot.club_flag || source.clubFlag);
  const leagueImage = toText(rawSnapshot.leagueImage || rawSnapshot.league_image || source.leagueImage);
  const colorRating = toText(rawSnapshot.colorRating || rawSnapshot.color_rating) || '#FFB86B';
  const colorPosition = toText(rawSnapshot.colorPosition || rawSnapshot.color_position) || '#FFFFFF';
  const colorName = toText(rawSnapshot.colorName || rawSnapshot.color_name) || '#FFFFFF';
  const alternatePosition = toText(rawSnapshot.alternatePosition || rawSnapshot.alternate_position);

  const baseOddsPpm = Number.isFinite(Number(source.baseOddsPpm)) && Number(source.baseOddsPpm) > 0
    ? Number(source.baseOddsPpm)
    : null;
  const effectiveOddsPpm = Number.isFinite(Number(source.effectiveOddsPpm)) && Number(source.effectiveOddsPpm) > 0
    ? Number(source.effectiveOddsPpm)
    : null;

  const pool = toText(source.pool).toUpperCase();
  const acquiredVia = toText(source.acquiredVia);
  const eventRevisionId = toText(source.eventRevisionId || source.sourceRevisionId || source.poolRevisionId);

  return {
    playerId,
    recordId,
    name,
    ovr,
    position,
    alternatePosition,
    isUntradable,
    isTradable: !isUntradable,
    club,
    league,
    nation,
    eventName,
    sourceLabel,
    pool,
    acquiredVia,
    eventRevisionId,
    baseOddsPpm,
    effectiveOddsPpm,
    snapshot: {
      playerId,
      recordId,
      name,
      ovr,
      position,
      alternatePosition,
      eventName,
      nation,
      club,
      league,
      cardBackground,
      playerImage,
      nationFlag,
      clubFlag,
      leagueImage,
      colorRating,
      colorPosition,
      colorName,
      isUntradable
    }
  };
}

function getWatchlistUniqueId(normalized) {
  if (!normalized?.playerId) return '';
  return `${normalized.playerId}_0_${normalized.isUntradable ? 1 : 0}`;
}

function readJsonArray(key) {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function getStoredUniqueId(entry) {
  if (!entry || typeof entry !== 'object') return '';
  const explicit = toText(entry.unique_id || entry.uniqueId);
  if (explicit) return explicit;
  const pid = toText(entry.player_id || entry.playerid || entry.id);
  const rank = toPositiveInt(entry.rank);
  const untrad = entry.is_untradable === true || entry.is_untradable === 1 || String(entry.isuntradable) === '1';
  return pid ? `${pid}_${rank}_${untrad ? 1 : 0}` : '';
}

function buildWatchlistRecord(normalized, uniqueId) {
  const s = normalized.snapshot;
  return {
    unique_id: uniqueId,
    player_id: normalized.playerId,
    record_id: normalized.recordId,
    playerid: normalized.playerId,
    ...(normalized.recordId ? { id: normalized.recordId } : {}),
    name: normalized.name,
    position: normalized.position,
    team: normalized.club,
    club: normalized.club,
    league: normalized.league,
    nation: normalized.nation,
    nation_region: normalized.nation,
    event: normalized.eventName || normalized.sourceLabel,
    ovr: normalized.ovr,
    overallrating: normalized.ovr,
    rating: normalized.ovr,
    rank: 0,
    is_untradable: normalized.isUntradable,
    isuntradable: normalized.isUntradable ? 1 : 0,
    skillmoves: 0,
    skill_moves: 0,
    pace: 0,
    shooting: 0,
    passing: 0,
    dribbling: 0,
    defending: 0,
    physical: 0,
    price: 0,
    card_background: s.cardBackground,
    cardbackground: s.cardBackground,
    player_image: s.playerImage,
    playerimage: s.playerImage,
    nation_flag: s.nationFlag,
    nationflag: s.nationFlag,
    club_flag: s.clubFlag,
    clubflag: s.clubFlag,
    league_image: s.leagueImage,
    color_name: s.colorName,
    colorname: s.colorName,
    color_rating: s.colorRating,
    colorrating: s.colorRating,
    color_position: s.colorPosition,
    colorposition: s.colorPosition,
    alternate_position: s.alternatePosition,
    alternateposition: s.alternatePosition
  };
}

export default function CardActionLinks({
  card,
  onShare = null,
  onMenuClick = null,
  compact = false
}) {
  const router = useRouter();
  const normalized = normalizeCardData(card);
  const { playerId, recordId, name, ovr, position } = normalized;
  const uniqueId = getWatchlistUniqueId(normalized);
  const profileHref = playerId ? buildPlayerPath({ playerId, recordId, name, ovr }) : '/players';

  const [inWatchlist, setInWatchlist] = useState(false);

  const syncWatchlistState = useCallback(() => {
    if (!uniqueId || typeof window === 'undefined') {
      setInWatchlist(false);
      return;
    }
    const ids = readJsonArray(WATCHLIST_IDS_KEY).map((entry) => toText(entry));
    setInWatchlist(ids.includes(uniqueId));
  }, [uniqueId]);

  useEffect(() => {
    syncWatchlistState();
    const handleStorage = (event) => {
      if (!event.key || event.key === WATCHLIST_IDS_KEY || event.key === WATCHLIST_PLAYERS_KEY) {
        syncWatchlistState();
      }
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener(WATCHLIST_UPDATED_EVENT, syncWatchlistState);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(WATCHLIST_UPDATED_EVENT, syncWatchlistState);
    };
  }, [syncWatchlistState]);

  const handleToggleWatchlist = (event) => {
    event.stopPropagation();
    if (!playerId || !uniqueId) return;
    if (typeof onMenuClick === 'function') onMenuClick();

    try {
      const currentIds = readJsonArray(WATCHLIST_IDS_KEY).map((entry) => toText(entry)).filter(Boolean);
      const currentPlayers = readJsonArray(WATCHLIST_PLAYERS_KEY);
      const exists = currentIds.includes(uniqueId);

      let nextIds;
      let nextPlayers;
      if (exists) {
        nextIds = currentIds.filter((entry) => entry !== uniqueId);
        nextPlayers = currentPlayers.filter((entry) => getStoredUniqueId(entry) !== uniqueId);
      } else {
        nextIds = [...new Set([...currentIds, uniqueId])];
        const snapshot = buildWatchlistRecord(normalized, uniqueId);
        const existingIdx = currentPlayers.findIndex((entry) => getStoredUniqueId(entry) === uniqueId);
        if (existingIdx === -1) {
          nextPlayers = [...currentPlayers, snapshot];
        } else {
          nextPlayers = currentPlayers.map((entry, idx) => (idx === existingIdx ? { ...entry, ...snapshot } : entry));
        }
      }

      window.localStorage.setItem(WATCHLIST_IDS_KEY, JSON.stringify(nextIds));
      window.localStorage.setItem(WATCHLIST_PLAYERS_KEY, JSON.stringify(nextPlayers));
      window.dispatchEvent(new Event(WATCHLIST_UPDATED_EVENT));
      setInWatchlist(!exists);
    } catch {
      // Storage unavailable (private browsing quota).
    }
  };

  const handleCompare = (event) => {
    event.stopPropagation();
    if (!playerId) return;
    if (typeof onMenuClick === 'function') onMenuClick();
    try {
      window.sessionStorage.setItem(COMPARE_PENDING_ADD_KEY, playerId);
    } catch {
      // Navigate even if sessionStorage is restricted.
    }
    router.push('/tools/player-compare');
  };

  const handleSquadBuilder = (event) => {
    event.stopPropagation();
    if (!playerId) return;
    if (typeof onMenuClick === 'function') onMenuClick();
    try {
      // Matches ToolsInteractions.client.js SQUAD_BUILDER_PENDING_PICK_KEY contract exactly.
      window.sessionStorage.setItem(
        SQUAD_BUILDER_PENDING_PICK_KEY,
        JSON.stringify({
          playerId,
          position,
          player: {
            ...normalized.snapshot,
            playerId,
            rank: 0,
            isUntradable: normalized.isUntradable
          }
        })
      );
    } catch {
      // Navigate even if sessionStorage is restricted.
    }
    router.push('/tools/squad-builder');
  };

  const handleShare = (event) => {
    event.stopPropagation();
    if (!playerId || typeof onShare !== 'function') return;
    if (typeof onMenuClick === 'function') onMenuClick();
    onShare(card);
  };

  if (!playerId) return null;

  return (
    <div
      className={`${styles.cardActionLinks} ${compact ? styles.cardActionLinksCompact : ''}`}
      role="group"
      aria-label={`Actions for ${name}`}
    >
      <Link
        href={profileHref}
        className={styles.cardActionBtn}
        aria-label={`View ${name} profile`}
        onClick={(e) => {
          e.stopPropagation();
          if (typeof onMenuClick === 'function') onMenuClick();
        }}
      >
        {compact ? 'Profile' : 'View Profile'}
      </Link>

      <button
        type="button"
        className={styles.cardActionBtn}
        aria-label={`Compare ${name}`}
        onClick={handleCompare}
      >
        Compare
      </button>

      <button
        type="button"
        className={`${styles.cardActionBtn} ${inWatchlist ? styles.cardActionBtnActive : ''}`}
        aria-pressed={inWatchlist}
        aria-label={inWatchlist ? `Remove ${name} from Watchlist` : `Add ${name} to Watchlist`}
        onClick={handleToggleWatchlist}
      >
        {inWatchlist
          ? (compact ? 'Saved ✓' : 'In Watchlist ✓')
          : (compact ? 'Watchlist' : 'Add to Watchlist')}
      </button>

      <button
        type="button"
        className={styles.cardActionBtn}
        aria-label={`Test ${name} in Squad Builder`}
        onClick={handleSquadBuilder}
      >
        {compact ? 'Squad' : 'Squad Builder'}
      </button>

      {typeof onShare === 'function' ? (
        <button
          type="button"
          className={`${styles.cardActionBtn} ${styles.cardActionBtnShare}`}
          aria-label={`Share ${name} pull card`}
          onClick={handleShare}
        >
          Share
        </button>
      ) : null}
    </div>
  );
}
