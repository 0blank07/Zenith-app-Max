'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { formatCardSourceLabel } from '../../../src/lib/pack-opener/constants.mjs';
import {
  EXCHANGE_RECIPES,
  autoSelectLowestFodder,
  isFodderEligible,
  validateExchangeSelection
} from '../../../src/lib/pack-opener/exchange.mjs';
import { createIdempotencyKey, executeExchangeRequest } from './api-client';
import { guestExecuteExchange } from './guest-store';
import { PackCardArt } from './PackCardArt';
import PackRevealModal from './PackRevealModal.client';
import styles from './PackOpener.module.css';

const RECIPE_ORDER = ['pool_b', 'pool_a', 'max_ovr'];

const RECIPE_META = Object.freeze({
  pool_b: Object.freeze({
    key: 'pool_b',
    title: 'Pool B Exchange',
    shortLabel: 'Pool B',
    costLabel: '10 Pool C cards',
    rewardLabel: '1 Pool B card',
    rewardTier: 'B',
    acquiredVia: 'exchange_pool_b',
    requiresConfirm: EXCHANGE_RECIPES.pool_b.requiresConfirm
  }),
  pool_a: Object.freeze({
    key: 'pool_a',
    title: 'Pool A Exchange',
    shortLabel: 'Pool A',
    costLabel: '10 Pool B or A cards',
    rewardLabel: '1 Pool A card',
    rewardTier: 'A',
    acquiredVia: 'exchange_pool_a',
    requiresConfirm: EXCHANGE_RECIPES.pool_a.requiresConfirm
  }),
  max_ovr: Object.freeze({
    key: 'max_ovr',
    title: 'Max OVR Exchange',
    shortLabel: 'Max OVR',
    costLabel: '2 Pool A + 5 Pool B cards',
    rewardLabel: '1 Max OVR card',
    rewardTier: 'A',
    acquiredVia: 'exchange_max_ovr',
    requiresConfirm: EXCHANGE_RECIPES.max_ovr.requiresConfirm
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

function isEventExchangeEligible(event, nowMs) {
  if (!event || typeof event !== 'object') return false;
  if (event.status !== 'active') return false;
  if (!event.activeRevisionId) return false;
  if (Number.isFinite(nowMs) && nowMs > 0) {
    if (event.startAt) {
      const startMs = Date.parse(String(event.startAt));
      if (!Number.isFinite(startMs) || startMs > nowMs) return false;
    }
    if (event.expiresAt) {
      const expMs = Date.parse(String(event.expiresAt));
      if (!Number.isFinite(expMs) || expMs <= nowMs) return false;
    }
  }
  return true;
}

function getMaxOvrCountForEvent(event, detailCache) {
  if (!event) return 0;
  const cached = detailCache?.[event.slug];
  if (Array.isArray(cached?.players) && cached.players.length > 0) {
    return cached.players.filter((p) => Boolean(p?.isMaxOvr)).length;
  }
  if (event.poolCounts && Number.isFinite(Number(event.poolCounts.maxOvr))) {
    return Number(event.poolCounts.maxOvr);
  }
  return null;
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

function ExchangeConfirmModal({
  eventName,
  recipeMeta,
  selectedItems,
  isSubmitting,
  errorText,
  onCancel,
  onConfirm
}) {
  const titleId = useId();
  const dialogRef = useRef(null);
  const cancelBtnRef = useRef(null);
  const prevFocusRef = useRef(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const isSubmittingRef = useRef(isSubmitting);
  isSubmittingRef.current = isSubmitting;

  useEffect(() => {
    prevFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      cancelBtnRef.current?.focus();
    }, 0);

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        if (!isSubmittingRef.current) {
          event.preventDefault();
          onCancelRef.current?.();
        }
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
        if (e.target === e.currentTarget && !isSubmitting) {
          onCancel();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`${styles.modalDialog} ${styles.exchangeConfirmDialog}`}
      >
        <header className={styles.etModalHeader}>
          <div>
            <h3 id={titleId} className={styles.etModalTitle}>
              Confirm {recipeMeta.title}
            </h3>
            <p className={styles.etModalSubtitle}>
              Target reward: <strong>{eventName}</strong> · {recipeMeta.rewardLabel}
            </p>
          </div>
          <button
            ref={cancelBtnRef}
            type="button"
            className={styles.revealCloseBtn}
            disabled={isSubmitting}
            onClick={onCancel}
          >
            Cancel
          </button>
        </header>

        <div className={styles.exchangeConfirmNote}>
          These <strong>{selectedItems.length} cards</strong> will be permanently consumed in exchange for{' '}
          <strong>{recipeMeta.rewardLabel}</strong> from <strong>{eventName}</strong>.
          No vouchers are spent and pity counters are unchanged.
        </div>

        <ul className={styles.exchangeConfirmList}>
          {selectedItems.map((item) => (
            <li key={String(item.id)} className={styles.exchangeConfirmRow}>
              <span className={styles.exchangeConfirmName}>{getItemName(item)}</span>
              <span className={styles.exchangeConfirmMeta}>
                Pool {String(item.pool).toUpperCase()} · {item.ovr} OVR {getItemPosition(item)}
              </span>
            </li>
          ))}
        </ul>

        {errorText ? (
          <div className={styles.openError} role="alert">{errorText}</div>
        ) : null}

        <footer className={styles.etPickFooter}>
          <span className={styles.etPickHint}>0 vouchers · Pity unchanged</span>
          <div className={styles.exchangeConfirmBtns}>
            <button
              type="button"
              className={styles.ghostBtn}
              disabled={isSubmitting}
              onClick={onCancel}
            >
              Cancel
            </button>
            <button
              type="button"
              className={`${styles.openBtn} ${styles.openBtnPrimary} ${styles.etConfirmBtn}`}
              disabled={isSubmitting}
              onClick={onConfirm}
            >
              {isSubmitting ? 'Exchanging…' : 'Confirm Exchange'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

export default function ExchangePanel({
  events = [],
  detailCache = {},
  onEnsureEventDetail,
  inventory = [],
  authenticated = false,
  authLoading = false,
  soundMuted = false,
  animationsEnabled = true,
  hapticsEnabled = true,
  audioManager = null,
  onToggleSound,
  onToggleAnimations,
  onExchangeSuccess,
  onMenuClick,
  renderCardActions = null,
  revealSuspended = false,
  serverOffsetMs = 0,
  incomingHandoff = null,
  onClearHandoff
}) {
  const [clientNowMs, setClientNowMs] = useState(0);
  const [targetEventId, setTargetEventId] = useState('');
  const [recipe, setRecipe] = useState('pool_b');
  const [selectedIds, setSelectedIds] = useState([]);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [celebrationData, setCelebrationData] = useState(null);

  const sectionRef = useRef(null);
  const isSubmittingRef = useRef(false);
  const idemKeyRef = useRef({ signature: '', key: null });

  useEffect(() => {
    setClientNowMs(Date.now() + (Number.isFinite(serverOffsetMs) ? serverOffsetMs : 0));
  }, [serverOffsetMs]);

  // Active, non-paused, non-expired events only (exclude Old, Upcoming, Paused).
  const eligibleEvents = useMemo(
    () => (Array.isArray(events) ? events.filter((evt) => isEventExchangeEligible(evt, clientNowMs)) : []),
    [clientNowMs, events]
  );

  useEffect(() => {
    if (eligibleEvents.length === 0) {
      setTargetEventId('');
      return;
    }
    if (!eligibleEvents.some((evt) => String(evt.id) === String(targetEventId))) {
      setTargetEventId(String(eligibleEvents[0].id));
    }
  }, [eligibleEvents, targetEventId]);

  const selectedEvent = useMemo(
    () => eligibleEvents.find((evt) => String(evt.id) === String(targetEventId)) || null,
    [eligibleEvents, targetEventId]
  );

  // Preload event detail for guest execution & accurate Max OVR verification.
  useEffect(() => {
    if (!selectedEvent?.slug || typeof onEnsureEventDetail !== 'function') return;
    if (detailCache?.[selectedEvent.slug]) return;
    if (!authenticated || getMaxOvrCountForEvent(selectedEvent, detailCache) === null) {
      onEnsureEventDetail(selectedEvent.slug);
    }
  }, [authenticated, detailCache, onEnsureEventDetail, selectedEvent]);

  const maxOvrCount = useMemo(
    () => getMaxOvrCountForEvent(selectedEvent, detailCache),
    [detailCache, selectedEvent]
  );
  const maxOvrDisabled = maxOvrCount === 0;

  // Prune any selected IDs that are no longer active in inventory or ineligible for current recipe.
  useEffect(() => {
    const validById = new Map();
    for (const item of inventory) {
      if (item && item.id && isFodderEligible(recipe, item)) {
        validById.set(String(item.id), item);
      }
    }
    setSelectedIds((prev) => {
      const next = prev.filter((id) => validById.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [inventory, recipe]);

  // Consume "Send to Exchange" handoff from CollectionTab.
  useEffect(() => {
    if (!incomingHandoff || !Array.isArray(incomingHandoff.items) || incomingHandoff.items.length === 0) {
      return;
    }

    const rawItems = incomingHandoff.items;
    const poolAItems = rawItems.filter((item) => String(item?.pool || '').toUpperCase() === 'A');
    const poolBItems = rawItems.filter((item) => String(item?.pool || '').toUpperCase() === 'B');
    const poolCItems = rawItems.filter((item) => String(item?.pool || '').toUpperCase() === 'C');

    let nextRecipe = 'pool_b';
    let nextIds = [];
    let skipped = 0;

    if (poolAItems.length > 0 && poolBItems.length > 0 && poolCItems.length === 0 && !maxOvrDisabled) {
      nextRecipe = 'max_ovr';
      const pickedA = poolAItems.slice(0, EXCHANGE_RECIPES.max_ovr.requiredA).map((i) => String(i.id));
      const pickedB = poolBItems.slice(0, EXCHANGE_RECIPES.max_ovr.requiredB).map((i) => String(i.id));
      nextIds = [...pickedA, ...pickedB];
      skipped = rawItems.length - nextIds.length;
    } else if ((poolAItems.length > 0 || poolBItems.length > 0) && poolAItems.length + poolBItems.length >= poolCItems.length) {
      nextRecipe = 'pool_a';
      nextIds = [...poolBItems, ...poolAItems]
        .slice(0, EXCHANGE_RECIPES.pool_a.requiredBOrHigher)
        .map((i) => String(i.id));
      skipped = rawItems.length - nextIds.length;
    } else if (poolCItems.length > 0) {
      nextRecipe = 'pool_b';
      nextIds = poolCItems
        .slice(0, EXCHANGE_RECIPES.pool_b.requiredC)
        .map((i) => String(i.id));
      skipped = rawItems.length - nextIds.length;
    } else {
      skipped = rawItems.length;
    }

    setRecipe(nextRecipe);
    setSelectedIds(nextIds);
    setErrorMsg('');
    if (nextIds.length > 0) {
      setInfoMsg(
        skipped > 0
          ? `Loaded ${nextIds.length} eligible card${nextIds.length === 1 ? '' : 's'} into ${RECIPE_META[nextRecipe].title} (${skipped} incompatible or extra skipped).`
          : `Loaded ${nextIds.length} card${nextIds.length === 1 ? '' : 's'} into ${RECIPE_META[nextRecipe].title}.`
      );
    } else {
      setErrorMsg('Selected cards are not eligible exchange fodder (only Pool A, B, or C cards can be exchanged).');
    }

    if (typeof onClearHandoff === 'function') {
      onClearHandoff();
    }

    const prefersReduced = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    sectionRef.current?.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth', block: 'start' });
  }, [incomingHandoff, maxOvrDisabled, onClearHandoff]);

  const inventoryById = useMemo(() => {
    const map = new Map();
    for (const item of inventory) {
      if (item && item.id) map.set(String(item.id), item);
    }
    return map;
  }, [inventory]);

  const eligibleFodder = useMemo(
    () => inventory.filter((item) => isFodderEligible(recipe, item)),
    [inventory, recipe]
  );

  const eligiblePoolA = useMemo(
    () => eligibleFodder.filter((item) => String(item.pool).toUpperCase() === 'A'),
    [eligibleFodder]
  );

  const eligiblePoolB = useMemo(
    () => eligibleFodder.filter((item) => String(item.pool).toUpperCase() === 'B'),
    [eligibleFodder]
  );

  const selectedItems = useMemo(
    () => selectedIds.map((id) => inventoryById.get(id)).filter(Boolean),
    [inventoryById, selectedIds]
  );

  const selectedPoolA = useMemo(
    () => selectedItems.filter((item) => String(item.pool).toUpperCase() === 'A'),
    [selectedItems]
  );

  const selectedPoolB = useMemo(
    () => selectedItems.filter((item) => String(item.pool).toUpperCase() === 'B'),
    [selectedItems]
  );

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const recipeMeta = RECIPE_META[recipe];
  const recipeSpec = EXCHANGE_RECIPES[recipe];

  const handleSelectRecipe = (nextRecipe) => {
    if (nextRecipe === recipe) return;
    if (typeof onMenuClick === 'function') onMenuClick();
    setRecipe(nextRecipe);
    setSelectedIds([]);
    setErrorMsg('');
    setInfoMsg('');
    setConfirmOpen(false);
  };

  const handleToggleCard = (item) => {
    const id = String(item.id);
    const pool = String(item.pool || '').toUpperCase();
    setErrorMsg('');
    setInfoMsg('');

    if (selectedIds.includes(id)) {
      setSelectedIds(selectedIds.filter((x) => x !== id));
      return;
    }

    if (recipe === 'pool_b') {
      if (selectedIds.length >= recipeSpec.requiredC) {
        setErrorMsg(`Pool B Exchange accepts exactly ${recipeSpec.requiredC} Pool C cards.`);
        return;
      }
      setSelectedIds([...selectedIds, id]);
      return;
    }

    if (recipe === 'pool_a') {
      if (selectedIds.length >= recipeSpec.requiredBOrHigher) {
        setErrorMsg(`Pool A Exchange accepts exactly ${recipeSpec.requiredBOrHigher} Pool B or A cards.`);
        return;
      }
      setSelectedIds([...selectedIds, id]);
      return;
    }

    // max_ovr enforces separate Pool A (max 2) and Pool B (max 5) caps.
    const currentA = selectedIds.filter((x) => String(inventoryById.get(x)?.pool || '').toUpperCase() === 'A').length;
    const currentB = selectedIds.filter((x) => String(inventoryById.get(x)?.pool || '').toUpperCase() === 'B').length;
    if (pool === 'A' && currentA >= recipeSpec.requiredA) {
      setErrorMsg(`Pool A slots are full (${recipeSpec.requiredA}/${recipeSpec.requiredA}). Remove a Pool A card first.`);
      return;
    }
    if (pool === 'B' && currentB >= recipeSpec.requiredB) {
      setErrorMsg(`Pool B slots are full (${recipeSpec.requiredB}/${recipeSpec.requiredB}). Remove a Pool B card first.`);
      return;
    }
    setSelectedIds([...selectedIds, id]);
  };

  const handleAutoFill = () => {
    if (typeof onMenuClick === 'function') onMenuClick();
    setErrorMsg('');
    const picked = autoSelectLowestFodder({ recipe, inventoryItems: inventory }).map(String);
    setSelectedIds(picked);

    if (recipe === 'pool_b') {
      const missing = recipeSpec.requiredC - picked.length;
      setInfoMsg(
        missing > 0
          ? `Auto-filled ${picked.length}/${recipeSpec.requiredC} lowest OVR Pool C cards — need ${missing} more.`
          : `Auto-filled ${picked.length}/${recipeSpec.requiredC} lowest OVR Pool C cards.`
      );
    } else if (recipe === 'pool_a') {
      const missing = recipeSpec.requiredBOrHigher - picked.length;
      setInfoMsg(
        missing > 0
          ? `Auto-filled ${picked.length}/${recipeSpec.requiredBOrHigher} lowest OVR cards — need ${missing} more Pool B/A cards.`
          : `Auto-filled ${picked.length}/${recipeSpec.requiredBOrHigher} lowest OVR Pool B/A cards.`
      );
    } else {
      const aPicked = picked.filter((id) => String(inventoryById.get(id)?.pool || '').toUpperCase() === 'A').length;
      const bPicked = picked.filter((id) => String(inventoryById.get(id)?.pool || '').toUpperCase() === 'B').length;
      if (aPicked < recipeSpec.requiredA || bPicked < recipeSpec.requiredB) {
        setInfoMsg(
          `Auto-filled Pool A (${aPicked}/${recipeSpec.requiredA}) and Pool B (${bPicked}/${recipeSpec.requiredB}) — add missing cards to exchange.`
        );
      } else {
        setInfoMsg(`Auto-filled lowest OVR fodder: Pool A (${aPicked}/2) and Pool B (${bPicked}/5).`);
      }
    }
  };

  const validation = useMemo(() => {
    if (!selectedEvent) {
      return { ok: false, error: 'Select an active reward event first.' };
    }
    return validateExchangeSelection({
      recipe,
      selectedItems,
      targetRevision: {
        status: selectedEvent.status,
        startAt: selectedEvent.startAt,
        expiresAt: selectedEvent.expiresAt,
        ...(maxOvrCount !== null ? { maxOvrCount } : {})
      },
      now: clientNowMs > 0 ? new Date(clientNowMs) : new Date()
    });
  }, [clientNowMs, maxOvrCount, recipe, selectedEvent, selectedItems]);

  const executeExchangeNow = useCallback(async () => {
    if (!selectedEvent || isSubmittingRef.current || authLoading) return;
    if (!validation.ok) {
      setErrorMsg(validation.error || 'Selection is not valid for this exchange.');
      return;
    }

    const sortedIds = selectedIds.slice().sort();
    const signature = `${selectedEvent.id}:${recipe}:${sortedIds.join(',')}`;

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setErrorMsg('');
    setInfoMsg('');

    try {
      audioManager?.unlock?.();
      if (typeof onMenuClick === 'function') onMenuClick();

      let res;
      if (authenticated) {
        if (idemKeyRef.current.signature !== signature || !idemKeyRef.current.key) {
          idemKeyRef.current = {
            signature,
            key: createIdempotencyKey()
          };
        }
        res = await executeExchangeRequest({
          targetEventId: selectedEvent.id,
          recipe,
          itemIds: sortedIds,
          idempotencyKey: idemKeyRef.current.key
        });
        if (res.ok || !isRetryableError(res)) {
          idemKeyRef.current = { signature: '', key: null };
        }
      } else {
        let detail = detailCache?.[selectedEvent.slug] || null;
        if (!detail && typeof onEnsureEventDetail === 'function') {
          detail = await onEnsureEventDetail(selectedEvent.slug);
        }
        if (!detail || !detail.revision || !Array.isArray(detail.players)) {
          setErrorMsg('Unable to load reward event players right now. Please try again.');
          return;
        }
        res = guestExecuteExchange({
          targetEvent: detail.event || selectedEvent,
          targetRevision: detail.revision,
          targetPlayers: detail.players,
          recipe,
          itemIds: sortedIds
        });
      }

      if (!res.ok) {
        setErrorMsg(res.error || 'Exchange failed. Please try again.');
        return;
      }

      const data = res.data;
      const rewardItem = data?.rewardItem || {};
      const rewardSourceLabel = rewardItem.sourceLabel || formatCardSourceLabel({
        acquiredVia: recipeMeta.acquiredVia
      });

      setConfirmOpen(false);
      setSelectedIds([]);
      setInfoMsg('');

      if (typeof onExchangeSuccess === 'function') {
        onExchangeSuccess(data);
      }

      const celebrationPull = {
        ...rewardItem,
        id: rewardItem.id,
        inventoryItemId: rewardItem.id,
        playerId: rewardItem.playerId,
        ovr: Number(rewardItem.ovr) || 0,
        position: rewardItem.position || '',
        pool: rewardItem.pool || recipeSpec.rewardPool,
        isTradable: Boolean(rewardItem.isTradable),
        isDuplicate: Boolean(data?.isDuplicate),
        sourceLabel: rewardSourceLabel,
        acquiredVia: recipeMeta.acquiredVia,
        triggerReason: 'exchange',
        cardSnapshot: rewardItem.cardSnapshot || null
      };

      setCelebrationData({
        key: `exchange:${recipe}:${rewardItem.id || Date.now()}`,
        title: `${selectedEvent.name} Exchange`,
        subtitle: recipeMeta.rewardLabel,
        tier: recipeMeta.rewardTier,
        pulls: [celebrationPull]
      });

      if (hapticsEnabled && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(recipeMeta.rewardTier === 'A' ? [30, 40, 30] : 22);
      }
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  }, [
    audioManager,
    authLoading,
    authenticated,
    detailCache,
    hapticsEnabled,
    onEnsureEventDetail,
    onExchangeSuccess,
    onMenuClick,
    recipe,
    recipeMeta,
    recipeSpec,
    selectedEvent,
    selectedIds,
    validation
  ]);

  const handleExchangeClick = () => {
    if (!validation.ok || isSubmitting || authLoading) return;
    if (recipeMeta.requiresConfirm) {
      if (typeof onMenuClick === 'function') onMenuClick();
      setErrorMsg('');
      setConfirmOpen(true);
    } else {
      executeExchangeNow();
    }
  };

  const renderSlotGroup = (label, items, requiredCount, accentClass) => {
    const emptySlots = Math.max(0, requiredCount - items.length);
    return (
      <div className={`${styles.exchangeSlotGroup} ${accentClass}`}>
        <div className={styles.exchangeSlotGroupHeader}>
          <span className={styles.exchangeSlotGroupTitle}>
            {label} ({items.length}/{requiredCount})
          </span>
          {items.length === requiredCount ? (
            <span className={styles.exchangeReadyPill}>Ready</span>
          ) : (
            <span className={styles.exchangeNeededPill}>Need {emptySlots}</span>
          )}
        </div>
        <div className={styles.exchangeSlotsRow}>
          {items.map((item) => (
            <button
              key={String(item.id)}
              type="button"
              className={styles.exchangeFilledSlot}
              aria-label={`Remove ${getItemName(item)} (${item.ovr} OVR) from exchange`}
              onClick={() => handleToggleCard(item)}
            >
              <span className={styles.exchangeSlotOvr}>{item.ovr}</span>
              <span className={styles.exchangeSlotName}>{getItemName(item)}</span>
              <span className={styles.exchangeSlotX} aria-hidden="true">×</span>
            </button>
          ))}
          {Array.from({ length: emptySlots }).map((_, idx) => (
            <div key={`empty-${label}-${idx}`} className={styles.exchangeEmptySlot} aria-hidden="true">
              +
            </div>
          ))}
        </div>
      </div>
    );
  };

  const renderFodderCard = (item) => {
    const id = String(item.id);
    const isSelected = selectedIdSet.has(id);
    const name = getItemName(item);
    const pos = getItemPosition(item) || '—';
    const pool = String(item.pool || '').toUpperCase();
    return (
      <button
        key={id}
        type="button"
        className={`${styles.fodderCard} ${isSelected ? styles.fodderCardSelected : ''}`}
        aria-pressed={isSelected}
        aria-label={`${isSelected ? 'Deselect' : 'Select'} ${name}, ${item.ovr} OVR ${pos}, Pool ${pool}`}
        onClick={() => handleToggleCard(item)}
      >
        {isSelected ? <span className={styles.fodderCheckBadge}>Selected</span> : null}
        <PackCardArt snapshot={getItemSnapshot(item)} size="sm" poolLabel={pool} showUntradable={false} />
        <span className={styles.fodderName} title={name}>{name}</span>
        <span className={styles.fodderMeta}>{item.ovr} · {pos}</span>
      </button>
    );
  };

  return (
    <section
      id="extra-time-exchange"
      ref={sectionRef}
      className={styles.exchangeSection}
      aria-label="Cross-event player exchanges"
    >
      <header className={styles.exchangeHeader}>
        <div>
          <h2 className={styles.etTitle}>Player Exchanges</h2>
          <p className={styles.etSubtitle}>
            Trade duplicate or unused fodder into any active event reward. <strong>0 vouchers · Pity counters unchanged.</strong>
          </p>
        </div>

        <label className={styles.rewardEventField}>
          <span className={styles.rewardEventLabel}>REWARD EVENT</span>
          <select
            className={styles.filterSelect}
            value={targetEventId}
            disabled={eligibleEvents.length === 0 || isSubmitting}
            onChange={(e) => {
              if (typeof onMenuClick === 'function') onMenuClick();
              setTargetEventId(e.target.value);
              setErrorMsg('');
            }}
          >
            {eligibleEvents.length === 0 ? (
              <option value="">No active events</option>
            ) : (
              eligibleEvents.map((evt) => (
                <option key={evt.id} value={evt.id}>
                  {evt.name}
                </option>
              ))
            )}
          </select>
        </label>
      </header>

      {eligibleEvents.length === 0 ? (
        <div className={styles.emptyBox}>
          Exchanges require an active, non-paused event. Check back when a live draft event is open.
        </div>
      ) : (
        <>
          {/* 3 Recipe Selector Cards */}
          <div className={styles.recipeGrid} role="radiogroup" aria-label="Exchange recipes">
            {RECIPE_ORDER.map((key) => {
              const meta = RECIPE_META[key];
              const isActive = recipe === key;
              const disabled = key === 'max_ovr' && maxOvrDisabled;
              return (
                <button
                  key={key}
                  type="button"
                  role="radio"
                  aria-checked={isActive}
                  disabled={disabled}
                  className={`${styles.recipeCard} ${isActive ? styles.recipeCardActive : ''} ${
                    disabled ? styles.recipeCardDisabled : ''
                  }`}
                  onClick={() => handleSelectRecipe(key)}
                >
                  <div className={styles.recipeCardTop}>
                    <span className={styles.recipeTitle}>{meta.title}</span>
                    {meta.requiresConfirm ? (
                      <span className={styles.confirmRequiredTag}>Confirm</span>
                    ) : null}
                  </div>
                  <span className={styles.recipeCost}>{meta.costLabel}</span>
                  <span className={styles.recipeReward}>→ {meta.rewardLabel}</span>
                  {disabled ? (
                    <span className={styles.recipeDisabledReason}>No Max OVR reward configured</span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {recipe === 'max_ovr' && maxOvrDisabled ? (
            <div className={styles.pausedBanner} role="alert">
              No Max OVR reward configured for {selectedEvent?.name || 'this event'}. Choose a different reward event or switch recipes.
            </div>
          ) : null}

          {/* Slot Groups */}
          <div className={styles.exchangeSlotsArea}>
            {recipe === 'max_ovr' ? (
              <div className={styles.maxOvrSlotGroups}>
                {renderSlotGroup('Pool A', selectedPoolA, recipeSpec.requiredA, styles.slotGroupA)}
                {renderSlotGroup('Pool B', selectedPoolB, recipeSpec.requiredB, styles.slotGroupB)}
              </div>
            ) : recipe === 'pool_a' ? (
              renderSlotGroup('Pool B / Pool A', selectedItems, recipeSpec.requiredBOrHigher, styles.slotGroupB)
            ) : (
              renderSlotGroup('Pool C', selectedItems, recipeSpec.requiredC, styles.slotGroupC)
            )}
          </div>

          {/* Controls */}
          <div className={styles.exchangeActionsBar}>
            <div className={styles.exchangeActionLeft}>
              <button
                type="button"
                className={styles.secondaryActionBtn}
                disabled={eligibleFodder.length === 0 || isSubmitting}
                onClick={handleAutoFill}
              >
                Auto-fill lowest OVR
              </button>
              {selectedIds.length > 0 ? (
                <button
                  type="button"
                  className={styles.ghostBtn}
                  disabled={isSubmitting}
                  onClick={() => {
                    if (typeof onMenuClick === 'function') onMenuClick();
                    setSelectedIds([]);
                    setErrorMsg('');
                    setInfoMsg('');
                  }}
                >
                  Clear slots
                </button>
              ) : null}
              <span className={styles.eligibleCountText}>
                {recipe === 'max_ovr'
                  ? `${eligiblePoolA.length} Pool A · ${eligiblePoolB.length} Pool B eligible`
                  : `${eligibleFodder.length} eligible card${eligibleFodder.length === 1 ? '' : 's'}`}
              </span>
            </div>

            <button
              type="button"
              className={`${styles.openBtn} ${styles.openBtnPrimary} ${styles.exchangeSubmitBtn}`}
              disabled={!validation.ok || isSubmitting || authLoading || (recipe === 'max_ovr' && maxOvrDisabled)}
              onClick={handleExchangeClick}
            >
              <span>
                {isSubmitting ? 'Exchanging…' : `Exchange for ${recipeMeta.shortLabel}`}
              </span>
              <span className={styles.openBtnCost}>0 vouchers · Pity unchanged</span>
            </button>
          </div>

          {infoMsg ? (
            <div className={styles.inlineInfoNote} role="status">{infoMsg}</div>
          ) : null}
          {errorMsg ? (
            <div className={styles.openError} role="alert">{errorMsg}</div>
          ) : null}

          {/* Eligible Fodder Picker (ineligible cards strictly hidden) */}
          <div className={styles.fodderArea}>
            {recipe === 'max_ovr' ? (
              <div className={styles.maxOvrFodderSplit}>
                <div className={styles.fodderGroup}>
                  <h3 className={styles.fodderGroupHeading}>Pool A Fodder ({eligiblePoolA.length})</h3>
                  {eligiblePoolA.length === 0 ? (
                    <div className={styles.emptyBox}>No Pool A cards in your collection yet.</div>
                  ) : (
                    <div className={styles.fodderGrid}>
                      {eligiblePoolA.map(renderFodderCard)}
                    </div>
                  )}
                </div>

                <div className={styles.fodderGroup}>
                  <h3 className={styles.fodderGroupHeading}>Pool B Fodder ({eligiblePoolB.length})</h3>
                  {eligiblePoolB.length === 0 ? (
                    <div className={styles.emptyBox}>No Pool B cards in your collection yet.</div>
                  ) : (
                    <div className={styles.fodderGrid}>
                      {eligiblePoolB.map(renderFodderCard)}
                    </div>
                  )}
                </div>
              </div>
            ) : eligibleFodder.length === 0 ? (
              <div className={styles.emptyBox}>
                No eligible cards for {recipeMeta.title}. Only {recipe === 'pool_b' ? 'Pool C' : 'Pool B or Pool A'} cards appear here.
              </div>
            ) : (
              <div className={styles.fodderGrid}>
                {eligibleFodder.map(renderFodderCard)}
              </div>
            )}
          </div>
        </>
      )}

      {/* Confirmation Modal for Pool A and Max OVR */}
      {confirmOpen && selectedEvent ? (
        <ExchangeConfirmModal
          eventName={selectedEvent.name}
          recipeMeta={recipeMeta}
          selectedItems={selectedItems}
          isSubmitting={isSubmitting}
          errorText={errorMsg}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={executeExchangeNow}
        />
      ) : null}

      {/* Single-Card Celebration Reveal Modal on Exchange Completion */}
      <PackRevealModal
        key={celebrationData?.key || 'exchange-celebration-closed'}
        open={Boolean(celebrationData)}
        revealKey={celebrationData?.key || ''}
        mode="single"
        title={celebrationData?.title || 'Exchange Reward'}
        subtitle={celebrationData?.subtitle || 'Reward Unlocked'}
        pulls={celebrationData?.pulls || []}
        celebrationTier={celebrationData?.tier || 'B'}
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
