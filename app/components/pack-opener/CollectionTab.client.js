'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MAX_INVENTORY_ITEMS,
  formatCardSourceLabel
} from '../../../src/lib/pack-opener/constants.mjs';
import { normalizeSearchText } from '../search-normalization';
import {
  batchDeleteInventoryRequest,
  deleteInventoryItemRequest,
  restoreInventoryItemRequest
} from './api-client';
import {
  guestDeleteInventory,
  guestRestoreInventory
} from './guest-store';
import { CollectionIcon, PackCardArt } from './PackCardArt';
import styles from './PackOpener.module.css';

const UNDO_DURATION_SECONDS = 10;
const STATUS_TOAST_MS = 4200;
const UTC_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const SORT_OPTIONS = [
  { key: 'recent', label: 'Recently acquired' },
  { key: 'ovr', label: 'OVR' },
  { key: 'event', label: 'Event' }
];

const POOL_OPTIONS = [
  { key: 'ALL', label: 'All Pools' },
  { key: 'A', label: 'Pool A' },
  { key: 'B', label: 'Pool B' },
  { key: 'C', label: 'Pool C' },
  { key: 'MAX', label: 'Max OVR' },
  { key: 'ET', label: 'Extra Time' }
];

function formatRelativeTime(isoString, nowMs) {
  if (!isoString) return 'Unknown';
  const ts = Date.parse(String(isoString));
  if (!Number.isFinite(ts)) return 'Unknown';
  if (!Number.isFinite(nowMs) || nowMs <= 0) return 'Recently';

  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 10) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;

  const date = new Date(ts);
  return `${UTC_MONTHS[date.getUTCMonth()]} ${String(date.getUTCDate()).padStart(2, '0')}`;
}

function getPoolDisplay(pool) {
  const normalized = String(pool || '').toUpperCase();
  if (normalized === 'MAX') return { label: 'Max OVR', className: styles.poolBadgeA };
  if (normalized === 'A') return { label: 'Pool A', className: styles.poolBadgeA };
  if (normalized === 'B') return { label: 'Pool B', className: styles.poolBadgeB };
  if (normalized === 'ET') return { label: 'Extra Time', className: styles.poolBadgeET };
  return { label: 'Pool C', className: styles.poolBadgeC };
}

function getItemSourceLabel(item) {
  const explicit = typeof item?.sourceLabel === 'string' ? item.sourceLabel.trim() : '';
  if (explicit) return explicit;
  return formatCardSourceLabel({
    acquiredVia: item?.acquiredVia,
    eventName: item?.cardSnapshot?.eventName
  });
}

function getItemEventLabel(item, eventNameById) {
  if (item?.sourceEventId && eventNameById?.get(String(item.sourceEventId))) {
    return eventNameById.get(String(item.sourceEventId));
  }
  const pool = String(item?.pool || '').toUpperCase();
  if (pool === 'ET' || String(item?.acquiredVia || '').startsWith('extra_time_')) {
    return 'Extra Time';
  }
  const snapshotEvent = typeof item?.cardSnapshot?.eventName === 'string'
    ? item.cardSnapshot.eventName.trim()
    : '';
  if (snapshotEvent) return snapshotEvent;
  return getItemSourceLabel(item);
}

function getItemName(item) {
  return item?.cardSnapshot?.name || String(item?.playerId || 'Player Card');
}

function getItemPosition(item) {
  return String(item?.position || item?.cardSnapshot?.position || '').trim().toUpperCase();
}

function getItemSnapshot(item) {
  const base = item?.cardSnapshot && typeof item.cardSnapshot === 'object' ? item.cardSnapshot : {};
  return {
    ...base,
    name: getItemName(item),
    ovr: Number(base.ovr) > 0 ? Number(base.ovr) : Number(item?.ovr) || 0,
    position: getItemPosition(item),
    isUntradable: typeof item?.isTradable === 'boolean' ? !item.isTradable : Boolean(base.isUntradable)
  };
}

function formatRestoreErrorMessage(res, restoredCount, totalCount) {
  const prefix = restoredCount > 0 ? `Restored ${restoredCount} of ${totalCount} cards. ` : '';
  if (res?.code === 'UNDO_EXPIRED') {
    return `${prefix}Undo window expired — removed card(s) could not be restored.`;
  }
  if (res?.code === 'INVENTORY_FULL') {
    return `${prefix}${res.error || 'Collection is full. Free slots before undoing.'}`;
  }
  return `${prefix}${res?.error || 'Could not restore removed card(s).'}`;
}

export default function CollectionTab({
  inventory = [],
  eventsByView = null,
  activeInventoryCount = 0,
  maxInventoryItems = MAX_INVENTORY_ITEMS,
  authenticated = false,
  authLoading = false,
  serverOffsetMs = 0,
  onDeleteSuccess,
  onRestoreSuccess,
  onSendToExchange,
  onMenuClick,
  renderCardActions = null,
  onGoToDrafts = null
}) {
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState('recent');
  const [eventFilter, setEventFilter] = useState('ALL');
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [poolFilter, setPoolFilter] = useState('ALL');
  const [positionFilter, setPositionFilter] = useState('ALL');
  const [ovrMin, setOvrMin] = useState('');
  const [ovrMax, setOvrMax] = useState('');
  const [tradableFilter, setTradableFilter] = useState('ALL');
  const [duplicatesOnly, setDuplicatesOnly] = useState(false);

  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [isDeleting, setIsDeleting] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [actionMessage, setActionMessage] = useState('');
  const [actionError, setActionError] = useState('');

  // { items: [{ id, label }], remainingSeconds: number }
  const [undoToast, setUndoToast] = useState(null);
  // { kind: 'success' | 'error', text: string }
  const [statusToast, setStatusToast] = useState(null);
  const [clientNowMs, setClientNowMs] = useState(0);

  const isDeletingRef = useRef(false);
  const isRestoringRef = useRef(false);
  const undoIntervalRef = useRef(null);
  const statusTimerRef = useRef(null);

  const clearUndoTimer = useCallback(() => {
    if (undoIntervalRef.current) {
      window.clearInterval(undoIntervalRef.current);
      undoIntervalRef.current = null;
    }
  }, []);

  const clearStatusTimer = useCallback(() => {
    if (statusTimerRef.current) {
      window.clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
    }
  }, []);

  const showStatusToast = useCallback((kind, text) => {
    clearStatusTimer();
    setStatusToast({ kind, text });
    statusTimerRef.current = window.setTimeout(() => {
      setStatusToast(null);
      statusTimerRef.current = null;
    }, STATUS_TOAST_MS);
  }, [clearStatusTimer]);

  // Client-side clock for relative timestamps so SSR never mismatches.
  useEffect(() => {
    const updateClock = () => {
      setClientNowMs(Date.now() + (Number.isFinite(serverOffsetMs) ? serverOffsetMs : 0));
    };
    updateClock();
    const id = window.setInterval(updateClock, 30000);
    return () => window.clearInterval(id);
  }, [serverOffsetMs]);

  useEffect(() => () => {
    clearUndoTimer();
    clearStatusTimer();
  }, [clearStatusTimer, clearUndoTimer]);

  // Prune selections if items leave inventory (e.g., deleted or exchanged).
  useEffect(() => {
    const activeSet = new Set(inventory.map((item) => String(item.id)));
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set();
      for (const id of prev) {
        if (activeSet.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [inventory]);

  const eventNameById = useMemo(() => {
    const map = new Map();
    if (!eventsByView || typeof eventsByView !== 'object') return map;
    for (const viewKey of ['latest', 'upcoming', 'old']) {
      const list = eventsByView[viewKey];
      if (!Array.isArray(list)) continue;
      for (const evt of list) {
        if (evt?.id && evt?.name) {
          map.set(String(evt.id), String(evt.name));
        }
      }
    }
    return map;
  }, [eventsByView]);

  // Duplicate counts and oldest copy ("keep 1") computed across full inventory by playerId.
  const duplicateMeta = useMemo(() => {
    const counts = new Map();
    const grouped = new Map();

    for (const item of inventory) {
      const pid = String(item?.playerId || '');
      if (!pid) continue;
      counts.set(pid, (counts.get(pid) || 0) + 1);
      if (!grouped.has(pid)) grouped.set(pid, []);
      grouped.get(pid).push(item);
    }

    const keepIdByPlayer = new Map();
    let extraCopiesTotal = 0;
    for (const [pid, items] of grouped.entries()) {
      if (items.length > 1) {
        extraCopiesTotal += items.length - 1;
      }
      const sortedOldest = items.slice().sort((a, b) => {
        const tA = Date.parse(String(a?.createdAt || '')) || 0;
        const tB = Date.parse(String(b?.createdAt || '')) || 0;
        if (tA !== tB) return tA - tB;
        return String(a?.id || '').localeCompare(String(b?.id || ''));
      });
      if (sortedOldest[0]?.id) {
        keepIdByPlayer.set(pid, String(sortedOldest[0].id));
      }
    }

    return {
      counts,
      keepIdByPlayer,
      uniquePlayers: counts.size,
      extraCopiesTotal
    };
  }, [inventory]);

  const filterOptions = useMemo(() => {
    const eventSet = new Set();
    const sourceSet = new Set();
    const posSet = new Set();
    for (const item of inventory) {
      const eventLabel = getItemEventLabel(item, eventNameById);
      if (eventLabel) eventSet.add(eventLabel);
      const sourceLabel = getItemSourceLabel(item);
      if (sourceLabel) sourceSet.add(sourceLabel);
      const pos = getItemPosition(item);
      if (pos) posSet.add(pos);
    }
    return {
      events: Array.from(eventSet).sort((a, b) => a.localeCompare(b)),
      sources: Array.from(sourceSet).sort((a, b) => a.localeCompare(b)),
      positions: Array.from(posSet).sort((a, b) => a.localeCompare(b))
    };
  }, [eventNameById, inventory]);

  const hasActiveFilters = Boolean(
    searchQuery.trim()
    || eventFilter !== 'ALL'
    || sourceFilter !== 'ALL'
    || poolFilter !== 'ALL'
    || positionFilter !== 'ALL'
    || ovrMin !== ''
    || ovrMax !== ''
    || tradableFilter !== 'ALL'
    || duplicatesOnly
  );

  const filteredItems = useMemo(() => {
    const q = normalizeSearchText(searchQuery);
    const minVal = ovrMin.trim() === '' ? null : Number(ovrMin);
    const maxVal = ovrMax.trim() === '' ? null : Number(ovrMax);

    const list = inventory.filter((item) => {
      if (!item || !item.id) return false;
      const pid = String(item.playerId || '');
      const dupCount = duplicateMeta.counts.get(pid) || 1;
      if (duplicatesOnly && dupCount <= 1) return false;

      if (poolFilter !== 'ALL' && String(item.pool || '').toUpperCase() !== poolFilter) {
        return false;
      }
      if (tradableFilter === 'tradable' && !item.isTradable) return false;
      if (tradableFilter === 'untradable' && item.isTradable) return false;

      const ovr = Number(item.ovr) || 0;
      if (minVal !== null && Number.isFinite(minVal) && ovr < minVal) return false;
      if (maxVal !== null && Number.isFinite(maxVal) && ovr > maxVal) return false;

      const pos = getItemPosition(item);
      if (positionFilter !== 'ALL' && pos !== positionFilter) return false;

      const eventLabel = getItemEventLabel(item, eventNameById);
      if (eventFilter !== 'ALL' && eventLabel !== eventFilter) return false;

      const sourceLabel = getItemSourceLabel(item);
      if (sourceFilter !== 'ALL' && sourceLabel !== sourceFilter) return false;

      if (q) {
        const haystack = normalizeSearchText(
          `${getItemName(item)} ${pid} ${pos} ${sourceLabel} ${eventLabel}`
        );
        if (!haystack.includes(q)) return false;
      }

      return true;
    });

    list.sort((a, b) => {
      if (sortBy === 'ovr') {
        const diff = (Number(b.ovr) || 0) - (Number(a.ovr) || 0);
        if (diff !== 0) return diff;
        return (Date.parse(String(b.createdAt || '')) || 0) - (Date.parse(String(a.createdAt || '')) || 0);
      }
      if (sortBy === 'event') {
        const srcA = getItemSourceLabel(a);
        const srcB = getItemSourceLabel(b);
        const cmp = srcA.localeCompare(srcB);
        if (cmp !== 0) return cmp;
        const ovrDiff = (Number(b.ovr) || 0) - (Number(a.ovr) || 0);
        if (ovrDiff !== 0) return ovrDiff;
      }
      const timeDiff = (Date.parse(String(b.createdAt || '')) || 0) - (Date.parse(String(a.createdAt || '')) || 0);
      if (timeDiff !== 0) return timeDiff;
      return String(a.id).localeCompare(String(b.id));
    });

    return list;
  }, [
    duplicateMeta.counts,
    duplicatesOnly,
    eventFilter,
    eventNameById,
    inventory,
    ovrMax,
    ovrMin,
    poolFilter,
    positionFilter,
    searchQuery,
    sortBy,
    sourceFilter,
    tradableFilter
  ]);

  const selectedItems = useMemo(
    () => inventory.filter((item) => selectedIds.has(String(item.id))),
    [inventory, selectedIds]
  );

  const selectedExchangeableCount = useMemo(
    () => selectedItems.filter((item) => {
      const pool = String(item?.pool || '').toUpperCase();
      return pool === 'A' || pool === 'B' || pool === 'C';
    }).length,
    [selectedItems]
  );

  const resetFilters = () => {
    if (typeof onMenuClick === 'function') onMenuClick();
    setSearchQuery('');
    setEventFilter('ALL');
    setSourceFilter('ALL');
    setPoolFilter('ALL');
    setPositionFilter('ALL');
    setOvrMin('');
    setOvrMax('');
    setTradableFilter('ALL');
    setDuplicatesOnly(false);
    setActionMessage('');
    setActionError('');
  };

  const toggleSelectId = (itemId) => {
    const id = String(itemId);
    setActionMessage('');
    setActionError('');
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allFilteredSelected = useMemo(
    () => filteredItems.length > 0 && filteredItems.every((item) => selectedIds.has(String(item.id))),
    [filteredItems, selectedIds]
  );

  const handleToggleSelectAll = () => {
    if (typeof onMenuClick === 'function') onMenuClick();
    setActionError('');
    if (filteredItems.length === 0) {
      setSelectedIds(new Set());
      return;
    }
    if (allFilteredSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const item of filteredItems) {
          next.delete(String(item.id));
        }
        return next;
      });
      setActionMessage('');
      return;
    }
    const next = new Set(selectedIds);
    for (const item of filteredItems) {
      next.add(String(item.id));
    }
    setSelectedIds(next);
    setActionMessage(
      hasActiveFilters
        ? `Selected ${filteredItems.length} card${filteredItems.length === 1 ? '' : 's'} in the current filtered view.`
        : `Selected all ${filteredItems.length} card${filteredItems.length === 1 ? '' : 's'}.`
    );
  };

  const handleSelectExtraCopies = () => {
    if (typeof onMenuClick === 'function') onMenuClick();
    setActionError('');
    const next = new Set();
    for (const item of filteredItems) {
      const pid = String(item?.playerId || '');
      const count = duplicateMeta.counts.get(pid) || 1;
      const keepId = duplicateMeta.keepIdByPlayer.get(pid);
      if (count > 1 && String(item.id) !== keepId) {
        next.add(String(item.id));
      }
    }
    setSelectedIds(next);
    if (next.size === 0) {
      setActionMessage(
        hasActiveFilters
          ? 'No extra duplicate copies in the current filtered view.'
          : 'No duplicate copies found — every card is unique.'
      );
    } else {
      setActionMessage(
        `Selected ${next.size} extra cop${next.size === 1 ? 'y' : 'ies'} (kept 1 oldest original per player).`
      );
    }
  };

  const startUndoToast = useCallback((removedItems) => {
    clearUndoTimer();
    clearStatusTimer();
    setStatusToast(null);
    setUndoToast({
      items: removedItems,
      remainingSeconds: UNDO_DURATION_SECONDS
    });
    undoIntervalRef.current = window.setInterval(() => {
      setUndoToast((prev) => {
        if (!prev) {
          clearUndoTimer();
          return null;
        }
        if (prev.remainingSeconds <= 1) {
          clearUndoTimer();
          return null;
        }
        return { ...prev, remainingSeconds: prev.remainingSeconds - 1 };
      });
    }, 1000);
  }, [clearStatusTimer, clearUndoTimer]);

  const executeDelete = useCallback(async (itemsToRemove) => {
    if (!Array.isArray(itemsToRemove) || itemsToRemove.length === 0) return;
    if (isDeletingRef.current || authLoading) return;

    const ids = itemsToRemove.map((item) => String(item.id));
    isDeletingRef.current = true;
    setIsDeleting(true);
    setActionError('');
    setActionMessage('');

    try {
      if (typeof onMenuClick === 'function') onMenuClick();
      let res;
      if (authenticated) {
        res = ids.length === 1
          ? await deleteInventoryItemRequest(ids[0])
          : await batchDeleteInventoryRequest({ itemIds: ids });
      } else {
        res = guestDeleteInventory({ itemIds: ids });
      }

      if (!res.ok) {
        setActionError(res.error || 'Could not remove card(s) right now.');
        showStatusToast('error', res.error || 'Could not remove card(s) right now.');
        return;
      }

      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const id of ids) next.delete(id);
        return next;
      });

      if (typeof onDeleteSuccess === 'function') {
        onDeleteSuccess(res.data);
      }

      const removedSummary = itemsToRemove.map((item) => ({
        id: String(item.id),
        name: getItemName(item)
      }));
      startUndoToast(removedSummary);
    } finally {
      isDeletingRef.current = false;
      setIsDeleting(false);
    }
  }, [authLoading, authenticated, onDeleteSuccess, onMenuClick, showStatusToast, startUndoToast]);

  const handleUndo = useCallback(async () => {
    if (!undoToast || !Array.isArray(undoToast.items) || undoToast.items.length === 0) return;
    if (isRestoringRef.current) return;

    const itemsToRestore = undoToast.items;
    clearUndoTimer();
    isRestoringRef.current = true;
    setIsRestoring(true);
    setActionError('');

    let restoredCount = 0;
    let firstFailure = null;

    try {
      if (typeof onMenuClick === 'function') onMenuClick();
      for (const entry of itemsToRestore) {
        const res = authenticated
          ? await restoreInventoryItemRequest(entry.id)
          : guestRestoreInventory({ itemId: entry.id });

        if (!res.ok) {
          firstFailure = res;
          break;
        }
        restoredCount += 1;
        if (typeof onRestoreSuccess === 'function') {
          onRestoreSuccess(res.data);
        }
      }

      setUndoToast(null);

      if (firstFailure) {
        const message = formatRestoreErrorMessage(firstFailure, restoredCount, itemsToRestore.length);
        setActionError(message);
        showStatusToast('error', message);
      } else {
        showStatusToast(
          'success',
          `Restored ${restoredCount} card${restoredCount === 1 ? '' : 's'} to My Collection.`
        );
      }
    } finally {
      isRestoringRef.current = false;
      setIsRestoring(false);
    }
  }, [authenticated, clearUndoTimer, onMenuClick, onRestoreSuccess, showStatusToast, undoToast]);

  const handleSendSelectedToExchange = () => {
    if (selectedItems.length === 0 || typeof onSendToExchange !== 'function') return;
    if (typeof onMenuClick === 'function') onMenuClick();
    onSendToExchange(selectedItems);
    setSelectedIds(new Set());
  };

  const safeMax = Math.max(1, Number(maxInventoryItems) || MAX_INVENTORY_ITEMS);
  const ownedCount = Math.max(0, Number(activeInventoryCount) || inventory.length);
  const capPct = Math.min(100, Math.round((ownedCount / safeMax) * 100));
  const isNearCap = capPct >= 90 && ownedCount < safeMax;
  const isAtCap = ownedCount >= safeMax;

  return (
    <section className={styles.collectionSection} aria-label="My Collection">
      {/* Collection Icon Header + Cap Progress Bar */}
      <div className={styles.collectionHeaderCard}>
        <div className={styles.collectionHeaderTop}>
          <div className={styles.collectionTitleGroup}>
            <span className={styles.collectionHeaderIcon}>
              <CollectionIcon size={20} />
            </span>
            <div>
              <h2 className={styles.collectionTitle}>My Collection</h2>
              <p className={styles.collectionSubtitle}>
                {duplicateMeta.uniquePlayers} unique player{duplicateMeta.uniquePlayers === 1 ? '' : 's'} ·{' '}
                {duplicateMeta.extraCopiesTotal} extra duplicate{duplicateMeta.extraCopiesTotal === 1 ? '' : 's'} ·{' '}
                {authenticated ? 'Synced to account' : 'Saved locally in this browser'}
              </p>
            </div>
          </div>

          <div className={styles.collectionCapBox}>
            <div className={styles.collectionCapTextRow}>
              <span className={styles.collectionCapLabel}>Capacity</span>
              <span
                className={`${styles.collectionCapCount} ${
                  isAtCap ? styles.capTextFull : isNearCap ? styles.capTextWarn : ''
                }`}
              >
                {ownedCount}/{safeMax}
              </span>
            </div>
            <div
              className={styles.collectionCapTrack}
              role="progressbar"
              aria-label="Collection capacity"
              aria-valuenow={ownedCount}
              aria-valuemin={0}
              aria-valuemax={safeMax}
            >
              <div
                className={`${styles.collectionCapFill} ${
                  isAtCap ? styles.capFillFull : isNearCap ? styles.capFillWarn : ''
                }`}
                style={{ width: `${capPct}%` }}
              />
            </div>
          </div>
        </div>

        {/* Quick Sort & Duplicate Management Toolbar */}
        <div className={styles.collectionToolbar}>
          <div className={styles.sortGroup} role="group" aria-label="Sort collection">
            <span className={styles.toolbarLabel}>Sort:</span>
            {SORT_OPTIONS.map((opt) => (
              <button
                key={opt.key}
                type="button"
                className={styles.filterChip}
                aria-pressed={sortBy === opt.key}
                onClick={() => {
                  if (typeof onMenuClick === 'function') onMenuClick();
                  setSortBy(opt.key);
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className={styles.collectionBulkTools}>
            <label className={styles.toggleCheckLabel}>
              <input
                type="checkbox"
                className={styles.cardCheckboxInput}
                checked={duplicatesOnly}
                onChange={(e) => {
                  if (typeof onMenuClick === 'function') onMenuClick();
                  setDuplicatesOnly(e.target.checked);
                }}
              />
              <span>Duplicates only</span>
            </label>

            <button
              type="button"
              className={styles.secondaryActionBtn}
              disabled={filteredItems.length === 0 || isDeleting}
              aria-pressed={allFilteredSelected}
              onClick={handleToggleSelectAll}
            >
              {allFilteredSelected ? 'Deselect all' : `Select all (${filteredItems.length})`}
            </button>

            <button
              type="button"
              className={styles.secondaryActionBtn}
              disabled={duplicateMeta.extraCopiesTotal === 0 || isDeleting}
              onClick={handleSelectExtraCopies}
            >
              Select extra copies (keep 1)
            </button>
          </div>
        </div>

        {/* Search & Faceted Filters */}
        <div className={styles.collectionFilters}>
          <input
            type="search"
            className={styles.filterInput}
            aria-label="Search collection by player name"
            placeholder="Search player, pos, or source…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />

          <select
            className={styles.filterSelect}
            aria-label="Filter by event"
            value={eventFilter}
            onChange={(e) => setEventFilter(e.target.value)}
          >
            <option value="ALL">All Events</option>
            {filterOptions.events.map((evt) => (
              <option key={evt} value={evt}>{evt}</option>
            ))}
          </select>

          <select
            className={styles.filterSelect}
            aria-label="Filter by exact card source"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
          >
            <option value="ALL">All Sources</option>
            {filterOptions.sources.map((src) => (
              <option key={src} value={src}>{src}</option>
            ))}
          </select>

          <select
            className={styles.filterSelect}
            aria-label="Filter by pool"
            value={poolFilter}
            onChange={(e) => setPoolFilter(e.target.value)}
          >
            {POOL_OPTIONS.map((opt) => (
              <option key={opt.key} value={opt.key}>{opt.label}</option>
            ))}
          </select>

          <select
            className={styles.filterSelect}
            aria-label="Filter by position"
            value={positionFilter}
            onChange={(e) => setPositionFilter(e.target.value)}
          >
            <option value="ALL">All Positions</option>
            {filterOptions.positions.map((pos) => (
              <option key={pos} value={pos}>{pos}</option>
            ))}
          </select>

          <div className={styles.ovrRangeGroup}>
            <input
              type="number"
              inputMode="numeric"
              min="40"
              max="150"
              className={styles.ovrInput}
              aria-label="Minimum OVR"
              placeholder="Min OVR"
              value={ovrMin}
              onChange={(e) => setOvrMin(e.target.value)}
            />
            <span className={styles.ovrDash} aria-hidden="true">–</span>
            <input
              type="number"
              inputMode="numeric"
              min="40"
              max="150"
              className={styles.ovrInput}
              aria-label="Maximum OVR"
              placeholder="Max OVR"
              value={ovrMax}
              onChange={(e) => setOvrMax(e.target.value)}
            />
          </div>

          <select
            className={styles.filterSelect}
            aria-label="Filter by tradability"
            value={tradableFilter}
            onChange={(e) => setTradableFilter(e.target.value)}
          >
            <option value="ALL">Tradable &amp; Untradable</option>
            <option value="tradable">Tradable only</option>
            <option value="untradable">Untradable only</option>
          </select>

          {hasActiveFilters ? (
            <button
              type="button"
              className={styles.ghostBtn}
              onClick={resetFilters}
            >
              Reset filters
            </button>
          ) : null}
        </div>
      </div>

      {actionMessage ? (
        <div className={styles.inlineInfoNote} role="status">{actionMessage}</div>
      ) : null}

      {actionError ? (
        <div className={styles.openError} role="alert">{actionError}</div>
      ) : null}

      {/* Multi-Select Batch Action Bar */}
      {selectedItems.length > 0 ? (
        <div className={styles.selectionBar} role="region" aria-label="Selected card actions">
          <div className={styles.selectionSummary}>
            <strong>{selectedItems.length} selected</strong>
            {selectedExchangeableCount < selectedItems.length ? (
              <span className={styles.selectionHint}>
                ({selectedExchangeableCount} exchange-eligible)
              </span>
            ) : null}
          </div>
          <div className={styles.selectionActions}>
            <button
              type="button"
              className={styles.secondaryActionBtn}
              disabled={selectedExchangeableCount === 0 || isDeleting}
              onClick={handleSendSelectedToExchange}
            >
              Send to Exchange
            </button>
            <button
              type="button"
              className={styles.dangerBtn}
              disabled={isDeleting || authLoading}
              onClick={() => executeDelete(selectedItems)}
            >
              {isDeleting ? 'Removing…' : `Remove selected (${selectedItems.length})`}
            </button>
            <button
              type="button"
              className={styles.ghostBtn}
              disabled={isDeleting}
              onClick={() => setSelectedIds(new Set())}
            >
              Clear
            </button>
          </div>
        </div>
      ) : null}

      {/* Collection Card Grid */}
      {inventory.length === 0 ? (
        <div className={styles.emptyBox}>
          <p className={styles.emptyText}>Your collection is empty. Open a draft pack or Extra Time pick to pull players.</p>
          {typeof onGoToDrafts === 'function' ? (
            <button type="button" className={styles.retryBtn} onClick={onGoToDrafts}>
              Go to Drafts
            </button>
          ) : null}
        </div>
      ) : filteredItems.length === 0 ? (
        <div className={styles.emptyBox}>
          <p className={styles.emptyText}>No cards match your current filters.</p>
          <button type="button" className={styles.retryBtn} onClick={resetFilters}>
            Reset filters
          </button>
        </div>
      ) : (
        <>
          <div className={styles.resultsMeta}>
            Showing {filteredItems.length} of {inventory.length} card{inventory.length === 1 ? '' : 's'}
          </div>
          <div className={styles.collectionGrid}>
            {filteredItems.map((item) => {
              const id = String(item.id);
              const pid = String(item.playerId || '');
              const dupCount = duplicateMeta.counts.get(pid) || 1;
              const isDuplicate = dupCount > 1;
              const isSelected = selectedIds.has(id);
              const name = getItemName(item);
              const pos = getItemPosition(item) || '—';
              const poolDisplay = getPoolDisplay(item.pool);
              const sourceLabel = getItemSourceLabel(item);
              const relativeTime = formatRelativeTime(item.createdAt, clientNowMs);
              const exactTimeTitle = item.createdAt ? String(item.createdAt).slice(0, 19).replace('T', ' ') + ' UTC' : '';

              return (
                <article
                  key={id}
                  className={`${styles.collectionCard} ${isDuplicate ? styles.collectionCardDup : ''} ${
                    isSelected ? styles.collectionCardSelected : ''
                  }`}
                >
                  <div className={styles.collectionCardTop}>
                    <label className={styles.cardSelectLabel}>
                      <input
                        type="checkbox"
                        className={styles.cardCheckboxInput}
                        checked={isSelected}
                        disabled={isDeleting}
                        aria-label={`Select ${name}, ${item.ovr} OVR ${pos}${isDuplicate ? `, copy of ${dupCount}` : ''}`}
                        onChange={() => toggleSelectId(id)}
                      />
                      <span className={`${styles.poolMiniTag} ${poolDisplay.className}`}>
                        {poolDisplay.label}
                      </span>
                    </label>
                    {isDuplicate ? (
                      <span
                        className={styles.dupCountBadge}
                        aria-label={`${dupCount} copies owned`}
                        title={`You own ${dupCount} copies of ${name}`}
                      >
                        ×{dupCount}
                      </span>
                    ) : null}
                  </div>

                  <div className={styles.collectionCardArt}>
                    <PackCardArt
                      snapshot={getItemSnapshot(item)}
                      size="md"
                      poolLabel=""
                      showUntradable
                    />
                  </div>

                  <div className={styles.collectionCardBody}>
                    <h3 className={styles.collectionCardName} title={name}>{name}</h3>
                    <div className={styles.collectionCardMeta}>
                      <strong>{item.ovr} OVR</strong>
                      <span>· {pos}</span>
                      <span>· {item.isTradable ? 'Tradable' : 'Untradable'}</span>
                    </div>

                    <div className={styles.cardSourceBadge} title={`Source: ${sourceLabel}`}>
                      {sourceLabel}
                    </div>

                    <div className={styles.collectionTimestamp} title={exactTimeTitle}>
                      {relativeTime}
                    </div>
                  </div>

                  <div className={styles.collectionCardFooter}>
                    {typeof renderCardActions === 'function' ? (
                      <div className={styles.injectedCardActions}>
                        {renderCardActions(item)}
                      </div>
                    ) : null}

                    <button
                      type="button"
                      className={styles.cardRemoveBtn}
                      disabled={isDeleting || authLoading}
                      aria-label={`Remove ${name} (${item.ovr} OVR)`}
                      onClick={() => executeDelete([item])}
                    >
                      Remove
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}

      {/* 10-Second Undo Toast */}
      {undoToast ? (
        <div
          className={styles.undoToast}
          role="status"
          aria-live="polite"
        >
          <span className={styles.undoToastText}>
            Removed {undoToast.items.length === 1
              ? undoToast.items[0].name
              : `${undoToast.items.length} cards`}{' '}
            · Undo in <strong className={styles.undoCountdown}>{undoToast.remainingSeconds}s</strong>
          </span>
          <div className={styles.undoToastActions}>
            <button
              type="button"
              className={styles.undoBtn}
              disabled={isRestoring}
              onClick={handleUndo}
            >
              {isRestoring ? 'Restoring…' : 'Undo'}
            </button>
            <button
              type="button"
              className={styles.undoDismissBtn}
              aria-label="Dismiss undo notification"
              disabled={isRestoring}
              onClick={() => {
                clearUndoTimer();
                setUndoToast(null);
              }}
            >
              ×
            </button>
          </div>
        </div>
      ) : null}

      {/* Post-Undo / Error Status Toast */}
      {!undoToast && statusToast ? (
        <div
          className={`${styles.undoToast} ${
            statusToast.kind === 'error' ? styles.toastError : styles.toastSuccess
          }`}
          role={statusToast.kind === 'error' ? 'alert' : 'status'}
          aria-live={statusToast.kind === 'error' ? 'assertive' : 'polite'}
        >
          <span className={styles.undoToastText}>{statusToast.text}</span>
          <button
            type="button"
            className={styles.undoDismissBtn}
            aria-label="Dismiss notification"
            onClick={() => {
              clearStatusTimer();
              setStatusToast(null);
            }}
          >
            ×
          </button>
        </div>
      ) : null}
    </section>
  );
}
