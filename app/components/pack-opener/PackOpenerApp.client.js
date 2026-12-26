'use client';

import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  MAX_INVENTORY_ITEMS,
  MAX_VOUCHERS
} from '../../../src/lib/pack-opener/constants.mjs';
import { AuthContext } from '../auth/AuthContext.client';
import {
  createIdempotencyKey,
  fetchExtraTimePools,
  fetchPackEventBySlug,
  fetchPackEvents,
  fetchPackOpenerState,
  openDraftPacksRequest
} from './api-client';
import { createPackAudioManager } from './audio';
import CardActionLinks from './CardActionLinks';
import CollectionTab from './CollectionTab.client';
import DraftsTab from './DraftsTab.client';
import ExchangePanel from './ExchangePanel.client';
import ExtraTimeTab from './ExtraTimeTab.client';
import GuestImportBanner from './GuestImportBanner.client';
import {
  guestOpenDraftPacks,
  loadGuestState,
  syncGuestReceiptWithServer
} from './guest-store';
import LuckStatsTab from './LuckStatsTab.client';
import { CollectionIcon } from './PackCardArt';
import PackOpenerHud from './PackOpenerHud.client';
import PackRevealModal from './PackRevealModal.client';
import SharePullModal from './SharePullModal.client';
import styles from './PackOpener.module.css';

const ANIMATIONS_STORAGE_KEY = 'zenith_pack_opener_animations';
const HAPTICS_STORAGE_KEY = 'zenith_pack_opener_haptics';

const MAIN_TABS = [
  { key: 'drafts', label: 'Drafts', shortLabel: 'Drafts' },
  { key: 'extra-time', label: 'Extra Time', shortLabel: 'Extra Time' },
  { key: 'collection', label: 'My Collection', shortLabel: 'Collection', hasIcon: true },
  { key: 'luck-stats', label: 'Luck Stats', shortLabel: 'Stats' }
];

function createEmptyWallet() {
  return {
    vouchersRemaining: 250,
    maxVouchers: MAX_VOUCHERS,
    dailyGrant: 70,
    top50UsedToday: 0,
    top100UsedToday: 0,
    nextGrantAtUtc: null
  };
}

function createEmptyStats() {
  return {
    totalPulls: 0,
    totalVouchersSpent: 0,
    top50Openings: 0,
    top100Openings: 0,
    poolAHits: 0,
    poolBHits: 0,
    poolCHits: 0,
    totalDuplicatesReceived: 0,
    bestOvr: 0,
    bestOvrSnapshot: null,
    rarestBaseOddsPpm: null,
    rarestPullSnapshot: null,
    best10xScore: null,
    best10xOpening: null,
    sumPullsToA: 0,
    aCyclesCompleted: 0,
    avgPullsToA: null
  };
}

function readBoolPref(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // Ignore storage access errors in private browsing.
  }
  return fallback;
}

function writeBoolPref(key, value) {
  try {
    window.localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // Ignore storage access errors in private browsing.
  }
}

export default function PackOpenerApp({
  initialEventsByView = { latest: [], upcoming: [], old: [] },
  initialSelectedDetail = null,
  initialExtraTimePools = [],
  initialServerNowUtc = null,
  initialNextGrantAtUtc = null,
  hasH1Override = false,
  renderCardActions = null
}) {
  const { authenticated, loading: authLoading } = useContext(AuthContext);

  const [activeTab, setActiveTab] = useState('drafts');
  const [eventsByView, setEventsByView] = useState(() => ({
    latest: Array.isArray(initialEventsByView?.latest) ? initialEventsByView.latest : [],
    upcoming: Array.isArray(initialEventsByView?.upcoming) ? initialEventsByView.upcoming : [],
    old: Array.isArray(initialEventsByView?.old) ? initialEventsByView.old : []
  }));
  const [selectedView, setSelectedView] = useState(() => {
    if (Array.isArray(initialEventsByView?.latest) && initialEventsByView.latest.length > 0) return 'latest';
    if (Array.isArray(initialEventsByView?.upcoming) && initialEventsByView.upcoming.length > 0) return 'upcoming';
    if (Array.isArray(initialEventsByView?.old) && initialEventsByView.old.length > 0) return 'old';
    return 'latest';
  });
  const [selectedSlug, setSelectedSlug] = useState(() => {
    if (initialSelectedDetail?.event?.slug) return initialSelectedDetail.event.slug;
    const list = initialEventsByView?.latest || initialEventsByView?.upcoming || initialEventsByView?.old || [];
    return list[0]?.slug || '';
  });

  const [detailCache, setDetailCache] = useState(() => {
    const slug = initialSelectedDetail?.event?.slug;
    return slug ? { [slug]: initialSelectedDetail } : {};
  });
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [detailRetryTick, setDetailRetryTick] = useState(0);

  const [wallet, setWallet] = useState(createEmptyWallet);
  const [stats, setStats] = useState(createEmptyStats);
  const [pityByGroup, setPityByGroup] = useState({});
  const [inventory, setInventory] = useState([]);
  const [pendingPicks, setPendingPicks] = useState([]);
  const [activeInventoryCount, setActiveInventoryCount] = useState(0);
  const [maxInventoryItems, setMaxInventoryItems] = useState(MAX_INVENTORY_ITEMS);
  const [serverNowUtc, setServerNowUtc] = useState(initialServerNowUtc);
  const [nextGrantAtUtc, setNextGrantAtUtc] = useState(initialNextGrantAtUtc);
  const [serverOffsetMs, setServerOffsetMs] = useState(0);

  const [soundMuted, setSoundMuted] = useState(false);
  const [animationsEnabled, setAnimationsEnabled] = useState(false);
  const [hapticsEnabled, setHapticsEnabled] = useState(true);

  const [isOpening, setIsOpening] = useState(false);
  const [openError, setOpenError] = useState('');
  const [lastOpenResult, setLastOpenResult] = useState(null);
  const [authStateLoaded, setAuthStateLoaded] = useState(false);
  const [exchangeHandoff, setExchangeHandoff] = useState(null);
  const [shareCard, setShareCard] = useState(null);

  const [extraTimePools, setExtraTimePools] = useState(() => (
    Array.isArray(initialExtraTimePools) ? initialExtraTimePools : []
  ));
  const [extraTimeLoading, setExtraTimeLoading] = useState(false);
  const [extraTimeError, setExtraTimeError] = useState('');
  const [extraTimeRetryTick, setExtraTimeRetryTick] = useState(0);

  const audioRef = useRef(null);
  const [audioManager, setAudioManager] = useState(null);
  const isOpeningRef = useRef(false);
  const openIdemKeyRef = useRef({ signature: '', key: null });
  const detailCacheRef = useRef(detailCache);
  detailCacheRef.current = detailCache;
  const detailPromisesRef = useRef(new Map());

  // Initialize audio manager & reduced-motion-safe preferences once on mount.
  useEffect(() => {
    const manager = createPackAudioManager();
    audioRef.current = manager;
    setAudioManager(manager);
    setSoundMuted(manager.isMuted());

    const prefersReduced = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setAnimationsEnabled(readBoolPref(ANIMATIONS_STORAGE_KEY, !prefersReduced));
    setHapticsEnabled(readBoolPref(HAPTICS_STORAGE_KEY, true));

    return () => {
      manager.stopAll();
      audioRef.current = null;
      setAudioManager(null);
    };
  }, []);

  useEffect(() => {
    if (initialServerNowUtc) {
      const serverMs = Date.parse(String(initialServerNowUtc));
      if (Number.isFinite(serverMs)) {
        setServerOffsetMs(serverMs - Date.now());
      }
    }
  }, [initialServerNowUtc]);

  const unlockAudio = useCallback(() => {
    audioRef.current?.unlock();
  }, []);

  const playMenuClick = useCallback(() => {
    audioRef.current?.unlock();
    audioRef.current?.play('menuClick');
  }, []);

  const applyPlayerState = useCallback((data, { syncServerClock = true } = {}) => {
    if (!data || typeof data !== 'object') return;
    if (data.wallet) setWallet(data.wallet);
    if (data.stats) setStats(data.stats);
    if (data.pityByGroup && typeof data.pityByGroup === 'object') {
      setPityByGroup(data.pityByGroup);
    }
    if (Array.isArray(data.inventory)) {
      setInventory(data.inventory);
    }
    if (Array.isArray(data.pendingPicks)) {
      setPendingPicks(data.pendingPicks);
    }
    if (Number.isFinite(Number(data.activeInventoryCount))) {
      setActiveInventoryCount(Number(data.activeInventoryCount));
    } else if (Array.isArray(data.inventory)) {
      setActiveInventoryCount(data.inventory.length);
    }
    if (Number.isFinite(Number(data.maxInventoryItems))) {
      setMaxInventoryItems(Number(data.maxInventoryItems));
    }
    if (syncServerClock) {
      if (data.serverNowUtc) {
        setServerNowUtc(data.serverNowUtc);
        const parsed = Date.parse(String(data.serverNowUtc));
        if (Number.isFinite(parsed)) {
          setServerOffsetMs(parsed - Date.now());
        }
      }
      if (data.nextGrantAtUtc) {
        setNextGrantAtUtc(data.nextGrantAtUtc);
      }
    }
  }, []);

  const applyServerClock = useCallback((data) => {
    if (!data || typeof data !== 'object') return;
    if (data.serverNowUtc) {
      setServerNowUtc(data.serverNowUtc);
      const parsed = Date.parse(String(data.serverNowUtc));
      if (Number.isFinite(parsed)) {
        setServerOffsetMs(parsed - Date.now());
      }
    }
    if (data.nextGrantAtUtc) {
      setNextGrantAtUtc(data.nextGrantAtUtc);
    }
  }, []);

  const refreshPlayerState = useCallback(async () => {
    if (authenticated) {
      const res = await fetchPackOpenerState();
      if (res.ok && res.data) {
        applyPlayerState(res.data);
        setAuthStateLoaded(true);
      }
      return;
    }

    setAuthStateLoaded(false);
    const guestState = loadGuestState();
    applyPlayerState(guestState, { syncServerClock: false });
    const syncRes = await syncGuestReceiptWithServer({
      vouchersRemaining: guestState.wallet?.vouchersRemaining
    });
    if (syncRes.ok) {
      applyPlayerState(loadGuestState(), { syncServerClock: false });
      applyServerClock(syncRes.data);
    }
  }, [applyPlayerState, applyServerClock, authenticated]);

  // Wait for auth check so signed-in sessions hydrate from DB rather than guest storage.
  useEffect(() => {
    if (authLoading) return undefined;
    let active = true;

    const load = async () => {
      if (authenticated) {
        setAuthStateLoaded(false);
        const res = await fetchPackOpenerState();
        if (active && res.ok && res.data) {
          applyPlayerState(res.data);
          setAuthStateLoaded(true);
        }
        return;
      }

      if (active) setAuthStateLoaded(false);
      const guestState = loadGuestState();
      if (active) applyPlayerState(guestState, { syncServerClock: false });

      const syncRes = await syncGuestReceiptWithServer({
        vouchersRemaining: guestState.wallet?.vouchersRemaining
      });
      if (active && syncRes.ok) {
        applyPlayerState(loadGuestState(), { syncServerClock: false });
        applyServerClock(syncRes.data);
      }
    };

    load();
    return () => {
      active = false;
    };
  }, [applyPlayerState, applyServerClock, authLoading, authenticated]);

  // Client fallback refresh when SSR rendered empty lists (e.g. build without DB connectivity).
  useEffect(() => {
    const totalInitial =
      (initialEventsByView?.latest?.length || 0)
      + (initialEventsByView?.upcoming?.length || 0)
      + (initialEventsByView?.old?.length || 0);
    if (totalInitial > 0) return undefined;

    const controller = new AbortController();
    Promise.all([
      fetchPackEvents({ view: 'latest', signal: controller.signal }),
      fetchPackEvents({ view: 'upcoming', signal: controller.signal }),
      fetchPackEvents({ view: 'old', signal: controller.signal })
    ]).then(([latestRes, upcomingRes, oldRes]) => {
      if (controller.signal.aborted) return;
      const nextMap = {
        latest: latestRes.ok ? (latestRes.data?.events || []) : [],
        upcoming: upcomingRes.ok ? (upcomingRes.data?.events || []) : [],
        old: oldRes.ok ? (oldRes.data?.events || []) : []
      };
      setEventsByView(nextMap);
      if (latestRes.ok && latestRes.data) {
        applyServerClock(latestRes.data);
      }
      if (nextMap.latest.length > 0) {
        setSelectedView('latest');
        setSelectedSlug((prev) => prev || nextMap.latest[0].slug);
      } else if (nextMap.upcoming.length > 0) {
        setSelectedView('upcoming');
        setSelectedSlug((prev) => prev || nextMap.upcoming[0].slug);
      } else if (nextMap.old.length > 0) {
        setSelectedView('old');
        setSelectedSlug((prev) => prev || nextMap.old[0].slug);
      }
    });

    return () => controller.abort();
  }, [applyServerClock, initialEventsByView]);

  // Client fallback refresh for Extra Time pools when SSR returned empty.
  useEffect(() => {
    const hasInitialPools = Array.isArray(initialExtraTimePools) && initialExtraTimePools.length > 0;
    if (hasInitialPools && extraTimeRetryTick === 0) return undefined;

    const controller = new AbortController();
    setExtraTimeLoading(true);
    setExtraTimeError('');

    fetchExtraTimePools({ signal: controller.signal }).then((res) => {
      if (controller.signal.aborted) return;
      setExtraTimeLoading(false);
      if (res.ok && res.data) {
        setExtraTimePools(Array.isArray(res.data.pools) ? res.data.pools : []);
        applyServerClock(res.data);
      } else {
        setExtraTimeError(res.error || 'Failed to load Extra Time pools.');
      }
    });

    return () => controller.abort();
  }, [applyServerClock, extraTimeRetryTick, initialExtraTimePools]);

  // Fetch event detail when selectedSlug changes and isn't already cached.
  useEffect(() => {
    if (!selectedSlug) return undefined;
    if (detailCacheRef.current[selectedSlug]) {
      setDetailError('');
      setDetailLoading(false);
      return undefined;
    }

    const controller = new AbortController();
    setDetailLoading(true);
    setDetailError('');

    fetchPackEventBySlug(selectedSlug, { signal: controller.signal }).then((res) => {
      if (controller.signal.aborted) return;
      setDetailLoading(false);
      if (res.ok && res.data) {
        setDetailCache((prev) => ({ ...prev, [selectedSlug]: res.data }));
      } else {
        setDetailError(res.error || 'Failed to load draft pool details.');
      }
    });

    return () => controller.abort();
  }, [selectedSlug, detailRetryTick]);

  const handleSelectView = useCallback((viewKey) => {
    setSelectedView(viewKey);
    setOpenError('');
    const list = eventsByView[viewKey] || [];
    if (list.length > 0) {
      setSelectedSlug(list[0].slug);
    } else {
      setSelectedSlug('');
    }
  }, [eventsByView]);

  const handleSelectEvent = useCallback((slug) => {
    setSelectedSlug(slug);
    setOpenError('');
  }, []);

  const handleToggleSound = useCallback(() => {
    const manager = audioRef.current;
    if (!manager) return;
    manager.unlock();
    const nextMuted = manager.setMuted(!manager.isMuted());
    setSoundMuted(nextMuted);
    if (!nextMuted) {
      manager.play('menuClick');
    }
  }, []);

  const handleToggleAnimations = useCallback(() => {
    setAnimationsEnabled((prev) => {
      const next = !prev;
      writeBoolPref(ANIMATIONS_STORAGE_KEY, next);
      return next;
    });
  }, []);

  const handleToggleHaptics = useCallback(() => {
    setHapticsEnabled((prev) => {
      const next = !prev;
      writeBoolPref(HAPTICS_STORAGE_KEY, next);
      return next;
    });
  }, []);

  const handleOpenPacks = useCallback(async (event, count) => {
    if (!event || isOpeningRef.current || authLoading) return;
    isOpeningRef.current = true;
    setIsOpening(true);
    setOpenError('');

    const requestSignature = `${event.id}:${count}`;

    try {
      audioRef.current?.unlock();
      if (authenticated) {
        if (openIdemKeyRef.current.signature !== requestSignature || !openIdemKeyRef.current.key) {
          openIdemKeyRef.current = {
            signature: requestSignature,
            key: createIdempotencyKey()
          };
        }
        const res = await openDraftPacksRequest({
          eventId: event.id,
          count,
          idempotencyKey: openIdemKeyRef.current.key
        });
        const retryable = !res.ok && (
          res.code === 'NETWORK_ERROR'
          || res.code === 'ABORTED'
          || res.status === 0
          || Number(res.status) >= 500
        );
        if (res.ok || !retryable) {
          openIdemKeyRef.current = { signature: '', key: null };
        }
        if (!res.ok) {
          setOpenError(res.error || 'Unable to open packs right now.');
          return;
        }
        const data = res.data;
        if (data?.wallet) setWallet(data.wallet);
        if (data?.stats) setStats(data.stats);
        if (data?.nextPity?.pityGroupId) {
          setPityByGroup((prev) => ({ ...prev, [data.nextPity.pityGroupId]: data.nextPity }));
        }
        if (Array.isArray(data?.inventoryItems)) {
          setInventory((prev) => [...data.inventoryItems.slice().reverse(), ...prev]);
        }
        if (Number.isFinite(Number(data?.activeInventoryCount))) {
          setActiveInventoryCount(Number(data.activeInventoryCount));
        }
        applyServerClock(data);
        setLastOpenResult(data);
        if (hapticsEnabled && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(data?.pulls?.some((p) => p.pool === 'A') ? [30, 40, 30] : 18);
        }
      } else {
        const detail = detailCacheRef.current[event.slug];
        const res = guestOpenDraftPacks({
          event,
          revision: detail?.revision || event.activeRevision,
          players: detail?.players || [],
          count
        });
        if (!res.ok) {
          setOpenError(res.error || 'Unable to open packs right now.');
          return;
        }
        const data = res.data;
        if (data?.wallet) setWallet(data.wallet);
        if (data?.stats) setStats(data.stats);
        if (data?.nextPity?.pityGroupId) {
          setPityByGroup((prev) => ({ ...prev, [data.nextPity.pityGroupId]: data.nextPity }));
        }
        if (Array.isArray(data?.inventoryItems)) {
          setInventory((prev) => [...data.inventoryItems.slice().reverse(), ...prev]);
        }
        if (Number.isFinite(Number(data?.activeInventoryCount))) {
          setActiveInventoryCount(Number(data.activeInventoryCount));
        }
        applyServerClock(data);
        setLastOpenResult(data);
        if (hapticsEnabled && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(data?.pulls?.some((p) => p.pool === 'A') ? [30, 40, 30] : 18);
        }
        syncGuestReceiptWithServer({
          vouchersRemaining: data?.wallet?.vouchersRemaining
        });
      }
    } finally {
      isOpeningRef.current = false;
      setIsOpening(false);
    }
  }, [applyServerClock, authLoading, authenticated, hapticsEnabled]);

  const handleExtraTimeOpenSuccess = useCallback((data) => {
    if (!data || typeof data !== 'object') return;
    if (data.wallet) setWallet(data.wallet);
    if (data.stats) setStats(data.stats);
    if (data.pendingPick?.id) {
      setPendingPicks((prev) => {
        if (prev.some((p) => String(p.id) === String(data.pendingPick.id))) {
          return prev;
        }
        return [...prev, data.pendingPick];
      });
    }
    applyServerClock(data);
    if (!authenticated) {
      syncGuestReceiptWithServer({
        vouchersRemaining: data?.wallet?.vouchersRemaining
      });
    }
  }, [applyServerClock, authenticated]);

  const handleExtraTimeClaimSuccess = useCallback((data) => {
    if (!data || typeof data !== 'object') return;
    if (data.wallet) setWallet(data.wallet);
    if (data.stats) setStats(data.stats);
    const claimedId = data.claimedPickId || data.claimedPick?.id;
    if (claimedId) {
      setPendingPicks((prev) => prev.filter((p) => String(p.id) !== String(claimedId)));
    }
    if (data.inventoryItem?.id) {
      setInventory((prev) => {
        if (prev.some((item) => String(item.id) === String(data.inventoryItem.id))) {
          return prev;
        }
        return [data.inventoryItem, ...prev];
      });
    }
    if (Number.isFinite(Number(data.activeInventoryCount))) {
      setActiveInventoryCount(Number(data.activeInventoryCount));
    }
    applyServerClock(data);
    if (!authenticated) {
      syncGuestReceiptWithServer({
        vouchersRemaining: data?.wallet?.vouchersRemaining
      });
    }
  }, [applyServerClock, authenticated]);

  const handleEnsureEventDetail = useCallback(async (slug) => {
    const safeSlug = String(slug || '').trim();
    if (!safeSlug) return null;
    if (detailCacheRef.current[safeSlug]) {
      return detailCacheRef.current[safeSlug];
    }
    if (detailPromisesRef.current.has(safeSlug)) {
      return detailPromisesRef.current.get(safeSlug);
    }
    const promise = fetchPackEventBySlug(safeSlug).then((res) => {
      detailPromisesRef.current.delete(safeSlug);
      if (res.ok && res.data) {
        setDetailCache((prev) => ({ ...prev, [safeSlug]: res.data }));
        return res.data;
      }
      return null;
    }).catch(() => {
      detailPromisesRef.current.delete(safeSlug);
      return null;
    });
    detailPromisesRef.current.set(safeSlug, promise);
    return promise;
  }, []);

  const handleDeleteInventorySuccess = useCallback((data) => {
    if (!data || typeof data !== 'object') return;
    const deletedSet = new Set(
      (Array.isArray(data.deletedIds) ? data.deletedIds : []).map((id) => String(id))
    );
    if (deletedSet.size > 0) {
      setInventory((prev) => prev.filter((item) => !deletedSet.has(String(item.id))));
    }
    if (Number.isFinite(Number(data.activeInventoryCount))) {
      setActiveInventoryCount(Number(data.activeInventoryCount));
    }
    if (Number.isFinite(Number(data.maxInventoryItems))) {
      setMaxInventoryItems(Number(data.maxInventoryItems));
    }
  }, []);

  const handleRestoreInventorySuccess = useCallback((data) => {
    if (!data || typeof data !== 'object') return;
    if (data.item?.id) {
      setInventory((prev) => {
        if (prev.some((existing) => String(existing.id) === String(data.item.id))) {
          return prev;
        }
        const merged = [data.item, ...prev];
        merged.sort((a, b) => {
          const tDiff = (Date.parse(String(b?.createdAt || '')) || 0) - (Date.parse(String(a?.createdAt || '')) || 0);
          if (tDiff !== 0) return tDiff;
          return String(a?.id || '').localeCompare(String(b?.id || ''));
        });
        return merged;
      });
    }
    if (Number.isFinite(Number(data.activeInventoryCount))) {
      setActiveInventoryCount(Number(data.activeInventoryCount));
    }
    if (Number.isFinite(Number(data.maxInventoryItems))) {
      setMaxInventoryItems(Number(data.maxInventoryItems));
    }
  }, []);

  const handleExchangeSuccess = useCallback((data) => {
    if (!data || typeof data !== 'object') return;
    // Exchanges spend 0 vouchers and must never alter pityByGroup.
    if (data.wallet) setWallet(data.wallet);
    if (data.stats) setStats(data.stats);
    const consumedSet = new Set(
      (Array.isArray(data.consumedItemIds) ? data.consumedItemIds : []).map((id) => String(id))
    );
    setInventory((prev) => {
      const remaining = consumedSet.size > 0
        ? prev.filter((item) => !consumedSet.has(String(item.id)))
        : prev;
      if (data.rewardItem?.id && !remaining.some((item) => String(item.id) === String(data.rewardItem.id))) {
        return [data.rewardItem, ...remaining];
      }
      return remaining;
    });
    if (Number.isFinite(Number(data.activeInventoryCount))) {
      setActiveInventoryCount(Number(data.activeInventoryCount));
    }
    if (Number.isFinite(Number(data.maxInventoryItems))) {
      setMaxInventoryItems(Number(data.maxInventoryItems));
    }
    applyServerClock(data);
    if (!authenticated) {
      syncGuestReceiptWithServer({
        vouchersRemaining: data?.wallet?.vouchersRemaining
      });
    }
  }, [applyServerClock, authenticated]);

  const handleSendToExchange = useCallback((items) => {
    if (!Array.isArray(items) || items.length === 0) return;
    setExchangeHandoff({ nonce: Date.now(), items });
    setActiveTab('extra-time');
  }, []);

  const handleClearExchangeHandoff = useCallback(() => {
    setExchangeHandoff(null);
  }, []);

  const handleOpenShare = useCallback((card) => {
    if (!card || typeof card !== 'object') return;
    setShareCard(card);
  }, []);

  const defaultRenderCardActions = useCallback((card) => (
    <CardActionLinks
      card={card}
      onShare={handleOpenShare}
      onMenuClick={playMenuClick}
      compact
    />
  ), [handleOpenShare, playMenuClick]);

  const effectiveRenderCardActions = typeof renderCardActions === 'function'
    ? renderCardActions
    : defaultRenderCardActions;

  const handleGuestImportSuccess = useCallback(async (data) => {
    if (data && typeof data === 'object') {
      applyPlayerState(data);
    }
    await refreshPlayerState();
  }, [applyPlayerState, refreshPlayerState]);

  const handleMainTabKeyDown = (event, currentIndex) => {
    let nextIdx = -1;
    if (event.key === 'ArrowRight') nextIdx = (currentIndex + 1) % MAIN_TABS.length;
    else if (event.key === 'ArrowLeft') nextIdx = (currentIndex - 1 + MAIN_TABS.length) % MAIN_TABS.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = MAIN_TABS.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      playMenuClick();
      const nextKey = MAIN_TABS[nextIdx].key;
      setActiveTab(nextKey);
      document.getElementById(`pack-tab-${nextKey}`)?.focus();
    }
  };

  const selectedDetail = selectedSlug ? detailCache[selectedSlug] || null : null;
  const HeadingTag = hasH1Override ? 'h2' : 'h1';

  return (
    <div
      className={styles.shell}
      onPointerDown={unlockAudio}
      onKeyDown={unlockAudio}
    >
      <div className={styles.pageHeader}>
        <div className={styles.titleGroup}>
          <HeadingTag className={styles.pageTitle}>
            <span className={styles.titleFull}>FC Mobile Pack Opener &amp; Draft Simulator</span>
            <span className={styles.titleShort}>Pack Opener</span>
          </HeadingTag>
        </div>
        <span
          className={styles.modeBadge}
          title={authenticated ? 'Synced to your ZenithFCM account' : 'Guest mode · Saved locally in this browser'}
        >
          <span className={authenticated ? styles.modeDotSynced : styles.modeDotGuest} aria-hidden="true" />
          {authenticated ? 'Synced' : 'Guest'}
        </span>
      </div>

      <PackOpenerHud
        wallet={wallet}
        activeInventoryCount={activeInventoryCount}
        maxInventoryItems={maxInventoryItems}
        soundMuted={soundMuted}
        animationsEnabled={animationsEnabled}
        hapticsEnabled={hapticsEnabled}
        onToggleSound={handleToggleSound}
        onToggleAnimations={handleToggleAnimations}
        onToggleHaptics={handleToggleHaptics}
        onOpenCollection={() => setActiveTab('collection')}
        onMenuClick={playMenuClick}
        serverOffsetMs={serverOffsetMs}
        nextGrantAtUtc={nextGrantAtUtc}
        onUtcRollover={refreshPlayerState}
      />

      {/* Desktop top tabs / Mobile fixed bottom bar */}
      <div
        role="tablist"
        aria-label="Pack opener sections"
        className={styles.tabBar}
      >
        {MAIN_TABS.map((tab, idx) => {
          const isSelected = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              id={`pack-tab-${tab.key}`}
              type="button"
              role="tab"
              aria-selected={isSelected}
              tabIndex={isSelected ? 0 : -1}
              className={styles.tabBtn}
              onKeyDown={(e) => handleMainTabKeyDown(e, idx)}
              onClick={() => {
                playMenuClick();
                setActiveTab(tab.key);
              }}
            >
              {tab.hasIcon ? <CollectionIcon size={16} /> : null}
              <span className={styles.tabLabelFull}>{tab.label}</span>
              <span className={styles.tabLabelShort}>{tab.shortLabel}</span>
              {tab.key === 'collection' ? (
                <span className={styles.tabBadge}>{activeInventoryCount}</span>
              ) : null}
              {tab.key === 'extra-time' && pendingPicks.length > 0 ? (
                <span
                  className={`${styles.tabBadge} ${styles.tabBadgeAlert}`}
                  aria-label={`${pendingPicks.length} unclaimed pick${pendingPicks.length === 1 ? '' : 's'}`}
                >
                  {pendingPicks.length}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* One-time guest-to-account import banner right below HUD/tabs */}
      <GuestImportBanner
        authenticated={authenticated}
        serverStateLoaded={authStateLoaded}
        wallet={wallet}
        stats={stats}
        onImportSuccess={handleGuestImportSuccess}
        onMenuClick={playMenuClick}
      />

      {/* Compact persistent banner when paid Extra Time picks await claim */}
      {pendingPicks.length > 0 ? (
        <div
          className={styles.topResumeBanner}
          role="status"
          aria-live="polite"
          aria-label="Unclaimed Extra Time pick reminder"
        >
          <div className={styles.topResumeText}>
            <span className={styles.topResumeBadge}>{pendingPicks.length} Unclaimed</span>
            <span>
              You have {pendingPicks.length} paid Extra Time pick{pendingPicks.length === 1 ? '' : 's'} waiting to claim.
            </span>
          </div>
          <button
            type="button"
            className={styles.topResumeBtn}
            onClick={() => {
              playMenuClick();
              setActiveTab('extra-time');
            }}
          >
            Resume Pick
          </button>
        </div>
      ) : null}

      {/* Tiered pack reveal modal */}
      <PackRevealModal
        key={
          lastOpenResult
            ? `${lastOpenResult.batchId || 'draft'}-${lastOpenResult.pulls?.length || 0}-${lastOpenResult.pulls?.[0]?.inventoryItemId || ''}`
            : 'draft-reveal-closed'
        }
        open={Boolean(lastOpenResult?.pulls?.length)}
        revealKey={
          lastOpenResult
            ? `${lastOpenResult.batchId || 'draft'}-${lastOpenResult.pulls?.length || 0}-${lastOpenResult.pulls?.[0]?.inventoryItemId || ''}`
            : ''
        }
        mode="draft"
        title={lastOpenResult?.event?.name || 'Draft Pack'}
        subtitle={lastOpenResult ? `${lastOpenResult.count}× Draft Opening` : ''}
        pulls={lastOpenResult?.pulls || []}
        soundMuted={soundMuted}
        animationsEnabled={animationsEnabled}
        audioManager={audioManager}
        onToggleSound={handleToggleSound}
        onToggleAnimations={handleToggleAnimations}
        renderCardActions={effectiveRenderCardActions}
        suspended={Boolean(shareCard)}
        onClose={() => setLastOpenResult(null)}
        onMenuClick={playMenuClick}
      />

      {/* Drafts tab */}
      <div
        role="tabpanel"
        aria-labelledby="pack-tab-drafts"
        hidden={activeTab !== 'drafts'}
        className={styles.tabPanel}
      >
        <DraftsTab
          isActive={activeTab === 'drafts'}
          eventsByView={eventsByView}
          selectedView={selectedView}
          onSelectView={handleSelectView}
          selectedSlug={selectedSlug}
          onSelectEvent={handleSelectEvent}
          eventDetail={selectedDetail}
          eventDetailLoading={detailLoading}
          eventDetailError={detailError}
          onRetryDetail={() => setDetailRetryTick((n) => n + 1)}
          pityByGroup={pityByGroup}
          vouchersRemaining={wallet?.vouchersRemaining ?? 0}
          isUnlimitedVouchers={Boolean(wallet?.isUnlimitedVouchers)}
          activeInventoryCount={activeInventoryCount}
          maxInventoryItems={maxInventoryItems}
          isOpening={isOpening}
          openError={openError}
          onOpenPacks={handleOpenPacks}
          onMenuClick={playMenuClick}
          serverNowUtc={serverNowUtc}
          authLoading={authLoading}
          requireDetailLoaded={!authenticated}
        />
      </div>

      {/* Extra Time tab */}
      <div
        role="tabpanel"
        aria-labelledby="pack-tab-extra-time"
        hidden={activeTab !== 'extra-time'}
        className={styles.tabPanel}
      >
        <ExtraTimeTab
          pools={extraTimePools}
          wallet={wallet}
          pendingPicks={pendingPicks}
          activeInventoryCount={activeInventoryCount}
          maxInventoryItems={maxInventoryItems}
          authenticated={authenticated}
          authLoading={authLoading}
          soundMuted={soundMuted}
          animationsEnabled={animationsEnabled}
          hapticsEnabled={hapticsEnabled}
          audioManager={audioManager}
          onToggleSound={handleToggleSound}
          onToggleAnimations={handleToggleAnimations}
          onOpenSuccess={handleExtraTimeOpenSuccess}
          onClaimSuccess={handleExtraTimeClaimSuccess}
          onMenuClick={playMenuClick}
          renderCardActions={effectiveRenderCardActions}
          revealSuspended={Boolean(shareCard)}
          exchangeSlot={(
            <ExchangePanel
              events={eventsByView?.latest || []}
              detailCache={detailCache}
              onEnsureEventDetail={handleEnsureEventDetail}
              inventory={inventory}
              authenticated={authenticated}
              authLoading={authLoading}
              soundMuted={soundMuted}
              animationsEnabled={animationsEnabled}
              hapticsEnabled={hapticsEnabled}
              audioManager={audioManager}
              onToggleSound={handleToggleSound}
              onToggleAnimations={handleToggleAnimations}
              onExchangeSuccess={handleExchangeSuccess}
              onMenuClick={playMenuClick}
              renderCardActions={effectiveRenderCardActions}
              revealSuspended={Boolean(shareCard)}
              serverOffsetMs={serverOffsetMs}
              incomingHandoff={exchangeHandoff}
              onClearHandoff={handleClearExchangeHandoff}
            />
          )}
          poolsLoading={extraTimeLoading}
          poolsError={extraTimeError}
          onRetryPools={() => setExtraTimeRetryTick((n) => n + 1)}
        />
      </div>

      {/* My Collection tab */}
      <div
        role="tabpanel"
        aria-labelledby="pack-tab-collection"
        hidden={activeTab !== 'collection'}
        className={styles.tabPanel}
      >
        <CollectionTab
          inventory={inventory}
          eventsByView={eventsByView}
          activeInventoryCount={activeInventoryCount}
          maxInventoryItems={maxInventoryItems}
          authenticated={authenticated}
          authLoading={authLoading}
          serverOffsetMs={serverOffsetMs}
          onDeleteSuccess={handleDeleteInventorySuccess}
          onRestoreSuccess={handleRestoreInventorySuccess}
          onSendToExchange={handleSendToExchange}
          onMenuClick={playMenuClick}
          renderCardActions={effectiveRenderCardActions}
          onGoToDrafts={() => {
            playMenuClick();
            setActiveTab('drafts');
          }}
        />
      </div>

      {/* Luck Stats tab */}
      <div
        role="tabpanel"
        aria-labelledby="pack-tab-luck-stats"
        hidden={activeTab !== 'luck-stats'}
        className={styles.tabPanel}
      >
        <LuckStatsTab
          stats={stats}
          eventsByView={eventsByView}
          authenticated={authenticated}
          authLoading={authLoading}
          isActive={activeTab === 'luck-stats'}
          onShare={handleOpenShare}
          renderCardActions={effectiveRenderCardActions}
          onMenuClick={playMenuClick}
          onGoToDrafts={() => {
            playMenuClick();
            setActiveTab('drafts');
          }}
        />
      </div>

      <SharePullModal
        open={Boolean(shareCard)}
        card={shareCard}
        stats={stats}
        onClose={() => setShareCard(null)}
        onMenuClick={playMenuClick}
      />
    </div>
  );
}
