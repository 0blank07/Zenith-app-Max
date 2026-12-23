'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  EXTRA_TIME_CONFIG,
  MAX_INVENTORY_ITEMS,
  formatCardSourceLabel
} from '../../../src/lib/pack-opener/constants.mjs';
import {
  claimExtraTimePickRequest,
  createIdempotencyKey,
  openExtraTimePickRequest
} from './api-client';
import {
  guestClaimExtraTimePick,
  guestOpenExtraTimePick
} from './guest-store';
import { PackCardArt } from './PackCardArt';
import PackRevealModal from './PackRevealModal.client';
import styles from './PackOpener.module.css';

const POOL_META = Object.freeze({
  top50: Object.freeze({
    key: 'top50',
    title: 'Extra Time Top 50',
    shortTitle: 'Top 50',
    tagline: 'Highest-rated top 50 player pool · 4-choose-1 interactive pick',
    celebrationTier: 'A',
    accentClass: 'top50'
  }),
  top100: Object.freeze({
    key: 'top100',
    title: 'Extra Time Top 100',
    shortTitle: 'Top 100',
    tagline: 'Expanded top 100 player pool · 4-choose-1 interactive pick',
    celebrationTier: 'A',
    accentClass: 'top100'
  })
});

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ');

function getFocusableElements(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement
  );
}

function isRetryableError(res) {
  if (!res || res.ok) return false;
  if (res.code === 'NETWORK_ERROR' || res.code === 'ABORTED' || res.status === 0) return true;
  return Number(res.status) >= 500;
}

function formatPct(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return '0%';
  if (num < 0.01) return '<0.01%';
  if (num < 1) return `${num.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')}%`;
  return `${num.toFixed(2).replace(/\.00$/, '')}%`;
}

function formatOneIn(rate) {
  if (!Number.isFinite(rate) || rate <= 0) return '—';
  return `1 in ${Math.round(1 / rate).toLocaleString('en-US')}`;
}

function computePoolOddsFromWeightPpm(pool) {
  const players = Array.isArray(pool?.players) ? pool.players : [];
  const totalWeight = players.reduce((sum, p) => {
    const w = Number(p?.weightPpm);
    return sum + (Number.isFinite(w) && w > 0 ? w : 0);
  }, 0);

  const playerRows = players.map((p) => {
    const w = Number(p?.weightPpm);
    const rate = totalWeight > 0 && Number.isFinite(w) && w > 0 ? w / totalWeight : 0;
    return {
      ...p,
      weightPpm: Number.isFinite(w) && w > 0 ? w : 0,
      shareRate: rate,
      sharePct: rate * 100
    };
  });

  const byOvr = new Map();
  for (const row of playerRows) {
    const ovr = Number(row?.ovr) || 0;
    const prev = byOvr.get(ovr) || { ovr, count: 0, totalWeight: 0 };
    prev.count += 1;
    prev.totalWeight += row.weightPpm;
    byOvr.set(ovr, prev);
  }

  const ovrRows = Array.from(byOvr.values())
    .sort((a, b) => b.ovr - a.ovr)
    .map((entry) => {
      const rate = totalWeight > 0 ? entry.totalWeight / totalWeight : 0;
      return {
        ovr: entry.ovr,
        count: entry.count,
        shareRate: rate,
        sharePct: rate * 100,
        perCardPct: entry.count > 0 ? (rate * 100) / entry.count : 0
      };
    });

  return { totalWeight, playerRows, ovrRows };
}

function getPoolDisplayTitle(poolType) {
  return String(poolType).toLowerCase() === 'top50'
    ? 'Extra Time Top 50'
    : 'Extra Time Top 100';
}

function normalizeChoiceSnapshot(choice) {
  const base = choice?.cardSnapshot && typeof choice.cardSnapshot === 'object'
    ? choice.cardSnapshot
    : {};
  return {
    ...base,
    name: base.name || String(choice?.playerId || 'Player Card'),
    ovr: Number(base.ovr) > 0 ? Number(base.ovr) : Number(choice?.ovr) || 0,
    position: base.position || choice?.position || '',
    isUntradable: true
  };
}

function ExtraTimeOddsModal({ pool, poolType, onClose, onMenuClick }) {
  const titleId = useId();
  const dialogRef = useRef(null);
  const closeBtnRef = useRef(null);
  const prevFocusRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onMenuClickRef = useRef(onMenuClick);
  onMenuClickRef.current = onMenuClick;

  const odds = useMemo(() => computePoolOddsFromWeightPpm(pool), [pool]);
  const meta = POOL_META[poolType] || POOL_META.top100;

  useEffect(() => {
    prevFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      closeBtnRef.current?.focus();
    }, 0);

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (typeof onMenuClickRef.current === 'function') onMenuClickRef.current();
        onCloseRef.current?.();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusables = getFocusableElements(dialogRef.current);
      if (focusables.length === 0) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (!dialogRef.current.contains(active) || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!dialogRef.current.contains(active) || active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
      if (prevFocusRef.current && prevFocusRef.current.isConnected) {
        prevFocusRef.current.focus();
      }
    };
  }, []);

  return (
    <div
      className={styles.modalBackdrop}
      role="presentation"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          if (typeof onMenuClick === 'function') onMenuClick();
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`${styles.modalDialog} ${styles.etOddsDialog}`}
      >
        <header className={styles.etModalHeader}>
          <div>
            <h2 id={titleId} className={styles.etModalTitle}>{meta.title} — Pool Odds</h2>
            <p className={styles.etModalSubtitle}>
              {odds.playerRows.length} players · Derived directly from weightPpm single-draw weights
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className={styles.revealCloseBtn}
            aria-label="Close odds modal"
            onClick={() => {
              if (typeof onMenuClick === 'function') onMenuClick();
              onClose();
            }}
          >
            Close
          </button>
        </header>

        <div className={styles.etOddsScroll}>
          <p className={styles.disclaimer}>
            Fan-made simulation tool by ZenithFCM. Percentages show each card&apos;s Base single-draw weight share before sampling 4 unique cards without replacement. Not affiliated with, endorsed by, or connected to EA Sports or FC Mobile.
          </p>

          {odds.playerRows.length === 0 ? (
            <div className={styles.emptyBox}>No active Extra Time players published for this pool yet.</div>
          ) : (
            <>
              <div className={styles.oddsTableWrap}>
                <table className={styles.oddsTable}>
                  <caption>OVR Breakdown (Single-Draw Weight Share)</caption>
                  <thead>
                    <tr>
                      <th>OVR</th>
                      <th className={styles.numCell}>Cards</th>
                      <th className={styles.numCell}>Group Share</th>
                      <th className={styles.numCell}>Avg / Card</th>
                    </tr>
                  </thead>
                  <tbody>
                    {odds.ovrRows.map((row) => (
                      <tr key={row.ovr}>
                        <td><strong>{row.ovr} OVR</strong></td>
                        <td className={styles.numCell}>{row.count}</td>
                        <td className={`${styles.numCell} ${styles.effectiveCell}`}>{formatPct(row.sharePct)}</td>
                        <td className={styles.numCell}>{formatPct(row.perCardPct)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className={styles.oddsTableWrap}>
                <table className={styles.oddsTable}>
                  <caption>Individual Players ({odds.playerRows.length})</caption>
                  <thead>
                    <tr>
                      <th>Player</th>
                      <th>Pos</th>
                      <th className={styles.numCell}>OVR</th>
                      <th className={styles.numCell}>Base Share</th>
                      <th className={styles.numCell}>~1 in N</th>
                    </tr>
                  </thead>
                  <tbody>
                    {odds.playerRows.map((row) => {
                      const name = row.cardSnapshot?.name || String(row.playerId);
                      return (
                        <tr key={String(row.playerId)}>
                          <td className={styles.etPlayerCell} title={name}>{name}</td>
                          <td>{String(row.position || row.cardSnapshot?.position || '—').toUpperCase()}</td>
                          <td className={styles.numCell}>{row.ovr}</td>
                          <td className={`${styles.numCell} ${styles.effectiveCell}`}>{formatPct(row.sharePct)}</td>
                          <td className={styles.numCell}>{formatOneIn(row.shareRate)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default function ExtraTimeTab({
  pools = [],
  wallet = {},
  pendingPicks = [],
  activeInventoryCount = 0,
  maxInventoryItems = MAX_INVENTORY_ITEMS,
  authenticated = false,
  authLoading = false,
  soundMuted = false,
  animationsEnabled = true,
  hapticsEnabled = true,
  audioManager = null,
  onToggleSound,
  onToggleAnimations,
  onOpenSuccess,
  onClaimSuccess,
  onMenuClick,
  renderCardActions = null,
  revealSuspended = false,
  exchangeSlot = null,
  poolsLoading = false,
  poolsError = '',
  onRetryPools
}) {
  const [oddsModalType, setOddsModalType] = useState(null);
  const [activePickId, setActivePickId] = useState(null);
  const [flippedIds, setFlippedIds] = useState([]);
  const [selectedPlayerId, setSelectedPlayerId] = useState('');
  const [openingPoolType, setOpeningPoolType] = useState(null);
  const [isClaiming, setIsClaiming] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [pickError, setPickError] = useState('');
  const [flashActive, setFlashActive] = useState(false);
  const [celebrationData, setCelebrationData] = useState(null);

  const isOpeningPickRef = useRef(false);
  const isClaimingRef = useRef(false);
  const openIdemKeysRef = useRef({ top50: null, top100: null });
  const claimIdemKeysRef = useRef({});
  const flashTimerRef = useRef(null);
  const pickDialogRef = useRef(null);
  const pickPrevFocusRef = useRef(null);
  const pickTitleId = useId();

  useEffect(() => () => {
    if (flashTimerRef.current) {
      window.clearTimeout(flashTimerRef.current);
      flashTimerRef.current = null;
    }
  }, []);

  const poolByType = useMemo(() => {
    const map = { top50: null, top100: null };
    if (Array.isArray(pools)) {
      for (const pool of pools) {
        const key = String(pool?.poolType || '').toLowerCase();
        if (key === 'top50' || key === 'top100') {
          map[key] = pool;
        }
      }
    }
    return map;
  }, [pools]);

  const unclaimedPicks = useMemo(
    () => (Array.isArray(pendingPicks) ? pendingPicks.filter((p) => p && p.id && p.claimedAt == null) : []),
    [pendingPicks]
  );

  const pendingByType = useMemo(() => {
    const map = { top50: null, top100: null };
    for (const pick of unclaimedPicks) {
      const key = String(pick?.poolType || '').toLowerCase();
      if ((key === 'top50' || key === 'top100') && !map[key]) {
        map[key] = pick;
      }
    }
    return map;
  }, [unclaimedPicks]);

  const activePick = useMemo(() => {
    if (!activePickId) return null;
    return unclaimedPicks.find((p) => String(p.id) === String(activePickId)) || null;
  }, [activePickId, unclaimedPicks]);

  const isUnlimited = Boolean(wallet?.isUnlimitedVouchers);
  const vouchersRemaining = Number.isFinite(Number(wallet?.vouchersRemaining))
    ? Math.max(0, Math.floor(Number(wallet.vouchersRemaining)))
    : 0;
  const top50Used = Number.isFinite(Number(wallet?.top50UsedToday))
    ? Math.max(0, Math.floor(Number(wallet.top50UsedToday)))
    : 0;
  const top100Used = Number.isFinite(Number(wallet?.top100UsedToday))
    ? Math.max(0, Math.floor(Number(wallet.top100UsedToday)))
    : 0;

  const triggerWhiteFlash = useCallback(() => {
    audioManager?.unlock?.();
    audioManager?.play?.('whiteFlash');
    if (!animationsEnabled) return;
    if (flashTimerRef.current) {
      window.clearTimeout(flashTimerRef.current);
    }
    setFlashActive(true);
    flashTimerRef.current = window.setTimeout(() => {
      setFlashActive(false);
      flashTimerRef.current = null;
    }, 620);
  }, [animationsEnabled, audioManager]);

  const openPickDrawer = useCallback((pick) => {
    if (!pick) return;
    setActivePickId(pick.id);
    setFlippedIds([]);
    setSelectedPlayerId('');
    setPickError('');
  }, []);

  const closePickDrawer = useCallback(() => {
    setActivePickId(null);
    setPickError('');
  }, []);

  const activePickOpen = Boolean(activePick);
  const closePickDrawerRef = useRef(closePickDrawer);
  closePickDrawerRef.current = closePickDrawer;
  const onMenuClickRef = useRef(onMenuClick);
  onMenuClickRef.current = onMenuClick;

  // Focus trap & Escape handling for the 4-choose-1 pick dialog.
  useEffect(() => {
    if (!activePickOpen) return undefined;

    pickPrevFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      const focusables = getFocusableElements(pickDialogRef.current);
      (focusables[0] || pickDialogRef.current)?.focus();
    }, 0);

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (typeof onMenuClickRef.current === 'function') onMenuClickRef.current();
        closePickDrawerRef.current();
        return;
      }
      if (event.key !== 'Tab' || !pickDialogRef.current) return;
      const focusables = getFocusableElements(pickDialogRef.current);
      if (focusables.length === 0) {
        event.preventDefault();
        pickDialogRef.current.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (!pickDialogRef.current.contains(active) || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!pickDialogRef.current.contains(active) || active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
      if (pickPrevFocusRef.current && pickPrevFocusRef.current.isConnected) {
        pickPrevFocusRef.current.focus();
      }
    };
  }, [activePickOpen]);

  const handleOpenPick = useCallback(async (poolType) => {
    const safeType = poolType === 'top50' ? 'top50' : 'top100';
    if (isOpeningPickRef.current || authLoading) return;
    const pool = poolByType[safeType];
    if (!pool || !Array.isArray(pool.players) || pool.players.length < 4) return;
    if (pendingByType[safeType]) {
      openPickDrawer(pendingByType[safeType]);
      return;
    }

    isOpeningPickRef.current = true;
    setOpeningPoolType(safeType);
    setErrorMsg('');

    try {
      audioManager?.unlock?.();
      if (typeof onMenuClick === 'function') onMenuClick();

      let res;
      if (authenticated) {
        if (!openIdemKeysRef.current[safeType]) {
          openIdemKeysRef.current[safeType] = createIdempotencyKey();
        }
        res = await openExtraTimePickRequest({
          poolType: safeType,
          idempotencyKey: openIdemKeysRef.current[safeType]
        });
        if (res.ok || !isRetryableError(res)) {
          openIdemKeysRef.current[safeType] = null;
        }
      } else {
        res = guestOpenExtraTimePick({ poolType: safeType, pool });
      }

      if (!res.ok) {
        setErrorMsg(res.error || 'Unable to open Extra Time pick right now.');
        return;
      }

      const data = res.data;
      if (typeof onOpenSuccess === 'function') {
        onOpenSuccess(data);
      }
      if (data?.pendingPick) {
        triggerWhiteFlash();
        openPickDrawer(data.pendingPick);
        if (hapticsEnabled && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(25);
        }
      }
    } finally {
      isOpeningPickRef.current = false;
      setOpeningPoolType(null);
    }
  }, [
    audioManager,
    authLoading,
    authenticated,
    hapticsEnabled,
    onMenuClick,
    onOpenSuccess,
    openPickDrawer,
    pendingByType,
    poolByType,
    triggerWhiteFlash
  ]);

  const handleCardInteract = useCallback((choice) => {
    const pid = String(choice?.playerId || '');
    if (!pid) return;
    audioManager?.unlock?.();
    if (typeof onMenuClick === 'function') onMenuClick();

    setFlippedIds((prev) => {
      if (prev.includes(pid)) return prev;
      return [...prev, pid];
    });
    setSelectedPlayerId(pid);
    setPickError('');
  }, [audioManager, onMenuClick]);

  const handleRevealAll = useCallback(() => {
    if (!activePick) return;
    audioManager?.unlock?.();
    if (typeof onMenuClick === 'function') onMenuClick();
    const ids = (Array.isArray(activePick.choices) ? activePick.choices : [])
      .map((c) => String(c?.playerId || ''))
      .filter(Boolean);
    setFlippedIds(ids);
  }, [activePick, audioManager, onMenuClick]);

  const handleConfirmPick = useCallback(async () => {
    if (!activePick || !selectedPlayerId || isClaimingRef.current) return;
    if (activeInventoryCount + 1 > maxInventoryItems) {
      setPickError(`Collection limit reached (${activeInventoryCount}/${maxInventoryItems}). Free 1 slot before claiming.`);
      return;
    }

    const pickId = String(activePick.id);
    const chosenId = String(selectedPlayerId);
    const idemSlot = `${pickId}:${chosenId}`;

    isClaimingRef.current = true;
    setIsClaiming(true);
    setPickError('');

    try {
      audioManager?.unlock?.();
      if (typeof onMenuClick === 'function') onMenuClick();

      let res;
      if (authenticated) {
        if (!claimIdemKeysRef.current[idemSlot]) {
          claimIdemKeysRef.current[idemSlot] = createIdempotencyKey();
        }
        res = await claimExtraTimePickRequest({
          pendingPickId: pickId,
          playerId: chosenId,
          idempotencyKey: claimIdemKeysRef.current[idemSlot]
        });
        if (res.ok || !isRetryableError(res)) {
          delete claimIdemKeysRef.current[idemSlot];
        }
      } else {
        res = guestClaimExtraTimePick({
          pendingPickId: pickId,
          playerId: chosenId
        });
      }

      if (!res.ok) {
        setPickError(res.error || 'Unable to claim this player right now. Please try again.');
        return;
      }

      const data = res.data;
      const poolType = String(activePick.poolType || 'top100').toLowerCase() === 'top50' ? 'top50' : 'top100';
      const acquiredVia = poolType === 'top50' ? 'extra_time_top50' : 'extra_time_top100';
      const sourceLabel = data?.inventoryItem?.sourceLabel || formatCardSourceLabel({ acquiredVia });
      const item = data?.inventoryItem || {};

      if (typeof onClaimSuccess === 'function') {
        onClaimSuccess({ ...data, claimedPickId: pickId });
      }

      closePickDrawer();

      const celebrationPull = {
        ...item,
        id: item.id,
        inventoryItemId: item.id,
        playerId: item.playerId || chosenId,
        ovr: Number(item.ovr) || 0,
        position: item.position || '',
        pool: item.pool || 'ET',
        isTradable: Boolean(item.isTradable),
        isDuplicate: Boolean(data?.isDuplicate),
        sourceLabel,
        acquiredVia,
        triggerReason: 'extra_time_pick',
        cardSnapshot: item.cardSnapshot || null
      };

      setCelebrationData({
        key: `et-claim:${pickId}:${chosenId}`,
        title: getPoolDisplayTitle(poolType),
        subtitle: 'Player Pick Claimed',
        tier: POOL_META[poolType]?.celebrationTier || 'A',
        pulls: [celebrationPull]
      });

      if (hapticsEnabled && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([30, 40, 30]);
      }
    } finally {
      isClaimingRef.current = false;
      setIsClaiming(false);
    }
  }, [
    activeInventoryCount,
    activePick,
    audioManager,
    authenticated,
    closePickDrawer,
    hapticsEnabled,
    maxInventoryItems,
    onClaimSuccess,
    onMenuClick,
    selectedPlayerId
  ]);

  const poolKeys = ['top50', 'top100'];
  const activeModalPool = oddsModalType ? poolByType[oddsModalType] : null;
  const inventoryFull = activeInventoryCount + 1 > maxInventoryItems;

  return (
    <section className={styles.etSection} aria-label="Extra Time player picks">
      {/* White-flash burst overlay */}
      {flashActive ? <div className={styles.etWhiteFlash} aria-hidden="true" /> : null}

      <header className={styles.etHeader}>
        <div>
          <h2 className={styles.etTitle}>Extra Time Player Picks</h2>
          <p className={styles.etSubtitle}>
            Spend vouchers on daily Top 50 or Top 100 picks to choose 1 of 4 unique cards. Daily limits reset at 00:00 UTC.
          </p>
        </div>
      </header>

      <p className={styles.disclaimer}>
        Fan-made simulation tool by ZenithFCM. Extra Time odds are derived directly from each pool&apos;s published weightPpm values. Not affiliated with, endorsed by, or connected to EA Sports or FC Mobile.
      </p>

      {errorMsg ? (
        <div className={styles.openError} role="alert">{errorMsg}</div>
      ) : null}

      {poolsError && pools.length === 0 ? (
        <div className={styles.emptyBox}>
          <div>{poolsError}</div>
          {typeof onRetryPools === 'function' ? (
            <button type="button" className={styles.retryBtn} onClick={onRetryPools}>
              Retry loading pools
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Prominent banner to resume unclaimed pending picks after reload */}
      {unclaimedPicks.length > 0 ? (
        <div className={styles.etResumeStack} aria-label="Unclaimed Extra Time picks">
          {unclaimedPicks.map((pick) => {
            const pTitle = getPoolDisplayTitle(pick.poolType);
            const choiceCount = Array.isArray(pick.choices) ? pick.choices.length : 4;
            return (
              <div key={pick.id} className={styles.etResumeBanner} role="status">
                <div className={styles.etResumeCopy}>
                  <span className={styles.etResumeBadge}>Action Needed</span>
                  <strong className={styles.etResumeTitle}>{pTitle} — Unclaimed pick waiting</strong>
                  <span className={styles.etResumeSub}>
                    Your exact {choiceCount} cards are saved. Resume whenever you&apos;re ready to claim 1.
                  </span>
                </div>
                <button
                  type="button"
                  className={`${styles.openBtn} ${styles.openBtnPrimary} ${styles.etResumeBtn}`}
                  onClick={() => {
                    audioManager?.unlock?.();
                    if (typeof onMenuClick === 'function') onMenuClick();
                    openPickDrawer(pick);
                  }}
                >
                  Resume unclaimed pick
                </button>
              </div>
            );
          })}
        </div>
      ) : null}

      {/* Hero Pick Cards: Top 50 & Top 100 */}
      <div className={styles.etGrid}>
        {poolKeys.map((poolKey) => {
          const config = EXTRA_TIME_CONFIG[poolKey];
          const meta = POOL_META[poolKey];
          const pool = poolByType[poolKey];
          const cost = Number.isFinite(Number(pool?.costVouchers))
            ? Number(pool.costVouchers)
            : config.costVouchers;
          const dailyLimit = Number.isFinite(Number(pool?.dailyLimit))
            ? Number(pool.dailyLimit)
            : config.dailyLimit;
          const usedToday = poolKey === 'top50' ? top50Used : top100Used;
          const leftToday = Math.max(0, dailyLimit - usedToday);
          const playerCount = Array.isArray(pool?.players) ? pool.players.length : 0;
          const hasPool = playerCount >= config.pickCount;
          const pendingPick = pendingByType[poolKey];
          const previewCards = hasPool ? pool.players.slice(0, 3) : [];
          const isThisOpening = openingPoolType === poolKey;
          const isBusy = openingPoolType !== null;

          let disableReason = '';
          let buttonDisabled = false;
          if (pendingPick) {
            buttonDisabled = true;
            disableReason = 'Resume your unclaimed pick above first.';
          } else if (authLoading) {
            buttonDisabled = true;
            disableReason = 'Checking session…';
          } else if (poolsLoading && !pool) {
            buttonDisabled = true;
            disableReason = 'Loading active pool…';
          } else if (!hasPool) {
            buttonDisabled = true;
            disableReason = 'Pool needs at least 4 active players.';
          } else if (inventoryFull) {
            buttonDisabled = true;
            disableReason = `Collection cap reached (${activeInventoryCount}/${maxInventoryItems}). Free 1 slot first.`;
          } else if (!isUnlimited && leftToday <= 0) {
            buttonDisabled = true;
            disableReason = 'Daily limit reached. Resets at 00:00 UTC.';
          } else if (!isUnlimited && vouchersRemaining < cost) {
            buttonDisabled = true;
            disableReason = `Need ${cost - vouchersRemaining} more voucher${cost - vouchersRemaining === 1 ? '' : 's'}.`;
          }

          return (
            <article
              key={poolKey}
              className={`${styles.etCard} ${poolKey === 'top50' ? styles.etCardTop50 : styles.etCardTop100}`}
            >
              <div className={styles.etCardHead}>
                <div>
                  <span className={poolKey === 'top50' ? styles.etTierBadgeGold : styles.etTierBadgeBlue}>
                    {meta.shortTitle} · 4-Choose-1
                  </span>
                  <h3 className={styles.etCardTitle}>{meta.title}</h3>
                  <p className={styles.etCardTagline}>{meta.tagline}</p>
                </div>
                <span className={styles.etDailyBadge}>
                  {isUnlimited ? 'Unlimited (admin)' : `${leftToday}/${dailyLimit} left today`}
                </span>
              </div>

              {previewCards.length > 0 ? (
                <div className={styles.etPreviewRow} aria-label={`${meta.title} featured players`}>
                  {previewCards.map((entry) => (
                    <div key={String(entry.playerId)} className={styles.etPreviewMini}>
                      <PackCardArt
                        snapshot={{
                          ...(entry.cardSnapshot || {}),
                          ovr: entry.ovr,
                          position: entry.position,
                          name: entry.cardSnapshot?.name || String(entry.playerId)
                        }}
                        size="sm"
                        showUntradable={false}
                      />
                    </div>
                  ))}
                </div>
              ) : (
                <div className={styles.emptyBox}>
                  {poolsLoading ? 'Loading featured players…' : 'No players published in this Extra Time pool yet.'}
                </div>
              )}

              <div className={styles.etMetaStats}>
                <div className={styles.stageStatBox}>
                  <span className={styles.stageStatLabel}>Cost</span>
                  <span className={styles.stageStatValue}>{cost} vouchers</span>
                </div>
                <div className={styles.stageStatBox}>
                  <span className={styles.stageStatLabel}>Pool Size</span>
                  <span className={styles.stageStatValue}>{playerCount || config.poolSize} cards</span>
                </div>
                <div className={styles.stageStatBox}>
                  <span className={styles.stageStatLabel}>Format</span>
                  <span className={styles.stageStatValue}>Pick 1 of {config.pickCount}</span>
                </div>
              </div>

              <div className={styles.etCardActions}>
                {pendingPick ? (
                  <button
                    type="button"
                    className={`${styles.openBtn} ${styles.openBtnPrimary}`}
                    onClick={() => {
                      audioManager?.unlock?.();
                      if (typeof onMenuClick === 'function') onMenuClick();
                      openPickDrawer(pendingPick);
                    }}
                  >
                    <span>Resume Pick</span>
                    <span className={styles.openBtnCost}>4 cards waiting</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className={`${styles.openBtn} ${styles.openBtnPrimary}`}
                    disabled={buttonDisabled || isBusy}
                    onClick={() => handleOpenPick(poolKey)}
                  >
                    <span>{isThisOpening ? 'Opening…' : 'Open Pick'}</span>
                    <span className={styles.openBtnCost}>{cost} vouchers</span>
                  </button>
                )}

                <button
                  type="button"
                  className={styles.etOddsBtn}
                  onClick={() => {
                    if (typeof onMenuClick === 'function') onMenuClick();
                    setOddsModalType(poolKey);
                  }}
                >
                  View Odds
                </button>
              </div>

              {disableReason && !pendingPick ? (
                <p className={styles.openReason}>{disableReason}</p>
              ) : null}
            </article>
          );
        })}
      </div>

      {/* Mounted ExchangePanel sub-section */}
      {exchangeSlot ? (
        <div className={styles.exchangeSlotWrap}>
          {exchangeSlot}
        </div>
      ) : null}

      {/* Odds Preview Modal */}
      {oddsModalType ? (
        <ExtraTimeOddsModal
          pool={activeModalPool}
          poolType={oddsModalType}
          onClose={() => setOddsModalType(null)}
          onMenuClick={onMenuClick}
        />
      ) : null}

      {/* Interactive 4-Choose-1 Flip Pick Modal */}
      {activePick ? (
        <div className={styles.modalBackdrop} role="presentation">
          <div
            ref={pickDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={pickTitleId}
            tabIndex={-1}
            className={`${styles.modalDialog} ${styles.etPickDialog}`}
          >
            <header className={styles.etModalHeader}>
              <div>
                <h2 id={pickTitleId} className={styles.etModalTitle}>
                  {getPoolDisplayTitle(activePick.poolType)} — Choose 1 of 4
                </h2>
                <p className={styles.etModalSubtitle}>
                  Tap each card to flip and select your favorite. Closing keeps your exact 4 cards saved.
                </p>
              </div>
              <div className={styles.revealToolbar}>
                <button
                  type="button"
                  className={styles.revealToolBtn}
                  onClick={handleRevealAll}
                >
                  Reveal all
                </button>
                <button
                  type="button"
                  className={styles.revealCloseBtn}
                  onClick={() => {
                    if (typeof onMenuClick === 'function') onMenuClick();
                    closePickDrawer();
                  }}
                >
                  Save for later
                </button>
              </div>
            </header>

            <div className={styles.etPickGrid}>
              {(Array.isArray(activePick.choices) ? activePick.choices : []).map((choice, idx) => {
                const pid = String(choice?.playerId || idx);
                const isFlipped = flippedIds.includes(pid);
                const isSelected = selectedPlayerId === pid;
                const snapshot = normalizeChoiceSnapshot(choice);
                const choiceOddsPct = Number.isFinite(Number(choice?.baseOddsPpm))
                  ? Number(choice.baseOddsPpm) / 10000
                  : null;

                return (
                  <button
                    key={pid}
                    type="button"
                    className={`${styles.etFlipCard} ${isFlipped ? styles.etFlipCardFlipped : ''} ${
                      isSelected ? styles.etFlipCardSelected : ''
                    } ${!animationsEnabled ? styles.etFlipCardInstant : ''}`}
                    aria-pressed={isSelected}
                    aria-label={
                      isFlipped
                        ? `Select ${snapshot.name}, ${snapshot.ovr} OVR ${String(snapshot.position || '').toUpperCase()}`
                        : `Reveal card ${idx + 1} of ${activePick.choices.length}`
                    }
                    onClick={() => handleCardInteract(choice)}
                  >
                    <div className={styles.etFlipInner}>
                      {/* Card Back (face-down) */}
                      <div className={styles.etFlipBack} aria-hidden={isFlipped}>
                        <span className={styles.etCardBackTag}>
                          {String(activePick.poolType).toLowerCase() === 'top50' ? 'TOP 50' : 'TOP 100'}
                        </span>
                        <span className={styles.etCardBackNum}>#{idx + 1}</span>
                        <span className={styles.etCardBackTap}>Tap to flip</span>
                      </div>

                      {/* Card Front (face-up) */}
                      <div className={styles.etFlipFront} aria-hidden={!isFlipped}>
                        {isSelected ? (
                          <span className={styles.etSelectedTag}>Selected</span>
                        ) : null}
                        <PackCardArt snapshot={snapshot} size="md" showUntradable={false} />
                        <span className={styles.etChoiceName} title={snapshot.name}>
                          {snapshot.name}
                        </span>
                        <span className={styles.etChoiceMeta}>
                          <strong>{snapshot.ovr}</strong> · {String(snapshot.position || '').toUpperCase()}
                        </span>
                        {choiceOddsPct !== null ? (
                          <span className={styles.etChoiceOdds}>
                            {formatPct(choiceOddsPct)} base
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {inventoryFull ? (
              <p className={styles.openError} role="alert">
                Collection cap reached ({activeInventoryCount}/{maxInventoryItems}). Free 1 slot in My Collection before confirming.
              </p>
            ) : null}
            {pickError ? (
              <p className={styles.openError} role="alert">{pickError}</p>
            ) : null}

            <footer className={styles.etPickFooter}>
              <span className={styles.etPickHint}>
                {selectedPlayerId
                  ? 'Ready to claim your selected player.'
                  : 'Flip and select 1 card to confirm.'}
              </span>
              <button
                type="button"
                className={`${styles.openBtn} ${styles.openBtnPrimary} ${styles.etConfirmBtn}`}
                disabled={!selectedPlayerId || isClaiming || inventoryFull}
                onClick={handleConfirmPick}
              >
                {isClaiming ? 'Claiming…' : 'Confirm Pick'}
              </button>
            </footer>
          </div>
        </div>
      ) : null}

      {/* Single-Card Celebration Reveal Modal */}
      <PackRevealModal
        key={celebrationData?.key || 'et-celebration-closed'}
        open={Boolean(celebrationData)}
        revealKey={celebrationData?.key || ''}
        mode="single"
        title={celebrationData?.title || 'Extra Time Pick'}
        subtitle={celebrationData?.subtitle || 'Player Pick Claimed'}
        pulls={celebrationData?.pulls || []}
        celebrationTier={celebrationData?.tier || 'A'}
        soundMuted={soundMuted}
        animationsEnabled={animationsEnabled}
        audioManager={audioManager}
        onToggleSound={onToggleSound}
        onToggleAnimations={onToggleAnimations}
        renderCardActions={renderCardActions}
        suspended={revealSuspended}
        onClose={() => setCelebrationData(null)}
        onMenuClick={onMenuClick}
      />
    </section>
  );
}
