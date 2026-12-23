'use client';

import { useEffect, useId, useRef, useState } from 'react';
import {
  DAILY_VOUCHER_GRANT,
  MAX_INVENTORY_ITEMS,
  MAX_VOUCHERS,
  WELCOME_VOUCHERS
} from '../../../src/lib/pack-opener/constants.mjs';
import { getNextUtcResetIso } from '../../../src/lib/pack-opener/wallet.mjs';
import { CollectionIcon } from './PackCardArt';
import styles from './PackOpener.module.css';

const UTC_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatUtcResetLabel(isoString) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return '00:00 UTC';
  }
  const month = UTC_MONTHS[date.getUTCMonth()];
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${month} ${day}, 00:00 UTC`;
}

function formatCountdownHms(remainingMs) {
  const totalSeconds = Math.max(0, Math.floor(remainingMs / 1000));
  const hours = String(Math.floor(totalSeconds / 3600)).padStart(2, '0');
  const minutes = String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, '0');
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

export default function PackOpenerHud({
  wallet,
  activeInventoryCount = 0,
  maxInventoryItems = MAX_INVENTORY_ITEMS,
  soundMuted = false,
  animationsEnabled = true,
  hapticsEnabled = true,
  onToggleSound,
  onToggleAnimations,
  onToggleHaptics,
  onOpenCollection,
  onMenuClick,
  serverOffsetMs = 0,
  nextGrantAtUtc = null,
  onUtcRollover
}) {
  const [openPopover, setOpenPopover] = useState(null);
  const [clockState, setClockState] = useState(null);
  const hudRef = useRef(null);
  const lastTargetRef = useRef(null);
  const voucherInfoBtnRef = useRef(null);
  const collectionInfoBtnRef = useRef(null);
  const voucherPopoverId = useId();
  const collectionPopoverId = useId();

  const maxVouchers = Number.isFinite(Number(wallet?.maxVouchers))
    ? Number(wallet.maxVouchers)
    : MAX_VOUCHERS;
  const dailyGrant = Number.isFinite(Number(wallet?.dailyGrant))
    ? Number(wallet.dailyGrant)
    : DAILY_VOUCHER_GRANT;
  const balance = Number.isFinite(Number(wallet?.vouchersRemaining))
    ? Math.max(0, Math.floor(Number(wallet.vouchersRemaining)))
    : 0;
  const isUnlimited = Boolean(wallet?.isUnlimitedVouchers);
  const walletFull = !isUnlimited && balance >= maxVouchers;

  // Compute countdown strictly on the client after hydration to match MarketRefreshTimer pattern.
  useEffect(() => {
    const computeTick = () => {
      const nowMs = Date.now() + (Number.isFinite(serverOffsetMs) ? serverOffsetMs : 0);
      const parsedNext = nextGrantAtUtc ? Date.parse(String(nextGrantAtUtc)) : NaN;
      const fallbackNextIso = getNextUtcResetIso(new Date(nowMs));
      const fallbackNextMs = Date.parse(fallbackNextIso);
      const targetMs = Number.isFinite(parsedNext) && parsedNext > nowMs ? parsedNext : fallbackNextMs;
      const targetIso = targetMs === parsedNext ? String(nextGrantAtUtc) : fallbackNextIso;

      if (lastTargetRef.current && targetIso !== lastTargetRef.current && nowMs >= Date.parse(lastTargetRef.current)) {
        lastTargetRef.current = targetIso;
        if (typeof onUtcRollover === 'function') {
          onUtcRollover();
        }
      } else if (!lastTargetRef.current) {
        lastTargetRef.current = targetIso;
      }

      setClockState({
        countdown: formatCountdownHms(targetMs - nowMs),
        resetLabel: formatUtcResetLabel(targetIso)
      });
    };

    computeTick();
    const timer = window.setInterval(computeTick, 1000);
    return () => window.clearInterval(timer);
  }, [nextGrantAtUtc, onUtcRollover, serverOffsetMs]);

  useEffect(() => {
    if (!openPopover) return undefined;

    const handlePointerDown = (event) => {
      if (hudRef.current && !hudRef.current.contains(event.target)) {
        setOpenPopover(null);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        const activeTrigger = openPopover === 'vouchers'
          ? voucherInfoBtnRef.current
          : collectionInfoBtnRef.current;
        setOpenPopover(null);
        activeTrigger?.focus();
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openPopover]);

  const togglePopover = (key) => {
    if (typeof onMenuClick === 'function') onMenuClick();
    setOpenPopover((prev) => (prev === key ? null : key));
  };

  const resetLine = isUnlimited
    ? 'Unlimited tester account · No voucher or daily pick limits'
    : clockState
      ? (walletFull
          ? `Wallet full (${maxVouchers}/${maxVouchers}) · Spend before ${clockState.resetLabel} to claim +${dailyGrant}`
          : `Next +${dailyGrant} in ${clockState.countdown} · ${clockState.resetLabel}`)
      : (walletFull
          ? `Wallet full (${maxVouchers}/${maxVouchers}) · Spend before 00:00 UTC to claim +${dailyGrant}`
          : `Next +${dailyGrant} in --:--:-- · 00:00 UTC`);

  return (
    <section
      ref={hudRef}
      className={styles.hud}
      aria-label="Pack opener wallet and preferences"
    >
      <div className={styles.hudResources}>
        <div className={styles.hudPillWrap}>
          <div className={`${styles.voucherPill} ${walletFull ? styles.voucherPillFull : ''}`}>
            <div className={styles.voucherTopRow}>
              <svg
                className={styles.voucherIcon}
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z" />
                <path d="M13 5v2" />
                <path d="M13 17v2" />
                <path d="M13 11v2" />
              </svg>
              <span className={styles.voucherCount}>
                {isUnlimited ? '∞' : `${balance}/${maxVouchers}`}
              </span>
              <span className={styles.collectionPillLabel}>
                {isUnlimited ? 'Unlimited' : 'Vouchers'}
              </span>
            </div>
            <div className={styles.voucherResetLine} aria-live="off">
              {resetLine}
            </div>
          </div>

          <button
            ref={voucherInfoBtnRef}
            type="button"
            className={styles.infoBtn}
            aria-label="Voucher rules info"
            aria-expanded={openPopover === 'vouchers'}
            aria-controls={voucherPopoverId}
            onClick={() => togglePopover('vouchers')}
          >
            i
          </button>

          {openPopover === 'vouchers' ? (
            <div
              id={voucherPopoverId}
              role="dialog"
              aria-label="Voucher rules"
              className={styles.popover}
            >
              <div className={styles.popoverHeader}>
                <h3 className={styles.popoverTitle}>How Draft Vouchers Work</h3>
                <button
                  type="button"
                  className={styles.popoverClose}
                  aria-label="Close voucher rules"
                  onClick={() => setOpenPopover(null)}
                >
                  ×
                </button>
              </div>
              <ul className={styles.popoverList}>
                <li>Welcome bonus: <strong>{WELCOME_VOUCHERS}</strong> vouchers once for every new player.</li>
                <li>Daily grant: <strong>+{dailyGrant}</strong> on your first visit each UTC day (00:00 UTC reset).</li>
                <li>Missed days do <strong>not</strong> stack—claim once per UTC day.</li>
                <li><strong>No Thursday wipe:</strong> unused vouchers carry over up to <strong>{maxVouchers}</strong> max.</li>
                <li>At {maxVouchers}/{maxVouchers}, spend vouchers before 00:00 UTC to receive the next +{dailyGrant} grant.</li>
              </ul>
            </div>
          ) : null}
        </div>

        <div className={styles.hudPillWrap}>
          <button
            type="button"
            className={styles.collectionPillBtn}
            onClick={() => {
              if (typeof onMenuClick === 'function') onMenuClick();
              if (typeof onOpenCollection === 'function') onOpenCollection();
            }}
          >
            <CollectionIcon className={styles.collectionPillIcon} size={17} />
            <span>
              {activeInventoryCount}/{maxInventoryItems}
            </span>
            <span className={styles.collectionPillLabel}>Collection</span>
          </button>

          <button
            ref={collectionInfoBtnRef}
            type="button"
            className={styles.infoBtn}
            aria-label="Collection limit info"
            aria-expanded={openPopover === 'collection'}
            aria-controls={collectionPopoverId}
            onClick={() => togglePopover('collection')}
          >
            i
          </button>

          {openPopover === 'collection' ? (
            <div
              id={collectionPopoverId}
              role="dialog"
              aria-label="Collection rules"
              className={styles.popover}
            >
              <div className={styles.popoverHeader}>
                <h3 className={styles.popoverTitle}>Collection Capacity ({maxInventoryItems})</h3>
                <button
                  type="button"
                  className={styles.popoverClose}
                  aria-label="Close collection rules"
                  onClick={() => setOpenPopover(null)}
                >
                  ×
                </button>
              </div>
              <ul className={styles.popoverList}>
                <li>You can hold up to <strong>{maxInventoryItems}</strong> active cards in My Collection.</li>
                <li>If opening a pack would exceed {maxInventoryItems}, delete cards or use Exchanges first.</li>
                <li>Cards stay permanently in your collection across weekly UTC resets.</li>
              </ul>
            </div>
          ) : null}
        </div>
      </div>

      <div className={styles.hudToggles} role="group" aria-label="Experience settings">
        <button
          type="button"
          className={styles.toggleBtn}
          aria-pressed={!soundMuted}
          onClick={() => {
            if (typeof onToggleSound === 'function') onToggleSound();
          }}
        >
          <span>Sound</span>
          <span className={styles.toggleState}>{soundMuted ? 'Off' : 'On'}</span>
        </button>

        <button
          type="button"
          className={styles.toggleBtn}
          aria-pressed={animationsEnabled}
          onClick={() => {
            if (typeof onMenuClick === 'function') onMenuClick();
            if (typeof onToggleAnimations === 'function') onToggleAnimations();
          }}
        >
          <span>Animations</span>
          <span className={styles.toggleState}>{animationsEnabled ? 'On' : 'Off'}</span>
        </button>

        <button
          type="button"
          className={styles.toggleBtn}
          aria-pressed={hapticsEnabled}
          onClick={() => {
            if (typeof onMenuClick === 'function') onMenuClick();
            if (typeof onToggleHaptics === 'function') onToggleHaptics();
          }}
        >
          <span>Haptics</span>
          <span className={styles.toggleState}>{hapticsEnabled ? 'On' : 'Off'}</span>
        </button>
      </div>
    </section>
  );
}
