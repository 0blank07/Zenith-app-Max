'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  PPM_SCALE,
  DEFAULT_PROBS_PPM,
  DEFAULT_GUARANTEE_A,
  DEFAULT_GUARANTEE_B,
  getSourceBadgeMeta,
  parseSourceEventNames,
  formatSourceEventNames
} from '../../../../src/lib/pack-opener/constants.mjs';
import {
  computeOvrWeightsPpm,
  normalizeRelativeWeightsToPpm,
  computePoolOddsBreakdown
} from '../../../../src/lib/pack-opener/odds.mjs';
import { normalizeSearchText } from '../../search-normalization';
import styles from './PackOpenerAdmin.module.css';

const POOLS = Object.freeze(['A', 'B', 'C']);
const DRAFT_OPTIONS = Object.freeze([
  { value: 'A', label: 'Draft A' },
  { value: 'B', label: 'Draft B' },
  { value: 'C', label: 'Draft C' },
  { value: 'D', label: 'Draft D' },
  { value: 'SPECIAL', label: 'Special' }
]);
const SOURCE_OPTIONS = Object.freeze([
  { value: 'fc_mobile_event', label: 'FC Mobile Event' },
  { value: 'community', label: 'Community Draft' },
  { value: 'zenith_sim', label: 'ZenithFCM Simulation' }
]);
const STATUS_OPTIONS = Object.freeze([
  { value: 'active', label: 'Active' },
  { value: 'upcoming', label: 'Upcoming' },
  { value: 'draft', label: 'Draft' }
]);
const PITY_POLICIES = Object.freeze([
  {
    value: 'preserve_clamped',
    label: 'preserve_clamped — Preserve player pity counters, clamped to new guarantees (default)'
  },
  {
    value: 'reset_to_new_guarantee',
    label: 'reset_to_new_guarantee — Reset player pity counters to the new guarantees'
  }
]);
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const POSITIVE_INT_RE = /^\d+$/;
const MAX_GUARANTEE = 500;
const MARKOV_DEBOUNCE_THRESHOLD = 5000;

function compareAscii(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

// Client-safe mirror of detectCmsDuplicateCards from src/lib/pack-opener/engine.mjs
// (engine.mjs imports node:crypto so it cannot be bundled into a client component).
function detectDuplicateCards({ poolAssignments = {}, earlierSeriesPlayerIds = [] } = {}) {
  const earlierSet = new Set();
  for (const raw of earlierSeriesPlayerIds || []) {
    const id = String(raw && typeof raw === 'object' ? raw.playerId : raw ?? '').trim();
    if (id) earlierSet.add(id);
  }

  const inPoolDuplicates = [];
  const poolsByPlayerId = new Map();

  for (const pool of POOLS) {
    const entries = Array.isArray(poolAssignments[pool]) ? poolAssignments[pool] : [];
    const counts = new Map();

    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      const playerId = String(entry && typeof entry === 'object' ? entry.playerId : entry ?? '').trim();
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
    return poolCmp !== 0 ? poolCmp : compareAscii(left.playerId, right.playerId);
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

function slugifyName(name) {
  return String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function ppmToPctString(ppm) {
  const num = Number(ppm);
  if (!Number.isFinite(num)) return '';
  const pct = num / 10_000;
  return String(Number(pct.toFixed(4)));
}

function parsePctToPpm(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { valid: false, ppm: NaN, reason: 'Required' };
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    return { valid: false, ppm: NaN, reason: 'Must be between 0 and 100' };
  }
  const scaled = num * 10_000;
  const ppm = Math.round(scaled);
  if (Math.abs(scaled - ppm) > 1e-5) {
    return { valid: false, ppm: NaN, reason: 'Max 4 decimal places' };
  }
  return { valid: true, ppm };
}

function parseStrictIntInRange(raw, min, max) {
  const trimmed = String(raw ?? '').trim();
  if (!POSITIVE_INT_RE.test(trimmed)) return { valid: false, value: NaN };
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return { valid: false, value: NaN };
  }
  return { valid: true, value };
}

function formatPct(value, digits = 3) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  if (num > 0 && num < 0.001) return `${num.toFixed(5)}%`;
  return `${num.toFixed(digits)}%`;
}

function formatOneIn(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return '—';
  return `1 in ${Math.round(num).toLocaleString()}`;
}

function formatUtcDisplay(value) {
  if (!value) return 'Not set';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Invalid date';
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

function isoToLocalInput(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function localInputToIso(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return null;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return 'INVALID';
  return date.toISOString();
}

function suggestCutoffs(players) {
  const ovrs = Array.from(
    new Set(players.map((p) => Number(p.ovr)).filter((v) => Number.isFinite(v) && v > 0))
  ).sort((a, b) => b - a);
  if (ovrs.length === 0) return { poolA: 109, poolB: 105 };
  if (ovrs.length === 1) return { poolA: ovrs[0], poolB: ovrs[0] };
  if (ovrs.length === 2) return { poolA: ovrs[0], poolB: ovrs[1] };
  return {
    poolA: ovrs[0],
    poolB: ovrs[Math.min(ovrs.length - 2, Math.max(1, Math.floor(ovrs.length / 2)))]
  };
}

function applyAutoBucket(rows, poolAMinOvr, poolBMinOvr) {
  const bucketed = rows.map((row) => {
    const ovr = Number(row.ovr);
    let pool = 'C';
    if (ovr >= poolAMinOvr) pool = 'A';
    else if (ovr >= poolBMinOvr) pool = 'B';
    return { ...row, pool };
  });

  const maxPoolAOvr = bucketed
    .filter((row) => row.pool === 'A')
    .reduce((max, row) => Math.max(max, Number(row.ovr) || 0), -Infinity);

  return bucketed.map((row) => ({
    ...row,
    isMaxOvr: row.pool === 'A' && maxPoolAOvr > 0 && Number(row.ovr) === maxPoolAOvr
  }));
}

function buildRowFromPlayer(player, {
  rowId,
  pool = 'C',
  isMaxOvr = false,
  manualWeight = '',
  earlierDrafts = []
} = {}) {
  const snapshot = player?.cardSnapshot && typeof player.cardSnapshot === 'object'
    ? player.cardSnapshot
    : player;
  const ovr = Number(snapshot?.ovr ?? player?.ovr ?? 0);
  const cardBackground = String(snapshot?.cardBackground || '');
  const playerImage = String(snapshot?.playerImage || '');
  const missingArtwork = player?.missingArtwork !== undefined
    ? Boolean(player.missingArtwork)
    : !(cardBackground && playerImage && ovr > 0);

  return {
    rowId: rowId || `${String(snapshot?.playerId || player?.playerId || '')}-${Math.random().toString(36).slice(2, 8)}`,
    playerId: String(snapshot?.playerId ?? player?.playerId ?? '').trim(),
    name: String(snapshot?.name || 'Unknown Player'),
    ovr,
    position: String(snapshot?.position ?? player?.position ?? ''),
    alternatePosition: String(snapshot?.alternatePosition || ''),
    eventName: String(snapshot?.eventName || ''),
    nation: String(snapshot?.nation || ''),
    club: String(snapshot?.club || ''),
    league: String(snapshot?.league || ''),
    cardBackground,
    playerImage,
    nationFlag: String(snapshot?.nationFlag || ''),
    clubFlag: String(snapshot?.clubFlag || ''),
    leagueImage: String(snapshot?.leagueImage || ''),
    colorRating: String(snapshot?.colorRating || ''),
    colorPosition: String(snapshot?.colorPosition || ''),
    colorName: String(snapshot?.colorName || ''),
    isUntradable: Boolean(snapshot?.isUntradable),
    missingArtwork,
    pool,
    isMaxOvr: Boolean(isMaxOvr),
    manualWeight: String(manualWeight ?? ''),
    earlierDrafts: Array.isArray(earlierDrafts) ? earlierDrafts : (Array.isArray(player?.earlierDrafts) ? player.earlierDrafts : [])
  };
}

function formatDraftLabel(letter) {
  const upper = String(letter || '').trim().toUpperCase();
  return upper === 'SPECIAL' ? 'Special' : `Draft ${upper || 'SPECIAL'}`;
}

export default function CreateEventWizard({
  mode = 'create',
  initialData = null,
  nextRevisionNumber = 1,
  isAdmin = false
}) {
  const router = useRouter();
  const isEdit = mode === 'edit' && Boolean(initialData?.event);
  const initialEvent = initialData?.event || null;
  const initialRev = initialData?.activeRevision || null;

  const initialRows = useMemo(() => {
    if (!isEdit || !Array.isArray(initialData?.players)) return [];
    const items = initialData.players.map((p, idx) => ({
      row: buildRowFromPlayer(p, {
        rowId: p.id || `init-${p.playerId}-${idx}`,
        pool: POOLS.includes(p.pool) ? p.pool : 'C',
        isMaxOvr: Boolean(p.isMaxOvr)
      }),
      savedWeightPpm: Number(p.weightPpm)
    }));

    const decayByPool = {
      A: Number(initialRev?.ovrDecayA ?? 0.5),
      B: Number(initialRev?.ovrDecayB ?? 0.5),
      C: Number(initialRev?.ovrDecayC ?? 0.5)
    };

    for (const pool of POOLS) {
      const decay = decayByPool[pool];
      if (!Number.isFinite(decay) || decay <= 0 || decay > 1) continue;
      const poolItems = items.filter((item) => item.row.pool === pool);
      if (poolItems.length === 0) continue;

      const baseline = computeOvrWeightsPpm(
        poolItems.map((item) => ({ playerId: item.row.playerId, ovr: Number(item.row.ovr) || 1 })),
        decay
      );
      const differsFromBaseline = poolItems.some((item, idx) => (
        Number.isSafeInteger(item.savedWeightPpm)
        && item.savedWeightPpm >= 1
        && item.savedWeightPpm !== baseline[idx].weightPpm
      ));
      if (!differsFromBaseline) continue;

      for (const item of poolItems) {
        if (Number.isSafeInteger(item.savedWeightPpm) && item.savedWeightPpm >= 1) {
          item.row.manualWeight = String(item.savedWeightPpm);
        }
      }
    }

    return items.map((item) => item.row);
  }, [isEdit, initialData, initialRev]);

  const initialCutoffs = useMemo(() => suggestCutoffs(initialRows), [initialRows]);

  const [name, setName] = useState(initialEvent?.name || '');
  const [slug, setSlug] = useState(initialEvent?.slug || '');
  const [slugTouched, setSlugTouched] = useState(isEdit);
  const [eventSeriesKey, setEventSeriesKey] = useState(initialEvent?.eventSeriesKey || '');
  const [seriesKeyTouched, setSeriesKeyTouched] = useState(isEdit);
  const [draftLetter, setDraftLetter] = useState(initialEvent?.draftLetter || 'A');
  const [pityGroupId, setPityGroupId] = useState(initialEvent?.pityGroupId || '');
  const [source, setSource] = useState(initialEvent?.source || 'fc_mobile_event');
  const [status, setStatus] = useState(() => {
    if (!isEdit) return 'active';
    const current = String(initialEvent?.status || '').toLowerCase();
    return ['draft', 'upcoming', 'active'].includes(current) ? current : '';
  });
  const [startAtLocal, setStartAtLocal] = useState(isoToLocalInput(initialEvent?.startAt));
  const [expiresAtLocal, setExpiresAtLocal] = useState(isoToLocalInput(initialEvent?.expiresAt));
  const [sortPriority, setSortPriority] = useState(String(initialEvent?.sortPriority ?? 0));
  const [themeGradient, setThemeGradient] = useState(initialEvent?.themeGradient || '');
  const [packImageUrl, setPackImageUrl] = useState(initialEvent?.packImageUrl || '');
  const [pityMigrationPolicy, setPityMigrationPolicy] = useState('preserve_clamped');

  const initialSourceEvents = useMemo(
    () => parseSourceEventNames(initialEvent?.sourcePlayerEvent),
    [initialEvent?.sourcePlayerEvent]
  );

  const [sourceEventQuery, setSourceEventQuery] = useState('');
  const [selectedSourceEvents, setSelectedSourceEvents] = useState(initialSourceEvents);
  const [sourceEventOptions, setSourceEventOptions] = useState([]);
  const [sourceDropdownOpen, setSourceDropdownOpen] = useState(false);
  const [sourceHighlightIdx, setSourceHighlightIdx] = useState(0);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [playersLoading, setPlayersLoading] = useState(false);
  const [sourceError, setSourceError] = useState('');

  const [rows, setRows] = useState(initialRows);
  const [excludedEarlierCards, setExcludedEarlierCards] = useState([]);
  const [manuallyExcludedRows, setManuallyExcludedRows] = useState([]);
  const [earlierDraftMap, setEarlierDraftMap] = useState({});
  const [showExcluded, setShowExcluded] = useState(false);
  const [showManuallyExcluded, setShowManuallyExcluded] = useState(false);

  const [poolAMinOvr, setPoolAMinOvr] = useState(String(initialCutoffs.poolA));
  const [poolBMinOvr, setPoolBMinOvr] = useState(String(initialCutoffs.poolB));
  const [poolFilter, setPoolFilter] = useState('ALL');
  const [playerSearchQuery, setPlayerSearchQuery] = useState('');

  const [probAPct, setProbAPct] = useState(ppmToPctString(initialRev?.probAPpm ?? DEFAULT_PROBS_PPM.A));
  const [probBPct, setProbBPct] = useState(ppmToPctString(initialRev?.probBPpm ?? DEFAULT_PROBS_PPM.B));
  const [probCPct, setProbCPct] = useState(ppmToPctString(initialRev?.probCPpm ?? DEFAULT_PROBS_PPM.C));
  const [guaranteeAInput, setGuaranteeAInput] = useState(String(initialRev?.guaranteeA ?? DEFAULT_GUARANTEE_A));
  const [guaranteeBInput, setGuaranteeBInput] = useState(String(initialRev?.guaranteeB ?? DEFAULT_GUARANTEE_B));
  const [ovrDecayA, setOvrDecayA] = useState(Number(initialRev?.ovrDecayA ?? 0.5));
  const [ovrDecayB, setOvrDecayB] = useState(Number(initialRev?.ovrDecayB ?? 0.5));
  const [ovrDecayC, setOvrDecayC] = useState(Number(initialRev?.ovrDecayC ?? 0.5));
  const [tradableChancePct, setTradableChancePct] = useState(ppmToPctString(initialRev?.tradableChancePpm ?? 0));
  const [bonusCoinsInput, setBonusCoinsInput] = useState(String(initialRev?.bonusCoins ?? 0));

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submitSuccess, setSubmitSuccess] = useState('');
  const [targetRevisionNumber, setTargetRevisionNumber] = useState(isEdit ? nextRevisionNumber : 1);

  const comboboxRef = useRef(null);
  const sourceAbortRef = useRef(null);
  const playersAbortRef = useRef(null);
  const rowSeqRef = useRef(0);
  const rowsRef = useRef(rows);
  const lastCheckedRef = useRef({
    eventKey: formatSourceEventNames(initialSourceEvents) || '',
    seriesKey: initialEvent?.eventSeriesKey || '',
    draftLetter: initialEvent?.draftLetter || 'A'
  });

  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);

  const nextRowId = useCallback((playerId) => {
    rowSeqRef.current += 1;
    return `row-${playerId}-${rowSeqRef.current}`;
  }, []);

  useEffect(() => {
    if (isEdit) return;
    const derivedSlug = slugifyName(name);
    if (!slugTouched) {
      setSlug(derivedSlug);
    }
    if (!seriesKeyTouched) {
      setEventSeriesKey(derivedSlug);
    }
  }, [name, isEdit, slugTouched, seriesKeyTouched]);

  useEffect(() => {
    const handleOutside = (event) => {
      if (comboboxRef.current && !comboboxRef.current.contains(event.target)) {
        setSourceDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const fetchSourceEvents = useCallback(async (query) => {
    if (sourceAbortRef.current) sourceAbortRef.current.abort();
    const controller = new AbortController();
    sourceAbortRef.current = controller;
    setSourceLoading(true);
    setSourceError('');

    try {
      const params = new URLSearchParams({ q: query || '', limit: '30' });
      const res = await fetch(`/api/admin/pack-opener/source-events?${params.toString()}`, {
        cache: 'no-store',
        signal: controller.signal
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSourceError(data?.error || 'Unable to load source events.');
        return;
      }
      const list = Array.isArray(data?.events) ? data.events : [];
      setSourceEventOptions(list);
      setSourceHighlightIdx(0);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setSourceError('Network error while searching player_stats events.');
      }
    } finally {
      if (sourceAbortRef.current === controller) {
        setSourceLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!sourceDropdownOpen) return undefined;
    const timer = setTimeout(() => {
      fetchSourceEvents(sourceEventQuery);
    }, 220);
    return () => clearTimeout(timer);
  }, [sourceDropdownOpen, sourceEventQuery, fetchSourceEvents]);

  useEffect(() => () => {
    if (sourceAbortRef.current) sourceAbortRef.current.abort();
    if (playersAbortRef.current) playersAbortRef.current.abort();
  }, []);

  const selectedSourceEventSet = useMemo(
    () => new Set(selectedSourceEvents),
    [selectedSourceEvents]
  );

  const loadPlayersForEvents = useCallback(async ({
    eventNames,
    seriesKeyValue,
    draftLetterValue,
    replaceRows = true
  }) => {
    const normalizedEvents = parseSourceEventNames(eventNames);
    const eventKey = formatSourceEventNames(normalizedEvents) || '';
    const trimmedSeries = String(seriesKeyValue || '').trim();
    const trimmedDraft = String(draftLetterValue || '').trim();

    if (normalizedEvents.length === 0) {
      if (playersAbortRef.current) {
        playersAbortRef.current.abort();
        playersAbortRef.current = null;
      }
      lastCheckedRef.current = {
        eventKey: '',
        seriesKey: trimmedSeries,
        draftLetter: trimmedDraft
      };
      setPlayersLoading(false);
      setSourceError('');
      setEarlierDraftMap({});
      if (replaceRows) {
        setExcludedEarlierCards([]);
        setRows([]);
        setManuallyExcludedRows([]);
      }
      return;
    }

    const previousChecked = lastCheckedRef.current;

    if (playersAbortRef.current) playersAbortRef.current.abort();
    const controller = new AbortController();
    playersAbortRef.current = controller;
    // Record the active request key before awaiting so the auto-recheck effect never aborts an in-flight load.
    lastCheckedRef.current = {
      eventKey,
      seriesKey: trimmedSeries,
      draftLetter: trimmedDraft
    };
    setPlayersLoading(true);
    setSourceError('');

    try {
      const params = new URLSearchParams();
      for (const evName of normalizedEvents) {
        params.append('event', evName);
      }
      if (trimmedSeries) {
        params.set('eventSeriesKey', trimmedSeries);
      }
      if (trimmedDraft) {
        params.set('draftLetter', trimmedDraft);
      }

      const res = await fetch(`/api/admin/pack-opener/source-events/players?${params.toString()}`, {
        cache: 'no-store',
        signal: controller.signal
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (playersAbortRef.current === controller) {
          lastCheckedRef.current = previousChecked;
          setSourceError(data?.error || 'Failed to load players for selected event(s).');
        }
        return;
      }

      if (playersAbortRef.current !== controller) return;

      const loadedPlayers = Array.isArray(data?.players) ? data.players : [];
      const excluded = Array.isArray(data?.excludedEarlierCards) ? data.excludedEarlierCards : [];
      const map = data?.earlierDraftMap && typeof data.earlierDraftMap === 'object' ? data.earlierDraftMap : {};

      setEarlierDraftMap(map);

      if (replaceRows) {
        setExcludedEarlierCards(excluded.map((p) => buildRowFromPlayer(p, {
          rowId: nextRowId(p.playerId),
          pool: 'C',
          earlierDrafts: p.earlierDrafts
        })));
        const cutoffs = suggestCutoffs(loadedPlayers);
        setPoolAMinOvr(String(cutoffs.poolA));
        setPoolBMinOvr(String(cutoffs.poolB));
        const normalizedRows = loadedPlayers.map((p) => buildRowFromPlayer(p, {
          rowId: nextRowId(p.playerId),
          pool: 'C',
          earlierDrafts: p.earlierDrafts
        }));
        setRows(applyAutoBucket(normalizedRows, cutoffs.poolA, cutoffs.poolB));
        setManuallyExcludedRows([]);
      } else {
        const includedIds = new Set(rowsRef.current.map((r) => r.playerId));
        setExcludedEarlierCards(
          excluded
            .filter((p) => !includedIds.has(String(p.playerId || '').trim()))
            .map((p) => buildRowFromPlayer(p, {
              rowId: nextRowId(p.playerId),
              pool: 'C',
              earlierDrafts: p.earlierDrafts
            }))
        );
        setRows((prev) => prev.map((r) => ({
          ...r,
          earlierDrafts: Array.isArray(map[r.playerId]) ? map[r.playerId] : []
        })));
      }
    } catch (err) {
      if (err?.name !== 'AbortError' && playersAbortRef.current === controller) {
        lastCheckedRef.current = previousChecked;
        setSourceError('Network error while loading players.');
      }
    } finally {
      if (playersAbortRef.current === controller) {
        setPlayersLoading(false);
      }
    }
  }, [nextRowId]);

  useEffect(() => {
    if (isEdit || selectedSourceEvents.length === 0) return undefined;
    const eventKey = formatSourceEventNames(selectedSourceEvents) || '';
    const effectiveSeries = (eventSeriesKey || slug).trim();
    const trimmedDraft = String(draftLetter || '').trim();
    if (
      lastCheckedRef.current.eventKey === eventKey
      && lastCheckedRef.current.seriesKey === effectiveSeries
      && lastCheckedRef.current.draftLetter === trimmedDraft
    ) {
      return undefined;
    }
    const timer = setTimeout(() => {
      loadPlayersForEvents({
        eventNames: selectedSourceEvents,
        seriesKeyValue: effectiveSeries,
        draftLetterValue: trimmedDraft,
        replaceRows: false
      });
    }, 350);
    return () => clearTimeout(timer);
  }, [isEdit, selectedSourceEvents, eventSeriesKey, slug, draftLetter, loadPlayersForEvents]);

  const handleToggleSourceEvent = (eventItem) => {
    if (isEdit) return;
    const eventName = String(eventItem?.event || '').trim();
    if (!eventName) return;
    const nextEvents = selectedSourceEvents.includes(eventName)
      ? selectedSourceEvents.filter((item) => item !== eventName)
      : [...selectedSourceEvents, eventName];
    setSelectedSourceEvents(nextEvents);
    loadPlayersForEvents({
      eventNames: nextEvents,
      seriesKeyValue: eventSeriesKey || slug,
      draftLetterValue: draftLetter,
      replaceRows: true
    });
  };

  const handleSelectAllShownSourceEvents = () => {
    if (isEdit || sourceEventOptions.length === 0) return;
    const merged = parseSourceEventNames([
      ...selectedSourceEvents,
      ...sourceEventOptions.map((item) => item.event)
    ]);
    if (merged.length === selectedSourceEvents.length) return;
    setSelectedSourceEvents(merged);
    loadPlayersForEvents({
      eventNames: merged,
      seriesKeyValue: eventSeriesKey || slug,
      draftLetterValue: draftLetter,
      replaceRows: true
    });
  };

  const handleRemoveSourceEvent = (eventName) => {
    if (isEdit) return;
    const nextEvents = selectedSourceEvents.filter((item) => item !== eventName);
    setSelectedSourceEvents(nextEvents);
    loadPlayersForEvents({
      eventNames: nextEvents,
      seriesKeyValue: eventSeriesKey || slug,
      draftLetterValue: draftLetter,
      replaceRows: true
    });
  };

  const handleClearSourceEvents = () => {
    if (isEdit) return;
    setSelectedSourceEvents([]);
    loadPlayersForEvents({
      eventNames: [],
      seriesKeyValue: eventSeriesKey || slug,
      draftLetterValue: draftLetter,
      replaceRows: true
    });
  };

  const handleDraftChange = (nextDraft) => {
    setDraftLetter(nextDraft);
    if (!isEdit && selectedSourceEvents.length > 0) {
      loadPlayersForEvents({
        eventNames: selectedSourceEvents,
        seriesKeyValue: eventSeriesKey || slug,
        draftLetterValue: nextDraft,
        replaceRows: true
      });
    }
  };

  const handleRefreshEarlierDraftCheck = () => {
    if (selectedSourceEvents.length === 0) return;
    loadPlayersForEvents({
      eventNames: selectedSourceEvents,
      seriesKeyValue: eventSeriesKey || slug,
      draftLetterValue: draftLetter,
      replaceRows: false
    });
  };

  const handleReloadSourcePlayers = () => {
    if (selectedSourceEvents.length === 0) return;
    if (
      isEdit
      && rows.length > 0
      && typeof window !== 'undefined'
      && !window.confirm('Reloading cards from the source event(s) will replace your current Pool A/B/C assignments and manual weights. Continue?')
    ) {
      return;
    }
    loadPlayersForEvents({
      eventNames: selectedSourceEvents,
      seriesKeyValue: eventSeriesKey || slug,
      draftLetterValue: draftLetter,
      replaceRows: true
    });
  };

  const handleComboboxKeyDown = (event) => {
    if (!sourceDropdownOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      setSourceDropdownOpen(true);
      return;
    }
    if (!sourceDropdownOpen) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSourceHighlightIdx((idx) => Math.min(Math.max(0, sourceEventOptions.length - 1), idx + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSourceHighlightIdx((idx) => Math.max(0, idx - 1));
    } else if (event.key === 'Enter' && sourceEventOptions[sourceHighlightIdx]) {
      event.preventDefault();
      handleToggleSourceEvent(sourceEventOptions[sourceHighlightIdx]);
    } else if (event.key === 'Escape') {
      setSourceDropdownOpen(false);
    }
  };

  const handleApplyCutoffs = () => {
    const aNum = Number(poolAMinOvr);
    const bNum = Number(poolBMinOvr);
    if (!Number.isFinite(aNum) || !Number.isFinite(bNum)) return;
    setRows((prev) => applyAutoBucket(prev, aNum, bNum));
  };

  const handleRowPoolChange = (rowId, nextPool) => {
    if (nextPool === 'EXCLUDE') {
      const target = rows.find((r) => r.rowId === rowId);
      if (!target) return;
      setRows((prev) => prev.filter((r) => r.rowId !== rowId));
      setManuallyExcludedRows((prev) => [target, ...prev]);
      return;
    }
    setRows((prev) => prev.map((r) => (
      r.rowId === rowId
        ? { ...r, pool: nextPool, isMaxOvr: nextPool === 'A' ? r.isMaxOvr : false }
        : r
    )));
  };

  const handleRowMaxOvrToggle = (rowId, checked) => {
    setRows((prev) => prev.map((r) => (r.rowId === rowId ? { ...r, isMaxOvr: checked } : r)));
  };

  const handleRowManualWeightChange = (rowId, value) => {
    setRows((prev) => prev.map((r) => (r.rowId === rowId ? { ...r, manualWeight: value } : r)));
  };

  const handleClearPoolManualWeights = (targetPool) => {
    setRows((prev) => prev.map((r) => (
      r.pool === targetPool && String(r.manualWeight ?? '').trim() !== ''
        ? { ...r, manualWeight: '' }
        : r
    )));
  };

  const handleIncludeExcludedEarlier = (card) => {
    setExcludedEarlierCards((prev) => prev.filter((item) => item.rowId !== card.rowId));
    if (rowsRef.current.some((r) => r.playerId === card.playerId)) {
      return;
    }
    const cutA = Number(poolAMinOvr);
    const cutB = Number(poolBMinOvr);
    const targetPool = Number.isFinite(cutA) && card.ovr >= cutA
      ? 'A'
      : (Number.isFinite(cutB) && card.ovr >= cutB ? 'B' : 'C');
    setRows((prev) => (
      prev.some((r) => r.playerId === card.playerId)
        ? prev
        : [{ ...card, pool: targetPool, isMaxOvr: false }, ...prev]
    ));
  };

  const handleRestoreManuallyExcluded = (card) => {
    setManuallyExcludedRows((prev) => prev.filter((item) => item.rowId !== card.rowId));
    setRows((prev) => [card, ...prev]);
  };

  const handleRemoveMissingArtwork = () => {
    const missing = rows.filter((r) => r.missingArtwork);
    if (missing.length === 0) return;
    setRows((prev) => prev.filter((r) => !r.missingArtwork));
    setManuallyExcludedRows((prev) => [...missing, ...prev]);
  };

  const handleAutoFillPoolC = () => {
    const parsedA = parsePctToPpm(probAPct);
    const parsedB = parsePctToPpm(probBPct);
    if (!parsedA.valid || !parsedB.valid) return;
    const rem = PPM_SCALE - parsedA.ppm - parsedB.ppm;
    if (rem >= 0) {
      setProbCPct(ppmToPctString(rem));
    }
  };

  const poolAssignments = useMemo(() => {
    const grouped = { A: [], B: [], C: [] };
    for (const row of rows) {
      const target = POOLS.includes(row.pool) ? row.pool : 'C';
      grouped[target].push(row);
    }
    return grouped;
  }, [rows]);

  const rowNameByPlayerId = useMemo(() => {
    const map = new Map();
    for (const r of rows) {
      if (r.playerId && !map.has(r.playerId)) map.set(r.playerId, r.name);
    }
    for (const r of excludedEarlierCards) {
      if (r.playerId && !map.has(r.playerId)) map.set(r.playerId, r.name);
    }
    return map;
  }, [rows, excludedEarlierCards]);

  const duplicates = useMemo(() => detectDuplicateCards({
    poolAssignments,
    earlierSeriesPlayerIds: Object.keys(earlierDraftMap)
  }), [poolAssignments, earlierDraftMap]);

  const probA = useMemo(() => parsePctToPpm(probAPct), [probAPct]);
  const probB = useMemo(() => parsePctToPpm(probBPct), [probBPct]);
  const probC = useMemo(() => parsePctToPpm(probCPct), [probCPct]);
  const probSumPpm = (probA.valid && probB.valid && probC.valid)
    ? probA.ppm + probB.ppm + probC.ppm
    : NaN;
  const probsValid = Number.isInteger(probSumPpm) && probSumPpm === PPM_SCALE;

  const guaranteeA = useMemo(() => parseStrictIntInRange(guaranteeAInput, 1, MAX_GUARANTEE), [guaranteeAInput]);
  const guaranteeB = useMemo(() => parseStrictIntInRange(guaranteeBInput, 1, MAX_GUARANTEE), [guaranteeBInput]);
  const guaranteesValid = guaranteeA.valid && guaranteeB.valid && guaranteeB.value <= guaranteeA.value;

  const tradable = useMemo(() => parsePctToPpm(tradableChancePct), [tradableChancePct]);
  const bonusCoins = useMemo(() => parseStrictIntInRange(bonusCoinsInput, 0, Number.MAX_SAFE_INTEGER), [bonusCoinsInput]);
  const decaysValid = [ovrDecayA, ovrDecayB, ovrDecayC].every(
    (d) => Number.isFinite(d) && d > 0 && d < 1
  );

  const startIso = useMemo(() => localInputToIso(startAtLocal), [startAtLocal]);
  const expiresIso = useMemo(() => localInputToIso(expiresAtLocal), [expiresAtLocal]);
  const datesValid = useMemo(() => {
    if (startIso === 'INVALID' || expiresIso === 'INVALID') return false;
    if (startIso && expiresIso && Date.parse(expiresIso) <= Date.parse(startIso)) return false;
    return true;
  }, [startIso, expiresIso]);

  const emptyPools = useMemo(
    () => POOLS.filter((pool) => poolAssignments[pool].length === 0),
    [poolAssignments]
  );

  const missingArtworkRows = useMemo(
    () => rows.filter((row) => row.missingArtwork),
    [rows]
  );

  const invalidManualWeights = useMemo(() => (
    rows.filter((row) => {
      const trimmed = String(row.manualWeight ?? '').trim();
      if (!trimmed) return false;
      return !POSITIVE_INT_RE.test(trimmed) || Number(trimmed) < 1;
    })
  ), [rows]);

  const hasManualOverrides = useMemo(
    () => rows.some((row) => String(row.manualWeight ?? '').trim() !== ''),
    [rows]
  );

  const slugValid = SLUG_RE.test(slug.trim().toLowerCase());
  const effectivePityGroup = pityGroupId.trim() || `${(eventSeriesKey || slug).trim()}:${draftLetter}`;
  const sourceBadge = getSourceBadgeMeta(source);

  const blockingReasons = useMemo(() => {
    const reasons = [];
    if (!isEdit) {
      if (!name.trim()) reasons.push('Enter the event name.');
      if (!slugValid) reasons.push('Slug must be lowercase kebab-case (e.g. toty-draft-a).');
      if (!eventSeriesKey.trim()) reasons.push('Event series key is required.');
    }
    if (duplicates.hasBlockingError) {
      if (duplicates.inPoolDuplicates.length > 0) {
        reasons.push(`Resolve ${duplicates.inPoolDuplicates.length} in-pool duplicate player(s).`);
      }
      if (duplicates.crossPoolDuplicates.length > 0) {
        reasons.push(`Resolve ${duplicates.crossPoolDuplicates.length} cross-pool duplicate player(s).`);
      }
    }
    if (emptyPools.length > 0) {
      reasons.push(`Every pool must have at least 1 player (empty: ${emptyPools.join(', ')}).`);
    }
    if (!probsValid) {
      reasons.push(
        Number.isFinite(probSumPpm)
          ? `Pool probabilities must sum to 100% (currently ${(probSumPpm / 10_000).toFixed(4)}%).`
          : 'Enter valid pool probabilities (max 4 decimal places) summing to 100%.'
      );
    }
    if (!guaranteeA.valid) reasons.push(`Guarantee A must be an integer between 1 and ${MAX_GUARANTEE}.`);
    if (!guaranteeB.valid) reasons.push(`Guarantee B must be an integer between 1 and ${MAX_GUARANTEE}.`);
    if (guaranteeA.valid && guaranteeB.valid && guaranteeB.value > guaranteeA.value) {
      reasons.push('Guarantee B must be less than or equal to Guarantee A.');
    }
    if (!decaysValid) reasons.push('Pool decay values must be strictly between 0 and 1.');
    if (!tradable.valid) reasons.push('Tradable chance must be between 0% and 100%.');
    if (!bonusCoins.valid) reasons.push('Bonus coins must be a non-negative integer.');
    if (!datesValid) reasons.push('End date must be strictly after start date.');
    if (missingArtworkRows.length > 0) {
      reasons.push(`${missingArtworkRows.length} included card(s) are missing artwork or OVR and must be excluded.`);
    }
    if (invalidManualWeights.length > 0) {
      reasons.push('Manual weight overrides must be positive whole numbers (≥ 1).');
    }
    return reasons;
  }, [
    isEdit,
    name,
    slugValid,
    eventSeriesKey,
    duplicates,
    emptyPools,
    probsValid,
    probSumPpm,
    guaranteeA,
    guaranteeB,
    decaysValid,
    tradable,
    bonusCoins,
    datesValid,
    missingArtworkRows,
    invalidManualWeights
  ]);

  const canComputeWeights = emptyPools.length === 0 && decaysValid && !duplicates.hasBlockingError;

  // Debounce Markov preview only for very large guarantee products so typing stays snappy.
  const [debouncedOddsParams, setDebouncedOddsParams] = useState({
    probAPpm: DEFAULT_PROBS_PPM.A,
    probBPpm: DEFAULT_PROBS_PPM.B,
    probCPpm: DEFAULT_PROBS_PPM.C,
    guaranteeA: DEFAULT_GUARANTEE_A,
    guaranteeB: DEFAULT_GUARANTEE_B
  });

  useEffect(() => {
    if (!probsValid || !guaranteesValid) return undefined;
    const nextParams = {
      probAPpm: probA.ppm,
      probBPpm: probB.ppm,
      probCPpm: probC.ppm,
      guaranteeA: guaranteeA.value,
      guaranteeB: guaranteeB.value
    };
    const stateSpace = guaranteeA.value * guaranteeB.value;
    if (stateSpace <= MARKOV_DEBOUNCE_THRESHOLD) {
      setDebouncedOddsParams(nextParams);
      return undefined;
    }
    const timer = setTimeout(() => setDebouncedOddsParams(nextParams), 150);
    return () => clearTimeout(timer);
  }, [probsValid, guaranteesValid, probA.ppm, probB.ppm, probC.ppm, guaranteeA.value, guaranteeB.value]);

  const computedWeightsByRowId = useMemo(() => {
    const decayMap = { A: ovrDecayA, B: ovrDecayB, C: ovrDecayC };
    const map = new Map();

    for (const pool of POOLS) {
      const list = poolAssignments[pool];
      if (list.length === 0 || !Number.isFinite(decayMap[pool]) || decayMap[pool] <= 0 || decayMap[pool] >= 1) {
        continue;
      }
      const computed = computeOvrWeightsPpm(
        list.map((r) => ({ playerId: r.playerId, ovr: Number(r.ovr) || 1 })),
        decayMap[pool]
      );
      const parsedManual = list.map((r) => {
        const manualRaw = String(r.manualWeight ?? '').trim();
        if (!POSITIVE_INT_RE.test(manualRaw)) return null;
        const parsed = Number(manualRaw);
        return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
      });
      const poolHasManual = parsedManual.some((value) => value !== null);
      const resolvedWeights = poolHasManual
        ? normalizeRelativeWeightsToPpm(
            list.map((r, i) => ({
              playerId: r.playerId,
              ovr: Number(r.ovr) || 1,
              rawWeight: parsedManual[i] !== null ? parsedManual[i] : computed[i].weightPpm
            }))
          )
        : computed.map((item) => item.weightPpm);

      for (let i = 0; i < list.length; i += 1) {
        map.set(list[i].rowId, {
          autoWeightPpm: computed[i].weightPpm,
          previewWeightPpm: resolvedWeights[i],
          isManual: parsedManual[i] !== null
        });
      }
    }

    return map;
  }, [poolAssignments, ovrDecayA, ovrDecayB, ovrDecayC]);

  const previewBreakdown = useMemo(() => {
    if (!canComputeWeights || !probsValid || !guaranteesValid) return null;
    if (debouncedOddsParams.guaranteeB > debouncedOddsParams.guaranteeA) return null;

    const previewPlayers = rows.map((row) => {
      const weightInfo = computedWeightsByRowId.get(row.rowId);
      return {
        playerId: row.rowId,
        rawPlayerId: row.playerId,
        pool: POOLS.includes(row.pool) ? row.pool : 'C',
        ovr: Number(row.ovr) || 1,
        weightPpm: weightInfo ? weightInfo.previewWeightPpm : 1
      };
    });

    try {
      return computePoolOddsBreakdown({
        probAPpm: debouncedOddsParams.probAPpm,
        probBPpm: debouncedOddsParams.probBPpm,
        probCPpm: debouncedOddsParams.probCPpm,
        guaranteeA: debouncedOddsParams.guaranteeA,
        guaranteeB: debouncedOddsParams.guaranteeB,
        players: previewPlayers
      });
    } catch {
      return null;
    }
  }, [canComputeWeights, probsValid, guaranteesValid, debouncedOddsParams, rows, computedWeightsByRowId]);

  const previewPlayerOddsByRowId = useMemo(() => {
    const map = new Map();
    if (!previewBreakdown?.players) return map;
    for (const p of previewBreakdown.players) {
      map.set(p.playerId, p);
    }
    return map;
  }, [previewBreakdown]);

  const filteredTableRows = useMemo(() => {
    const query = normalizeSearchText(playerSearchQuery);
    const subset = rows.filter((r) => {
      if (poolFilter !== 'ALL' && r.pool !== poolFilter) return false;
      if (!query) return true;
      const haystack = normalizeSearchText(
        [r.name, r.playerId, r.position, r.alternatePosition, r.ovr, r.eventName]
          .filter(Boolean)
          .join(' ')
      );
      return haystack.includes(query);
    });
    return [...subset].sort((a, b) => {
      const poolOrder = { A: 0, B: 1, C: 2 };
      const diffPool = (poolOrder[a.pool] ?? 9) - (poolOrder[b.pool] ?? 9);
      if (diffPool !== 0) return diffPool;
      if (b.ovr !== a.ovr) return b.ovr - a.ovr;
      return compareAscii(a.name, b.name);
    });
  }, [rows, poolFilter, playerSearchQuery]);

  const maxOvrCount = useMemo(
    () => rows.filter((r) => r.isMaxOvr).length,
    [rows]
  );

  const canSubmit = !submitting && blockingReasons.length === 0;

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!canSubmit) return;

    setSubmitting(true);
    setSubmitError('');
    setSubmitSuccess('');

    const serializeCard = (row) => {
      const manualRaw = String(row.manualWeight ?? '').trim();
      const card = {
        playerId: row.playerId,
        name: row.name,
        ovr: Number(row.ovr),
        position: row.position,
        alternatePosition: row.alternatePosition,
        eventName: row.eventName,
        nation: row.nation,
        club: row.club,
        league: row.league,
        cardBackground: row.cardBackground,
        playerImage: row.playerImage,
        nationFlag: row.nationFlag,
        clubFlag: row.clubFlag,
        leagueImage: row.leagueImage,
        colorRating: row.colorRating,
        colorPosition: row.colorPosition,
        colorName: row.colorName,
        isUntradable: Boolean(row.isUntradable),
        isMaxOvr: Boolean(row.isMaxOvr)
      };
      if (POSITIVE_INT_RE.test(manualRaw) && Number(manualRaw) >= 1) {
        card.weightPpm = Number(manualRaw);
      }
      return card;
    };

    const revisionPayload = {
      probAPpm: probA.ppm,
      probBPpm: probB.ppm,
      probCPpm: probC.ppm,
      guaranteeA: guaranteeA.value,
      guaranteeB: guaranteeB.value,
      ovrDecayA,
      ovrDecayB,
      ovrDecayC,
      tradableChancePpm: tradable.ppm,
      bonusCoins: bonusCoins.value,
      pityMigrationPolicy,
      poolAssignments: {
        A: poolAssignments.A.map(serializeCard),
        B: poolAssignments.B.map(serializeCard),
        C: poolAssignments.C.map(serializeCard)
      }
    };

    try {
      if (isEdit) {
        const body = { ...revisionPayload };
        if (status) {
          body.status = status;
        }
        const res = await fetch(`/api/admin/pack-opener/events/${encodeURIComponent(initialEvent.id)}/publish`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setSubmitError(data?.error || 'Failed to publish revision.');
          return;
        }

        const publishedRev = data?.revision?.revision_number ?? targetRevisionNumber;
        setTargetRevisionNumber(Number(publishedRev) + 1);
        setSubmitSuccess(
          `Published Revision v${publishedRev} (${data?.playerCount ?? rows.length} players, policy: ${data?.pityMigrationPolicy || pityMigrationPolicy}, pity rows updated: ${data?.affectedPityRows ?? 0}).`
        );
        router.refresh();
      } else {
        const parsedSort = parseStrictIntInRange(sortPriority, 0, 1_000_000);
        const body = {
          slug: slug.trim().toLowerCase(),
          name: name.trim(),
          sourcePlayerEvent: formatSourceEventNames(selectedSourceEvents),
          eventSeriesKey: eventSeriesKey.trim(),
          draftLetter,
          draftType: 'standard',
          pityGroupId: effectivePityGroup,
          source,
          status: status || 'active',
          startAt: startIso,
          expiresAt: expiresIso,
          sortPriority: parsedSort.valid ? parsedSort.value : 0,
          themeGradient: themeGradient.trim() || null,
          packImageUrl: packImageUrl.trim() || null,
          ...revisionPayload
        };

        const res = await fetch('/api/admin/pack-opener/events', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setSubmitError(data?.error || 'Failed to create event and publish Revision v1.');
          return;
        }

        const createdId = data?.event?.id;
        if (createdId) {
          router.push(`/admin/pack-opener/${createdId}`);
          router.refresh();
        } else {
          setSubmitSuccess('Created event and published Revision v1.');
          router.push('/admin/pack-opener');
          router.refresh();
        }
      }
    } catch {
      setSubmitError('Network error while publishing event revision.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form className={styles.stack} onSubmit={handleSubmit} noValidate>
      <div className={styles.actionBar} style={{ justifyContent: 'space-between' }}>
        <Link href="/admin/pack-opener" className={styles.buttonLink}>
          ← Back to Pack Opener events
        </Link>
        <div className={styles.actionBar}>
          <span className={styles.sourceBadge}>{sourceBadge.label}</span>
          <span className={styles.draftBadge}>{formatDraftLabel(draftLetter)}</span>
          {isEdit ? (
            <span className={styles.badge}>
              Current: {initialEvent.status} · Rev v{initialRev?.revisionNumber ?? 0}
            </span>
          ) : null}
          <a href="#pre-publish-preview" className={styles.buttonLink}>
            Jump to Preview
          </a>
        </div>
      </div>

      {isEdit && initialEvent.status === 'paused' ? (
        <div className={styles.bannerError}>
          This draft is currently <strong>paused</strong>.
          {initialEvent.pauseReason ? ` Reason: ${initialEvent.pauseReason}.` : ''}
          {isAdmin
            ? ' Use the Pause / Resume modal on the event list to resume it.'
            : ' Only an admin can resume paused drafts.'}
        </div>
      ) : null}

      {isEdit ? (
        <div className={styles.bannerInfo}>
          Editing publishes a new immutable snapshot (<strong>Revision v{targetRevisionNumber}</strong>). Event identity metadata (name, slug, series key, draft letter, schedule dates, and source badge) stays fixed on revision updates; choose a pity migration policy below.
        </div>
      ) : null}

      {submitSuccess ? (
        <div className={styles.bannerSuccess} role="status">
          {submitSuccess}
        </div>
      ) : null}

      {submitError ? (
        <div className={styles.bannerError} role="alert">
          {submitError}
        </div>
      ) : null}

      {/* Section 1: Event Identity, Source Event & Draft */}
      <section className={styles.panel}>
        <div className={styles.panelHeader}>
          <div>
            <h2 className={styles.panelTitle}>1. Event Details & Source Cards</h2>
            <p className={styles.panelSubtitle}>
              Name the Pack Opener event, select one or more source events from <code>player_stats</code> (<code>rank = 0</code>), and pick its draft slot.
            </p>
          </div>
        </div>

        <div className={styles.formGrid}>
          <div className={`${styles.field} ${styles.fieldWide}`}>
            <label htmlFor="pack-event-name" className={styles.label}>
              Enter the name of New Event for Pack Opener
            </label>
            <input
              id="pack-event-name"
              type="text"
              value={name}
              disabled={isEdit}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. TOTY 26 Main Draft"
              className={styles.input}
            />
          </div>

          <div className={styles.field}>
            <label htmlFor="pack-event-slug" className={styles.label}>
              URL Slug (kebab-case)
            </label>
            <input
              id="pack-event-slug"
              type="text"
              value={slug}
              disabled={isEdit}
              onChange={(e) => {
                setSlugTouched(true);
                setSlug(e.target.value);
              }}
              placeholder="e.g. toty-26-draft-a"
              className={styles.input}
            />
            {!isEdit && slug && !slugValid ? (
              <span className={styles.hint} style={{ color: '#fecaca' }}>
                Use lowercase letters, numbers, and hyphens only.
              </span>
            ) : null}
          </div>

          <div className={styles.field}>
            <label htmlFor="pack-series-key" className={styles.label}>
              Event Series Key (shared across Draft A/B/C/D)
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                id="pack-series-key"
                type="text"
                value={eventSeriesKey}
                disabled={isEdit}
                onChange={(e) => {
                  setSeriesKeyTouched(true);
                  setEventSeriesKey(e.target.value);
                }}
                placeholder="e.g. toty-26"
                className={styles.input}
              />
              {!isEdit && selectedSourceEvents.length > 0 ? (
                <button
                  type="button"
                  className={styles.buttonSecondary}
                  onClick={handleRefreshEarlierDraftCheck}
                  disabled={playersLoading}
                >
                  Re-check
                </button>
              ) : null}
            </div>
            <span className={styles.hint}>
              Pity group: <code>{effectivePityGroup || '—'}</code>
            </span>
          </div>

          <div className={`${styles.field} ${styles.fieldWide}`} ref={comboboxRef}>
            <label htmlFor="source-event-combobox" className={styles.label}>
              Source Events (<code>player_stats.event</code> · select one or more · <code>rank = 0</code> counts)
            </label>
            <div className={styles.combobox}>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  id="source-event-combobox"
                  type="text"
                  role="combobox"
                  aria-expanded={isEdit ? false : sourceDropdownOpen}
                  aria-controls="source-event-listbox"
                  aria-autocomplete="list"
                  value={sourceEventQuery}
                  disabled={isEdit}
                  onFocus={() => {
                    if (!isEdit) setSourceDropdownOpen(true);
                  }}
                  onChange={(e) => {
                    if (isEdit) return;
                    setSourceEventQuery(e.target.value);
                    setSourceDropdownOpen(true);
                  }}
                  onKeyDown={handleComboboxKeyDown}
                  placeholder={isEdit ? 'Locked to source event(s) below' : 'Search player_stats events and check all sub-events to merge...'}
                  className={styles.input}
                />
                {selectedSourceEvents.length > 0 ? (
                  <button
                    type="button"
                    className={styles.buttonSecondary}
                    disabled={playersLoading}
                    onClick={handleReloadSourcePlayers}
                  >
                    {playersLoading ? 'Loading...' : 'Reload Cards'}
                  </button>
                ) : null}
              </div>

              {!isEdit && sourceDropdownOpen ? (
                <div
                  id="source-event-listbox"
                  role="listbox"
                  aria-multiselectable="true"
                  className={styles.comboboxDropdown}
                >
                  {sourceEventOptions.length > 0 || selectedSourceEvents.length > 0 ? (
                    <div className={styles.comboboxHeader}>
                      <span className={styles.hint}>
                        {selectedSourceEvents.length} selected
                      </span>
                      <div className={styles.comboboxActions}>
                        {sourceEventOptions.length > 0 ? (
                          <button
                            type="button"
                            className={`${styles.buttonSecondary} ${styles.buttonSmall}`}
                            disabled={sourceEventOptions.every((opt) => selectedSourceEventSet.has(opt.event))}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              handleSelectAllShownSourceEvents();
                            }}
                          >
                            Select all shown
                          </button>
                        ) : null}
                        {selectedSourceEvents.length > 0 ? (
                          <button
                            type="button"
                            className={`${styles.buttonSecondary} ${styles.buttonSmall}`}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              handleClearSourceEvents();
                            }}
                          >
                            Clear
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className={`${styles.buttonPrimary} ${styles.buttonSmall}`}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            setSourceDropdownOpen(false);
                          }}
                        >
                          Done
                        </button>
                      </div>
                    </div>
                  ) : null}
                  {sourceLoading ? (
                    <div className={styles.hint} style={{ padding: '10px 12px' }}>
                      Searching events...
                    </div>
                  ) : sourceEventOptions.length === 0 ? (
                    <div className={styles.hint} style={{ padding: '10px 12px' }}>
                      No matching rank=0 events found.
                    </div>
                  ) : (
                    sourceEventOptions.map((item, idx) => {
                      const isSelected = selectedSourceEventSet.has(item.event);
                      return (
                        <button
                          key={item.event}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          className={[
                            styles.comboboxOption,
                            idx === sourceHighlightIdx ? styles.comboboxOptionActive : '',
                            isSelected ? styles.comboboxOptionSelected : ''
                          ].filter(Boolean).join(' ')}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            handleToggleSourceEvent(item);
                          }}
                        >
                          <span className={styles.comboboxOptionLeft}>
                            <span
                              className={`${styles.comboboxCheckbox} ${isSelected ? styles.comboboxCheckboxChecked : ''}`.trim()}
                              aria-hidden="true"
                            >
                              {isSelected ? '✓' : ''}
                            </span>
                            <span>{item.event}</span>
                          </span>
                          <span className={styles.comboboxCount}>
                            {item.cardCount} cards (rank = 0)
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              ) : null}
            </div>
            {selectedSourceEvents.length > 0 ? (
              <div className={styles.sourceChipList} aria-label="Selected source events">
                {selectedSourceEvents.map((evName) => (
                  <span key={evName} className={styles.sourceChip}>
                    <span>{evName}</span>
                    {!isEdit ? (
                      <button
                        type="button"
                        className={styles.sourceChipRemove}
                        aria-label={`Remove ${evName}`}
                        onClick={() => handleRemoveSourceEvent(evName)}
                      >
                        ×
                      </button>
                    ) : null}
                  </span>
                ))}
              </div>
            ) : null}
            {sourceError ? (
              <span className={styles.hint} style={{ color: '#fecaca' }}>{sourceError}</span>
            ) : selectedSourceEvents.length > 0 ? (
              <span className={styles.hint}>
                Selected <strong>{selectedSourceEvents.length}</strong> source event{selectedSourceEvents.length === 1 ? '' : 's'}
                {isEdit ? ' (anchored to this series on revision updates; Reload Cards asks before replacing your pools)' : ''}
                {playersLoading ? ' · loading merged cards...' : ` · ${rows.length} included, ${excludedEarlierCards.length} excluded from earlier drafts`}
              </span>
            ) : (
              <span className={styles.hint}>
                Check one or more events to load and merge deduplicated <code>rank = 0</code> cards automatically.
              </span>
            )}
          </div>

          <div className={`${styles.field} ${styles.fieldWide}`}>
            <span className={styles.label}>Draft Selection</span>
            <div className={styles.draftSelector} role="group" aria-label="Draft selection">
              {DRAFT_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  disabled={isEdit}
                  className={`${styles.draftPill} ${draftLetter === opt.value ? styles.draftPillActive : ''}`.trim()}
                  onClick={() => handleDraftChange(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {excludedEarlierCards.length > 0 ? (
              <div style={{ marginTop: 8 }}>
                <div className={styles.bannerWarn} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <span>
                    <strong>{excludedEarlierCards.length}</strong> player(s) published in earlier drafts of series <code>{eventSeriesKey || slug}</code> were auto-excluded.
                  </span>
                  <button
                    type="button"
                    className={`${styles.buttonSecondary} ${styles.buttonSmall}`}
                    onClick={() => setShowExcluded((v) => !v)}
                  >
                    {showExcluded ? 'Hide excluded' : 'Show excluded'}
                  </button>
                </div>

                {showExcluded ? (
                  <div className={styles.excludedDrawer}>
                    <div className={styles.tableWrapper}>
                      <table className={styles.table}>
                        <thead>
                          <tr>
                            <th>Player</th>
                            <th>OVR</th>
                            <th>Pos</th>
                            <th>Published In</th>
                            <th>Action</th>
                          </tr>
                        </thead>
                        <tbody>
                          {excludedEarlierCards.map((card) => (
                            <tr key={card.rowId}>
                              <td>
                                <div className={styles.cellPrimary}>{card.name}</div>
                                <span className={styles.cellMeta}>ID: {card.playerId}</span>
                              </td>
                              <td className={styles.numCell}>{card.ovr}</td>
                              <td>{card.position || '—'}</td>
                              <td>
                                {card.earlierDrafts.map((d) => `Draft ${d}`).join(', ') || 'Earlier draft'}
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className={`${styles.buttonSecondary} ${styles.buttonSmall}`}
                                  onClick={() => handleIncludeExcludedEarlier(card)}
                                >
                                  Include anyway
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className={styles.field}>
            <label htmlFor="pack-source-badge" className={styles.label}>
              Source Badge (neutral labeling)
            </label>
            <select
              id="pack-source-badge"
              value={source}
              disabled={isEdit}
              onChange={(e) => setSource(e.target.value)}
              className={styles.select}
            >
              {SOURCE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className={styles.field}>
            <label htmlFor="pack-status-select" className={styles.label}>
              Event Status on Publish
            </label>
            <select
              id="pack-status-select"
              value={isEdit && initialEvent.status === 'paused' ? '' : status}
              disabled={isEdit && initialEvent.status === 'paused'}
              onChange={(e) => setStatus(e.target.value)}
              className={styles.select}
            >
              {isEdit && !['draft', 'upcoming', 'active'].includes(String(initialEvent.status || '').toLowerCase()) ? (
                <option value="">Keep current status ({initialEvent.status})</option>
              ) : null}
              {!(isEdit && initialEvent.status === 'paused') ? STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              )) : null}
            </select>
            {isEdit && initialEvent.status === 'paused' ? (
              <span className={styles.hint}>
                Paused drafts cannot be resumed via revision publish; use the admin-only Resume action on the event list.
              </span>
            ) : null}
          </div>

          <div className={styles.field}>
            <label htmlFor="pack-start-at" className={styles.label}>
              Start Date (optional)
            </label>
            <input
              id="pack-start-at"
              type="datetime-local"
              value={startAtLocal}
              disabled={isEdit}
              onChange={(e) => setStartAtLocal(e.target.value)}
              className={styles.input}
            />
          </div>

          <div className={styles.field}>
            <label htmlFor="pack-expires-at" className={styles.label}>
              End Date (optional)
            </label>
            <input
              id="pack-expires-at"
              type="datetime-local"
              value={expiresAtLocal}
              disabled={isEdit}
              onChange={(e) => setExpiresAtLocal(e.target.value)}
              className={styles.input}
            />
          </div>

          <div className={styles.field}>
            <label htmlFor="pack-pity-group" className={styles.label}>
              Pity Group ID (optional override)
            </label>
            <input
              id="pack-pity-group"
              type="text"
              value={pityGroupId}
              disabled={isEdit}
              onChange={(e) => setPityGroupId(e.target.value)}
              placeholder={`${eventSeriesKey || slug || 'series'}:${draftLetter}`}
              className={styles.input}
            />
          </div>

          <div className={styles.field}>
            <label htmlFor="pack-sort-priority" className={styles.label}>
              Sort Priority
            </label>
            <input
              id="pack-sort-priority"
              type="number"
              min="0"
              step="1"
              value={sortPriority}
              disabled={isEdit}
              onChange={(e) => setSortPriority(e.target.value)}
              className={styles.input}
            />
          </div>

          {!isEdit ? (
            <>
              <div className={styles.field}>
                <label htmlFor="pack-theme-gradient" className={styles.label}>
                  Theme Gradient (optional CSS value)
                </label>
                <input
                  id="pack-theme-gradient"
                  type="text"
                  value={themeGradient}
                  onChange={(e) => setThemeGradient(e.target.value)}
                  placeholder="linear-gradient(135deg, #0f172a, #1d4ed8)"
                  className={styles.input}
                />
              </div>
              <div className={styles.field}>
                <label htmlFor="pack-image-url" className={styles.label}>
                  Pack Artwork URL (optional)
                </label>
                <input
                  id="pack-image-url"
                  type="text"
                  value={packImageUrl}
                  onChange={(e) => setPackImageUrl(e.target.value)}
                  placeholder="https://..."
                  className={styles.input}
                />
              </div>
            </>
          ) : null}

          {isEdit ? (
            <div className={`${styles.field} ${styles.fieldWide}`}>
              <label htmlFor="pity-migration-policy" className={styles.label}>
                Pity Migration Policy (Revision v{targetRevisionNumber})
              </label>
              <select
                id="pity-migration-policy"
                value={pityMigrationPolicy}
                onChange={(e) => setPityMigrationPolicy(e.target.value)}
                className={styles.select}
              >
                {PITY_POLICIES.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </div>
      </section>

      {/* Section 2: Probabilities, Pity Guarantees & Decay */}
      <section className={styles.panel}>
        <div className={styles.panelHeader}>
          <div>
            <h2 className={styles.panelTitle}>2. Pool Probabilities, Guarantees & OVR Decay</h2>
            <p className={styles.panelSubtitle}>
              Base pool probabilities must sum to exactly 100.0000%. Guarantees must be whole numbers from 1 to {MAX_GUARANTEE} with Guarantee B ≤ Guarantee A.
            </p>
          </div>
          <button
            type="button"
            className={`${styles.buttonSecondary} ${styles.buttonSmall}`}
            onClick={handleAutoFillPoolC}
          >
            Auto-fill Pool C
          </button>
        </div>

        <div className={styles.formGridFour} style={{ marginBottom: 16 }}>
          <div className={styles.field}>
            <label htmlFor="prob-a-input" className={styles.label}>Pool A Base %</label>
            <input
              id="prob-a-input"
              type="text"
              inputMode="decimal"
              value={probAPct}
              onChange={(e) => setProbAPct(e.target.value)}
              className={styles.input}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="prob-b-input" className={styles.label}>Pool B Base %</label>
            <input
              id="prob-b-input"
              type="text"
              inputMode="decimal"
              value={probBPct}
              onChange={(e) => setProbBPct(e.target.value)}
              className={styles.input}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="prob-c-input" className={styles.label}>Pool C Base %</label>
            <input
              id="prob-c-input"
              type="text"
              inputMode="decimal"
              value={probCPct}
              onChange={(e) => setProbCPct(e.target.value)}
              className={styles.input}
            />
          </div>
          <div className={styles.field}>
            <span className={styles.label}>Total Base Probability</span>
            <div className={probsValid ? styles.bannerSuccess : styles.bannerError} style={{ padding: '10px 12px' }}>
              {Number.isFinite(probSumPpm) ? `${(probSumPpm / 10_000).toFixed(4)}%` : 'Invalid'}
            </div>
          </div>

          <div className={styles.field}>
            <label htmlFor="guarantee-a-input" className={styles.label}>Guarantee A (pulls)</label>
            <input
              id="guarantee-a-input"
              type="number"
              min="1"
              max={MAX_GUARANTEE}
              step="1"
              value={guaranteeAInput}
              onChange={(e) => setGuaranteeAInput(e.target.value)}
              className={styles.input}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="guarantee-b-input" className={styles.label}>Guarantee B (pulls)</label>
            <input
              id="guarantee-b-input"
              type="number"
              min="1"
              max={MAX_GUARANTEE}
              step="1"
              value={guaranteeBInput}
              onChange={(e) => setGuaranteeBInput(e.target.value)}
              className={styles.input}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="tradable-chance-input" className={styles.label}>Tradable Chance %</label>
            <input
              id="tradable-chance-input"
              type="text"
              inputMode="decimal"
              value={tradableChancePct}
              onChange={(e) => setTradableChancePct(e.target.value)}
              className={styles.input}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="bonus-coins-input" className={styles.label}>Bonus Coins / Pull</label>
            <input
              id="bonus-coins-input"
              type="number"
              min="0"
              step="1"
              value={bonusCoinsInput}
              onChange={(e) => setBonusCoinsInput(e.target.value)}
              className={styles.input}
            />
          </div>
        </div>

        <div className={styles.poolSummaryGrid}>
          {[
            { pool: 'A', decay: ovrDecayA, setDecay: setOvrDecayA, label: 'Pool A (Top Icons / Chase)' },
            { pool: 'B', decay: ovrDecayB, setDecay: setOvrDecayB, label: 'Pool B (Featured High OVR)' },
            { pool: 'C', decay: ovrDecayC, setDecay: setOvrDecayC, label: 'Pool C (Base Event Pool)' }
          ].map(({ pool, decay, setDecay, label }) => {
            const count = poolAssignments[pool].length;
            const poolManualCount = poolAssignments[pool].filter(
              (r) => String(r.manualWeight ?? '').trim() !== ''
            ).length;
            const poolOdds = previewBreakdown?.pools?.[pool];
            return (
              <div key={pool} className={styles.poolCard}>
                <div className={styles.poolCardHeader}>
                  <span className={styles.poolCardTitle}>{label}</span>
                  <span className={count === 0 ? styles.statusPaused : styles.draftBadge}>
                    {count} cards
                  </span>
                </div>
                <div className={styles.hint}>
                  Base: <strong>{poolOdds ? formatPct(poolOdds.baseOddsPct) : '—'}</strong> ·
                  Est. Long-Run: <strong>{poolOdds ? formatPct(poolOdds.effectiveOddsPct) : '—'}</strong>
                </div>
                <label htmlFor={`decay-${pool}`} className={styles.label}>
                  OVR-exponential decay ({pool})
                </label>
                <div className={styles.sliderRow}>
                  <input
                    id={`decay-${pool}`}
                    type="range"
                    min="0.05"
                    max="0.99"
                    step="0.01"
                    value={decay}
                    onChange={(e) => setDecay(Number(e.target.value))}
                    className={styles.slider}
                  />
                  <span className={styles.sliderValue}>{decay.toFixed(2)}</span>
                </div>
                {poolManualCount > 0 ? (
                  <button
                    type="button"
                    className={`${styles.buttonSecondary} ${styles.buttonSmall}`}
                    onClick={() => handleClearPoolManualWeights(pool)}
                  >
                    Reset Pool {pool} weights to OVR decay ({poolManualCount})
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 3: Duplicate Warnings & Pool Assignments */}
      <section className={styles.panel}>
        <div className={styles.panelHeader}>
          <div>
            <h2 className={styles.panelTitle}>3. Pool Assignment & Duplicate Checks</h2>
            <p className={styles.panelSubtitle}>
              Auto-bucket by OVR cutoffs, toggle Max OVR flags in Pool A, and inspect duplicate-card warnings before publishing.
            </p>
          </div>
          <div className={styles.actionBar}>
            {missingArtworkRows.length > 0 ? (
              <button
                type="button"
                className={`${styles.buttonDanger} ${styles.buttonSmall}`}
                onClick={handleRemoveMissingArtwork}
              >
                Exclude {missingArtworkRows.length} missing-artwork card(s)
              </button>
            ) : null}
            {manuallyExcludedRows.length > 0 ? (
              <button
                type="button"
                className={`${styles.buttonSecondary} ${styles.buttonSmall}`}
                onClick={() => setShowManuallyExcluded((v) => !v)}
              >
                {showManuallyExcluded ? 'Hide' : 'Show'} excluded ({manuallyExcludedRows.length})
              </button>
            ) : null}
          </div>
        </div>

        <div className={styles.stack} style={{ gap: 10, marginBottom: 16 }}>
          {duplicates.inPoolDuplicates.length > 0 ? (
            <div className={styles.bannerError} role="alert">
              <strong>Blocking Error — In-Pool Duplicates:</strong>
              <ul className={styles.bannerList}>
                {duplicates.inPoolDuplicates.map((d) => (
                  <li key={`${d.pool}-${d.playerId}`}>
                    Pool {d.pool}: {rowNameByPlayerId.get(d.playerId) || d.playerId} (ID: {d.playerId}) appears {d.count} times.
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {duplicates.crossPoolDuplicates.length > 0 ? (
            <div className={styles.bannerError} role="alert">
              <strong>Blocking Error — Cross-Pool Duplicates:</strong>
              <ul className={styles.bannerList}>
                {duplicates.crossPoolDuplicates.map((d) => (
                  <li key={d.playerId}>
                    {rowNameByPlayerId.get(d.playerId) || d.playerId} (ID: {d.playerId}) appears in pools {d.pools.join(', ')}.
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {duplicates.earlierDraftDuplicates.length > 0 ? (
            <div className={styles.bannerWarn}>
              <strong>Warning — Earlier Draft Duplicates (non-blocking):</strong>
              <ul className={styles.bannerList}>
                {duplicates.earlierDraftDuplicates.map((d) => (
                  <li key={d.playerId}>
                    {rowNameByPlayerId.get(d.playerId) || d.playerId} (ID: {d.playerId}) was already published in Draft {(earlierDraftMap[d.playerId] || []).join(', ')}.
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {missingArtworkRows.length > 0 ? (
            <div className={styles.bannerError} role="alert">
              <strong>Blocking Error — Missing Artwork / Invalid OVR:</strong> {missingArtworkRows.length} included card(s) lack a valid card background, player image, or positive OVR. Exclude them before publishing.
            </div>
          ) : null}

          <div className={styles.bannerInfo}>
            <strong>Manual weight overrides (persisted):</strong> Leave a pool&apos;s manual weights blank to compute weights from its OVR decay slider. Entering positive integer weights on any card in a pool persists those relative weights normalized strictly to 1,000,000 ppm on save.
            {hasManualOverrides ? ' (One or more manual weight overrides are currently active.)' : ''}
          </div>
        </div>

        <div className={styles.cutoffBar}>
          <div className={styles.decayControlCompact}>
            <label htmlFor="cutoff-pool-a" className={styles.label}>Pool A min OVR</label>
            <input
              id="cutoff-pool-a"
              type="number"
              value={poolAMinOvr}
              onChange={(e) => setPoolAMinOvr(e.target.value)}
              className={`${styles.input} ${styles.inputCompact}`}
            />
          </div>
          <div className={styles.decayControlCompact}>
            <label htmlFor="cutoff-pool-b" className={styles.label}>Pool B min OVR</label>
            <input
              id="cutoff-pool-b"
              type="number"
              value={poolBMinOvr}
              onChange={(e) => setPoolBMinOvr(e.target.value)}
              className={`${styles.input} ${styles.inputCompact}`}
            />
          </div>
          <button
            type="button"
            className={styles.buttonSecondary}
            disabled={rows.length === 0}
            onClick={handleApplyCutoffs}
          >
            Apply OVR cutoffs
          </button>
          <div className={styles.searchControlCompact}>
            <label htmlFor="pool-player-search" className={styles.label}>Search player</label>
            <div className={styles.searchInputWrap}>
              <input
                id="pool-player-search"
                type="text"
                value={playerSearchQuery}
                onChange={(e) => setPlayerSearchQuery(e.target.value)}
                placeholder="Name, ID, pos, OVR, or sub-event..."
                className={`${styles.input} ${styles.inputCompact}`}
              />
              {playerSearchQuery ? (
                <button
                  type="button"
                  className={styles.searchClearBtn}
                  aria-label="Clear player search"
                  onClick={() => setPlayerSearchQuery('')}
                >
                  ×
                </button>
              ) : null}
            </div>
          </div>
          <div className={styles.decayControlCompact}>
            <label htmlFor="pool-table-filter" className={styles.label}>Filter table</label>
            <select
              id="pool-table-filter"
              value={poolFilter}
              onChange={(e) => setPoolFilter(e.target.value)}
              className={`${styles.select} ${styles.inputCompact}`}
            >
              <option value="ALL">All pools ({rows.length})</option>
              <option value="A">Pool A ({poolAssignments.A.length})</option>
              <option value="B">Pool B ({poolAssignments.B.length})</option>
              <option value="C">Pool C ({poolAssignments.C.length})</option>
            </select>
          </div>
        </div>

        {showManuallyExcluded && manuallyExcludedRows.length > 0 ? (
          <div className={styles.excludedDrawer} style={{ marginBottom: 16 }}>
            <div className={styles.tableWrapper}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Excluded Player</th>
                    <th>OVR</th>
                    <th>Pos</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {manuallyExcludedRows.map((card) => (
                    <tr key={card.rowId}>
                      <td>
                        <div className={styles.cellPrimary}>{card.name}</div>
                        <span className={styles.cellMeta}>ID: {card.playerId}</span>
                      </td>
                      <td className={styles.numCell}>{card.ovr}</td>
                      <td>{card.position || '—'}</td>
                      <td>{card.missingArtwork ? 'Missing artwork' : 'Manually excluded'}</td>
                      <td>
                        <button
                          type="button"
                          className={`${styles.buttonSecondary} ${styles.buttonSmall}`}
                          onClick={() => handleRestoreManuallyExcluded(card)}
                        >
                          Restore
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}

        {filteredTableRows.length === 0 ? (
          <div className={styles.emptyState}>
            {rows.length === 0
              ? 'No players loaded yet. Select a source event above to populate Pool A, Pool B, and Pool C.'
              : playerSearchQuery.trim()
                ? (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
                    <span>
                      No players matching <strong>&ldquo;{playerSearchQuery.trim()}&rdquo;</strong>
                      {poolFilter !== 'ALL' ? ` in Pool ${poolFilter}` : ''}.
                    </span>
                    <div className={styles.actionBar}>
                      {poolFilter !== 'ALL' ? (
                        <button
                          type="button"
                          className={`${styles.buttonSecondary} ${styles.buttonSmall}`}
                          onClick={() => setPoolFilter('ALL')}
                        >
                          Search all pools
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={`${styles.buttonSecondary} ${styles.buttonSmall}`}
                        onClick={() => setPlayerSearchQuery('')}
                      >
                        Clear search
                      </button>
                    </div>
                  </div>
                )
                : 'No players in the selected pool filter.'}
          </div>
        ) : (
          <div className={styles.tableWrapper}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Player</th>
                  <th>OVR</th>
                  <th>Pos</th>
                  <th>Pool</th>
                  <th>Max OVR</th>
                  <th>Manual Weight</th>
                  <th>Base %</th>
                  <th>Est. Long-Run %</th>
                </tr>
              </thead>
              <tbody>
                {filteredTableRows.map((row) => {
                  const weightInfo = computedWeightsByRowId.get(row.rowId);
                  const oddsInfo = previewPlayerOddsByRowId.get(row.rowId);
                  const rowClass = row.missingArtwork
                    ? styles.rowMissingArtwork
                    : (weightInfo?.isManual ? styles.rowManualOverride : '');

                  return (
                    <tr key={row.rowId} className={rowClass}>
                      <td>
                        <div className={styles.playerCell}>
                          {row.playerImage ? (
                            <img src={row.playerImage} alt={row.name} className={styles.playerThumb} />
                          ) : (
                            <div className={styles.playerThumbMissing}>NO IMG</div>
                          )}
                          <div>
                            <div className={styles.cellPrimary}>{row.name}</div>
                            <div className={styles.metaRow}>
                              <span className={styles.hint}>ID: {row.playerId}</span>
                              {row.missingArtwork ? (
                                <span className={styles.statusPaused}>Missing artwork</span>
                              ) : null}
                              {row.earlierDrafts.length > 0 ? (
                                <span className={styles.overrideBadge}>
                                  Draft {row.earlierDrafts.join(', ')}
                                </span>
                              ) : null}
                              {weightInfo?.isManual ? (
                                <span className={styles.overrideBadge}>Manual weight</span>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className={styles.numCell}><strong>{row.ovr}</strong></td>
                      <td>{row.position || '—'}</td>

                      <td>
                        <select
                          aria-label={`Pool for ${row.name}`}
                          value={row.pool}
                          onChange={(e) => handleRowPoolChange(row.rowId, e.target.value)}
                          className={`${styles.select} ${styles.inputCompact}`}
                          style={{ minWidth: 108 }}
                        >
                          <option value="A">Pool A</option>
                          <option value="B">Pool B</option>
                          <option value="C">Pool C</option>
                          <option value="EXCLUDE">Exclude</option>
                        </select>
                      </td>

                      <td>
                        {row.pool === 'A' ? (
                          <label className={styles.checkboxLabel}>
                            <input
                              type="checkbox"
                              checked={row.isMaxOvr}
                              onChange={(e) => handleRowMaxOvrToggle(row.rowId, e.target.checked)}
                            />
                            Max OVR
                          </label>
                        ) : (
                          <span className={styles.hint}>Pool A only</span>
                        )}
                      </td>

                      <td>
                        <div className={styles.weightCell}>
                          <input
                            type="number"
                            min="1"
                            step="1"
                            aria-label={`Manual weight for ${row.name}`}
                            value={row.manualWeight}
                            placeholder={weightInfo ? String(weightInfo.autoWeightPpm) : 'auto'}
                            onChange={(e) => handleRowManualWeightChange(row.rowId, e.target.value)}
                            className={`${styles.input} ${styles.inputCompact}`}
                            style={{ width: 106 }}
                          />
                          {String(row.manualWeight ?? '').trim() !== '' ? (
                            <button
                              type="button"
                              className={`${styles.buttonSecondary} ${styles.buttonSmall}`}
                              onClick={() => handleRowManualWeightChange(row.rowId, '')}
                            >
                              Reset
                            </button>
                          ) : null}
                        </div>
                      </td>

                      <td className={styles.numCell}>{oddsInfo ? formatPct(oddsInfo.baseOddsPct) : '—'}</td>
                      <td className={styles.numCell}>
                        {oddsInfo ? (
                          <>
                            <div>{formatPct(oddsInfo.effectiveOddsPct)}</div>
                            <span className={styles.cellMeta}>{formatOneIn(oddsInfo.oneInEffective)}</span>
                          </>
                        ) : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Section 4: Complete Pre-Publish Preview */}
      <section id="pre-publish-preview" className={styles.panel}>
        <div className={styles.panelHeader}>
          <div>
            <h2 className={styles.panelTitle}>4. Complete Pre-Publish Preview</h2>
            <p className={styles.panelSubtitle}>
              Review every player, exact pool counts, Base %, and Estimated Long-Run % (including pity guarantees) before publishing.
            </p>
          </div>
          <span className={styles.sourceBadge}>{sourceBadge.label}</span>
        </div>

        <div className={styles.previewMetaGrid}>
          <div className={styles.previewStat}>
            <span className={styles.previewStatLabel}>Event & Draft</span>
            <span className={styles.previewStatValue}>
              {name.trim() || 'Untitled'} · {formatDraftLabel(draftLetter)}
            </span>
            <span className={styles.hint}>Source: {sourceBadge.label}</span>
          </div>
          <div className={styles.previewStat}>
            <span className={styles.previewStatLabel}>Exact Pool Counts</span>
            <span className={styles.previewStatValue}>
              A:{poolAssignments.A.length} · B:{poolAssignments.B.length} · C:{poolAssignments.C.length}
            </span>
            <span className={styles.hint}>
              Total: {rows.length} · Max OVR flagged: {maxOvrCount}
            </span>
          </div>
          <div className={styles.previewStat}>
            <span className={styles.previewStatLabel}>Schedule (UTC)</span>
            <span className={styles.previewStatValue} style={{ fontSize: 13 }}>
              {formatUtcDisplay(startIso === 'INVALID' ? null : startIso)}
            </span>
            <span className={styles.hint}>
              Ends: {formatUtcDisplay(expiresIso === 'INVALID' ? null : expiresIso)}
            </span>
          </div>
          <div className={styles.previewStat}>
            <span className={styles.previewStatLabel}>Guarantees & Extras</span>
            <span className={styles.previewStatValue}>
              A: {guaranteeAInput || '—'} · B: {guaranteeBInput || '—'}
            </span>
            <span className={styles.hint}>
              Tradable: {tradable.valid ? `${tradableChancePct}%` : '—'} · Coins: {bonusCoins.valid ? bonusCoins.value : '—'}
            </span>
          </div>
        </div>

        {!previewBreakdown ? (
          <div className={styles.emptyState}>
            Resolve any empty pools, probability total errors, guarantee bounds, or duplicate-card errors to compute the complete Base % and Estimated Long-Run % breakdown.
          </div>
        ) : (
          <>
            <div className={styles.poolSectionTitle}>
              <span>Pool-Level Summary</span>
            </div>
            <div className={styles.tableWrapper}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Pool</th>
                    <th>Players</th>
                    <th>Decay</th>
                    <th>Base %</th>
                    <th>Base 1-in-N</th>
                    <th>Est. Long-Run %</th>
                    <th>Est. 1-in-N</th>
                  </tr>
                </thead>
                <tbody>
                  {POOLS.map((pool) => {
                    const info = previewBreakdown.pools[pool];
                    const decay = pool === 'A' ? ovrDecayA : (pool === 'B' ? ovrDecayB : ovrDecayC);
                    return (
                      <tr key={pool}>
                        <td><strong>Pool {pool}</strong></td>
                        <td className={styles.numCell}>{info.count}</td>
                        <td className={styles.numCell}>{decay.toFixed(2)}</td>
                        <td className={styles.numCell}>{formatPct(info.baseOddsPct)}</td>
                        <td className={styles.numCell}>{formatOneIn(info.oneInBase)}</td>
                        <td className={styles.numCell}><strong>{formatPct(info.effectiveOddsPct)}</strong></td>
                        <td className={styles.numCell}>{formatOneIn(info.oneInEffective)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className={styles.poolSectionTitle}>
              <span>OVR Breakdown by Pool</span>
            </div>
            <div className={styles.tableWrapper}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Pool</th>
                    <th>OVR</th>
                    <th>Cards</th>
                    <th>Share in Pool</th>
                    <th>Base %</th>
                    <th>Est. Long-Run %</th>
                    <th>Est. 1-in-N</th>
                  </tr>
                </thead>
                <tbody>
                  {POOLS.flatMap((pool) => (
                    previewBreakdown.pools[pool].byOvr.map((entry) => (
                      <tr key={`${pool}-${entry.ovr}`}>
                        <td>Pool {pool}</td>
                        <td className={styles.numCell}><strong>{entry.ovr}</strong></td>
                        <td className={styles.numCell}>{entry.count}</td>
                        <td className={styles.numCell}>{formatPct(entry.sharePct, 2)}</td>
                        <td className={styles.numCell}>{formatPct(entry.baseOddsPct)}</td>
                        <td className={styles.numCell}>{formatPct(entry.effectiveOddsPct)}</td>
                        <td className={styles.numCell}>{formatOneIn(entry.oneInEffective)}</td>
                      </tr>
                    ))
                  ))}
                </tbody>
              </table>
            </div>

            {POOLS.map((pool) => {
              const poolRows = [...poolAssignments[pool]].sort((a, b) => {
                if (b.ovr !== a.ovr) return b.ovr - a.ovr;
                return compareAscii(a.name, b.name);
              });
              return (
                <div key={`preview-${pool}`}>
                  <div className={styles.poolSectionTitle}>
                    <span>Pool {pool} — All {poolRows.length} Players</span>
                    <span className={styles.badge}>
                      {formatPct(previewBreakdown.pools[pool].baseOddsPct)} base · {formatPct(previewBreakdown.pools[pool].effectiveOddsPct)} est.
                    </span>
                  </div>
                  <div className={styles.tableWrapper}>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th>Player</th>
                          <th>OVR</th>
                          <th>Pos</th>
                          <th>Weight</th>
                          <th>Base %</th>
                          <th>Est. Long-Run %</th>
                          <th>Est. 1-in-N</th>
                        </tr>
                      </thead>
                      <tbody>
                        {poolRows.map((row) => {
                          const odds = previewPlayerOddsByRowId.get(row.rowId);
                          const wInfo = computedWeightsByRowId.get(row.rowId);
                          return (
                            <tr key={`p-${row.rowId}`}>
                              <td>
                                <div className={styles.playerCell}>
                                  {row.playerImage ? (
                                    <img src={row.playerImage} alt={row.name} className={styles.playerThumb} />
                                  ) : (
                                    <div className={styles.playerThumbMissing}>NO IMG</div>
                                  )}
                                  <div>
                                    <div className={styles.cellPrimary}>
                                      {row.name}{' '}
                                      {row.isMaxOvr ? <span className={styles.maxOvrBadge}>Max OVR</span> : null}
                                    </div>
                                    <span className={styles.cellMeta}>
                                      ID: {row.playerId}
                                      {wInfo?.isManual ? ' · Manual weight override' : ''}
                                    </span>
                                  </div>
                                </div>
                              </td>
                              <td className={styles.numCell}>{row.ovr}</td>
                              <td>{row.position || '—'}</td>
                              <td className={styles.numCell}>{wInfo ? wInfo.previewWeightPpm.toLocaleString() : '—'}</td>
                              <td className={styles.numCell}>{odds ? formatPct(odds.baseOddsPct) : '—'}</td>
                              <td className={styles.numCell}><strong>{odds ? formatPct(odds.effectiveOddsPct) : '—'}</strong></td>
                              <td className={styles.numCell}>{odds ? formatOneIn(odds.oneInEffective) : '—'}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </section>

      {/* Submit Bar */}
      <section className={styles.submitBar}>
        {blockingReasons.length > 0 ? (
          <div className={styles.bannerError} role="alert">
            <strong>Publishing is blocked until these issues are resolved:</strong>
            <ul className={styles.bannerList}>
              {blockingReasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </div>
        ) : (
          <div className={styles.bannerSuccess}>
            All validation checks pass. Ready to publish{' '}
            <strong>Revision v{targetRevisionNumber}</strong> with {rows.length} players.
          </div>
        )}

        <div className={styles.submitActions}>
          <span className={styles.hint}>
            {isEdit
              ? `Pity migration policy: ${pityMigrationPolicy}`
              : `Initial status: ${status || 'active'} · Neutral badge: ${sourceBadge.label}`}
          </span>
          <div className={styles.actionBar}>
            <Link href="/admin/pack-opener" className={styles.buttonLink}>
              Cancel
            </Link>
            <button
              type="submit"
              className={styles.buttonPrimary}
              disabled={!canSubmit}
            >
              {submitting
                ? `Publishing Revision v${targetRevisionNumber}...`
                : `Publish Revision v${targetRevisionNumber}`}
            </button>
          </div>
        </div>
      </section>

      {/* Revision History on Edit */}
      {isEdit && Array.isArray(initialData?.revisions) && initialData.revisions.length > 0 ? (
        <section className={styles.panel}>
          <div className={styles.panelHeader}>
            <div>
              <h2 className={styles.panelTitle}>Revision History</h2>
              <p className={styles.panelSubtitle}>
                Immutable revisions previously published for this event.
              </p>
            </div>
          </div>
          <div className={styles.tableWrapper}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Revision</th>
                  <th>Published</th>
                  <th>Base Odds (A/B/C)</th>
                  <th>Est. Odds (A/B/C)</th>
                  <th>Guarantees</th>
                  <th>Decay (A/B/C)</th>
                  <th>Pity Policy</th>
                </tr>
              </thead>
              <tbody>
                {initialData.revisions.map((rev) => (
                  <tr key={rev.id}>
                    <td>
                      <strong>v{rev.revisionNumber}</strong>
                      {rev.id === initialEvent.activeRevisionId ? (
                        <span className={styles.statusActive} style={{ marginLeft: 8 }}>Active</span>
                      ) : null}
                    </td>
                    <td className={styles.numCell}>{formatUtcDisplay(rev.publishedAt || rev.createdAt)}</td>
                    <td className={styles.numCell}>
                      {formatPct(rev.probAPpm / 10_000, 2)} / {formatPct(rev.probBPpm / 10_000, 2)} / {formatPct(rev.probCPpm / 10_000, 2)}
                    </td>
                    <td className={styles.numCell}>
                      {formatPct(rev.effectiveProbAPpm / 10_000, 2)} / {formatPct(rev.effectiveProbBPpm / 10_000, 2)} / {formatPct(rev.effectiveProbCPpm / 10_000, 2)}
                    </td>
                    <td className={styles.numCell}>A:{rev.guaranteeA} / B:{rev.guaranteeB}</td>
                    <td className={styles.numCell}>{rev.ovrDecayA} / {rev.ovrDecayB} / {rev.ovrDecayC}</td>
                    <td><code>{rev.pityMigrationPolicy}</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </form>
  );
}
