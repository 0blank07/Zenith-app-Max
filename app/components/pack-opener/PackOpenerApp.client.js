'use client';

import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  MAX_INVENTORY_ITEMS,
  MAX_VOUCHERS
} from '../../../src/lib/pack-opener/constants.mjs';
import { AuthContext } from '../auth/AuthContext.client';
import {
  fetchPackEventBySlug,
  fetchPackEvents,
  fetchPackOpenerState,
  openDraftPacksRequest
} from './api-client';
import { createPackAudioManager } from './audio';
import DraftsTab from './DraftsTab.client';
import {
  guestOpenDraftPacks,
  loadGuestState,
  syncGuestReceiptWithServer
} from './guest-store';
import { CollectionIcon } from './PackCardArt';
import PackOpenerHud from './PackOpenerHud.client';
import styles from './PackOpener.module.css';

const ANIMATIONS_STORAGE_KEY = 'zenith_pack_opener_animations';
const HAPTICS_STORAGE_KEY = 'zenith_pack_opener_haptics';

const MAIN_TABS = [
  { key: 'drafts', label: 'Drafts' },
  { key: 'extra-time', label: 'Extra Time' },
  { key: 'collection', label: 'My Collection', hasIcon: true },
  { key: 'luck-stats', label: 'Luck Stats' }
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
  hasH1Override = false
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

  const audioRef = useRef(null);
  const detailCacheRef = useRef(detailCache);
  detailCacheRef.current = detailCache;

  // Initialize audio manager & reduced-motion-safe preferences on client mount.
  useEffect(() => {
    const manager = createPackAudioManager();
    audioRef.current = manager;
    setSoundMuted(manager.isMuted());

    const prefersReduced = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setAnimationsEnabled(readBoolPref(ANIMATIONS_STORAGE_KEY, !prefersReduced));
    setHapticsEnabled(readBoolPref(HAPTICS_STORAGE_KEY, true));

    if (initialServerNowUtc) {
      const serverMs = Date.parse(String(initialServerNowUtc));
      if (Number.isFinite(serverMs)) {
        setServerOffsetMs(serverMs - Date.now());
      }
    }

    return () => {
      manager.stopAll();
      audioRef.current = null;
    };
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
      }
      return;
    }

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
        const res = await fetchPackOpenerState();
        if (active && res.ok && res.data) {
          applyPlayerState(res.data);
        }
        return;
      }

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
    if (!event || isOpening || authLoading) return;
    setIsOpening(true);
    setOpenError('');

    try {
      if (authenticated) {
        const res = await openDraftPacksRequest({ eventId: event.id, count });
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
        setLastOpenResult(data);
        if (hapticsEnabled && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(data?.pulls?.some((p) => p.pool === 'A') ? [30, 40, 30] : 18);
        }
        syncGuestReceiptWithServer({
          vouchersRemaining: data?.wallet?.vouchersRemaining
        });
      }
    } finally {
      setIsOpening(false);
    }
  }, [authLoading, authenticated, hapticsEnabled, isOpening]);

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
            FC Mobile Pack Opener &amp; Draft Simulator
          </HeadingTag>
          <p className={styles.pageSubtitle}>
            Open event drafts with transparent Base vs. Pity-Adjusted odds, Extra Time picks, and persistent collection tracking.
          </p>
        </div>
        <span className={styles.modeBadge}>
          {authenticated ? 'Synced Account' : 'Guest Mode · Local Save'}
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
              <span>{tab.label}</span>
              {tab.key === 'collection' ? (
                <span className={styles.tabBadge}>{activeInventoryCount}</span>
              ) : null}
              {tab.key === 'extra-time' && pendingPicks.length > 0 ? (
                <span className={styles.tabBadge}>{pendingPicks.length}</span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Temporary reveal summary banner until Task 10 plugs in PackRevealModal */}
      {lastOpenResult?.pulls?.length > 0 ? (
        <section className={styles.openResultBanner} aria-live="polite" aria-label="Latest pack opening summary">
          <div className={styles.openResultHeader}>
            <h2 className={styles.openResultTitle}>
              Opened {lastOpenResult.count}× {lastOpenResult.event?.name || 'Draft'}
            </h2>
            <button
              type="button"
              className={styles.dismissBtn}
              onClick={() => setLastOpenResult(null)}
            >
              Dismiss
            </button>
          </div>
          <div className={styles.openResultGrid}>
            {lastOpenResult.pulls.map((pull, idx) => (
              <div key={pull.inventoryItemId || `${pull.playerId}-${idx}`} className={styles.openResultChip}>
                <span className={styles.openResultChipName}>
                  {pull.cardSnapshot?.name || pull.playerId}
                </span>
                <span className={styles.openResultChipMeta}>
                  {pull.ovr} · {pull.pool}
                </span>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* Drafts tab */}
      <div
        role="tabpanel"
        aria-labelledby="pack-tab-drafts"
        hidden={activeTab !== 'drafts'}
        className={styles.tabPanel}
      >
        <DraftsTab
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

      {/* Extra Time slot (Task 10 plugs in ExtraTimeTab) */}
      <div
        role="tabpanel"
        aria-labelledby="pack-tab-extra-time"
        hidden={activeTab !== 'extra-time'}
        className={styles.tabPanel}
      >
        <section className={styles.placeholderPanel}>
          <h2 className={styles.placeholderTitle}>Extra Time Player Picks</h2>
          <p className={styles.placeholderText}>
            Daily Top 50 (240 vouchers · 1/day) and Top 100 (120 vouchers · 2/day) player picks are ready in the backend. Full pick-reveal UI connects here next.
          </p>
          <div className={styles.statSummaryGrid}>
            <div className={styles.stageStatBox}>
              <span className={styles.stageStatLabel}>Active Pools</span>
              <span className={styles.stageStatValue}>{initialExtraTimePools.length}</span>
              <span className={styles.stageStatSub}>Top 50 &amp; Top 100</span>
            </div>
            <div className={styles.stageStatBox}>
              <span className={styles.stageStatLabel}>Pending Picks</span>
              <span className={styles.stageStatValue}>{pendingPicks.length}</span>
              <span className={styles.stageStatSub}>Unclaimed choices</span>
            </div>
            <div className={styles.stageStatBox}>
              <span className={styles.stageStatLabel}>Top 50 Used Today</span>
              <span className={styles.stageStatValue}>{wallet?.top50UsedToday ?? 0}/1</span>
            </div>
            <div className={styles.stageStatBox}>
              <span className={styles.stageStatLabel}>Top 100 Used Today</span>
              <span className={styles.stageStatValue}>{wallet?.top100UsedToday ?? 0}/2</span>
            </div>
          </div>
        </section>
      </div>

      {/* My Collection slot (Task 11 plugs in CollectionTab + ExchangePanel + GuestImportBanner) */}
      <div
        role="tabpanel"
        aria-labelledby="pack-tab-collection"
        hidden={activeTab !== 'collection'}
        className={styles.tabPanel}
      >
        <section className={styles.placeholderPanel}>
          <h2 className={styles.placeholderTitle}>My Collection ({activeInventoryCount}/{maxInventoryItems})</h2>
          <p className={styles.placeholderText}>
            Every pulled player is saved automatically ({authenticated ? 'account database' : 'browser local storage'}). Full filterable card grid, exchanges, batch delete, and guest-to-account import connect here next.
          </p>
          {inventory.length === 0 ? (
            <div className={styles.emptyBox}>No cards collected yet. Open a draft pack to start your collection.</div>
          ) : (
            <div className={styles.openResultGrid}>
              {inventory.slice(0, 12).map((item) => (
                <div key={item.id} className={styles.openResultChip}>
                  <span className={styles.openResultChipName}>
                    {item.cardSnapshot?.name || item.playerId}
                  </span>
                  <span className={styles.openResultChipMeta}>
                    {item.ovr} · {item.pool}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Luck Stats slot (Task 12 plugs in LuckStatsTab + CardActionLinks + SharePullModal) */}
      <div
        role="tabpanel"
        aria-labelledby="pack-tab-luck-stats"
        hidden={activeTab !== 'luck-stats'}
        className={styles.tabPanel}
      >
        <section className={styles.placeholderPanel}>
          <h2 className={styles.placeholderTitle}>Luck Stats</h2>
          <p className={styles.placeholderText}>
            Lifetime opening stats track live as you pull cards. Full showcase cards, pull history, and share modals connect here next.
          </p>
          <div className={styles.statSummaryGrid}>
            <div className={styles.stageStatBox}>
              <span className={styles.stageStatLabel}>Total Pulls</span>
              <span className={styles.stageStatValue}>{stats?.totalPulls ?? 0}</span>
            </div>
            <div className={styles.stageStatBox}>
              <span className={styles.stageStatLabel}>Vouchers Spent</span>
              <span className={styles.stageStatValue}>{stats?.totalVouchersSpent ?? 0}</span>
            </div>
            <div className={styles.stageStatBox}>
              <span className={styles.stageStatLabel}>Best OVR</span>
              <span className={styles.stageStatValue}>{stats?.bestOvr > 0 ? stats.bestOvr : '—'}</span>
            </div>
            <div className={styles.stageStatBox}>
              <span className={styles.stageStatLabel}>Pool A Hits</span>
              <span className={styles.stageStatValue}>{stats?.poolAHits ?? 0}</span>
            </div>
            <div className={styles.stageStatBox}>
              <span className={styles.stageStatLabel}>Pool B Hits</span>
              <span className={styles.stageStatValue}>{stats?.poolBHits ?? 0}</span>
            </div>
            <div className={styles.stageStatBox}>
              <span className={styles.stageStatLabel}>Pool C Hits</span>
              <span className={styles.stageStatValue}>{stats?.poolCHits ?? 0}</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
