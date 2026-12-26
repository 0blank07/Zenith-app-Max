'use client';

import { useEffect, useId, useRef, useState } from 'react';
import {
  DAILY_VOUCHER_GRANT,
  MAX_INVENTORY_ITEMS,
  MAX_VOUCHERS,
  WELCOME_VOUCHERS
} from '../../../src/lib/pack-opener/constants.mjs';
import { getNextUtcResetIso } from '../../../src/lib/pack-opener/wallet.mjs';
import {
  CollectionIcon,
  HapticsOffIcon,
  HapticsOnIcon,
  MotionOffIcon,
  MotionOnIcon,
  SoundOffIcon,
  SoundOnIcon,
  TicketIcon
} from './PackCardArt';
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
  const voucherPopoverId = useId();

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
        setOpenPopover(null);
        voucherInfoBtnRef.current?.focus();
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
    ? 'Unlimited'
    : clockState
      ? (walletFull ? 'Full' : `+${dailyGrant} · ${clockState.countdown}`)
      : (walletFull ? 'Full' : `+${dailyGrant} · 00:00 UTC`);

  const resetTitle = isUnlimited
    ? 'Unlimited tester account · No voucher or daily pick limits'
    : clockState
      ? (walletFull
          ? `Wallet full (${maxVouchers}/${maxVouchers}) · Spend before ${clockState.resetLabel} to claim +${dailyGrant}`
          : `Next +${dailyGrant} vouchers in ${clockState.countdown} (${clockState.resetLabel})`)
      : 'Daily vouchers reset at 00:00 UTC';

  return (
    <section
      ref={hudRef}
      className={styles.hud}
      aria-label="Pack opener wallet and preferences"
    >
      <div className={styles.hudResources}>
        <div className={styles.hudPillWrap}>
          <button
            ref={voucherInfoBtnRef}
            type="button"
            className={`${styles.voucherPill} ${walletFull ? styles.voucherPillFull : ''}`}
            title={resetTitle}
            aria-label={`Vouchers: ${isUnlimited ? 'Unlimited' : `${balance} of ${maxVouchers}`}. Tap for rules.`}
            aria-expanded={openPopover === 'vouchers'}
            aria-controls={voucherPopoverId}
            onClick={() => togglePopover('vouchers')}
          >
            <TicketIcon className={styles.voucherIcon} size={14} />
            <span className={styles.voucherCount}>
              {isUnlimited ? '∞' : `${balance}/${maxVouchers}`}
            </span>
            <span className={styles.voucherResetLine} aria-live="off">
              {resetLine}
            </span>
          </button>

          {openPopover === 'vouchers' ? (
            <div
              id={voucherPopoverId}
              role="dialog"
              aria-label="Voucher and collection rules"
              className={styles.popover}
            >
              <div className={styles.popoverHeader}>
                <h3 className={styles.popoverTitle}>Rules &amp; Reset</h3>
                <button
                  type="button"
                  className={styles.popoverClose}
                  aria-label="Close rules"
                  onClick={() => setOpenPopover(null)}
                >
                  ×
                </button>
              </div>
              <ul className={styles.popoverList}>
                <li>
                  {isUnlimited
                    ? 'Unlimited tester account enabled.'
                    : clockState
                      ? `Next +${dailyGrant} in ${clockState.countdown} (${clockState.resetLabel}).`
                      : `Next +${dailyGrant} at 00:00 UTC.`}
                </li>
                <li>Welcome bonus: <strong>{WELCOME_VOUCHERS}</strong> once · cap <strong>{maxVouchers}</strong>.</li>
                <li>Missed days do not stack · no Thursday wipe.</li>
                <li>Collection cap: <strong>{maxInventoryItems}</strong> active cards.</li>
              </ul>
            </div>
          ) : null}
        </div>

        <button
          type="button"
          className={styles.collectionPillBtn}
          aria-label={`Open My Collection (${activeInventoryCount} of ${maxInventoryItems})`}
          title={`My Collection (${activeInventoryCount}/${maxInventoryItems})`}
          onClick={() => {
            if (typeof onMenuClick === 'function') onMenuClick();
            if (typeof onOpenCollection === 'function') onOpenCollection();
          }}
        >
          <CollectionIcon className={styles.collectionPillIcon} size={15} />
          <span className={styles.collectionPillCount}>
            {activeInventoryCount}/{maxInventoryItems}
          </span>
        </button>
      </div>

      <div className={styles.iconToggleGroup} role="group" aria-label="Experience settings">
        <button
          type="button"
          className={styles.iconToggleBtn}
          aria-pressed={!soundMuted}
          aria-label={soundMuted ? 'Sound off (click to unmute)' : 'Sound on (click to mute)'}
          title={soundMuted ? 'Sound: Off' : 'Sound: On'}
          onClick={() => {
            if (typeof onToggleSound === 'function') onToggleSound();
          }}
        >
          {soundMuted ? <SoundOffIcon size={16} /> : <SoundOnIcon size={16} />}
        </button>

        <button
          type="button"
          className={styles.iconToggleBtn}
          aria-pressed={animationsEnabled}
          aria-label={animationsEnabled ? 'Animations on (click to disable)' : 'Animations off (click to enable)'}
          title={animationsEnabled ? 'Animations: On' : 'Animations: Off'}
          onClick={() => {
            if (typeof onMenuClick === 'function') onMenuClick();
            if (typeof onToggleAnimations === 'function') onToggleAnimations();
          }}
        >
          {animationsEnabled ? <MotionOnIcon size={16} /> : <MotionOffIcon size={16} />}
        </button>

        <button
          type="button"
          className={styles.iconToggleBtn}
          aria-pressed={hapticsEnabled}
          aria-label={hapticsEnabled ? 'Haptics on (click to disable)' : 'Haptics off (click to enable)'}
          title={hapticsEnabled ? 'Haptics: On' : 'Haptics: Off'}
          onClick={() => {
            if (typeof onMenuClick === 'function') onMenuClick();
            if (typeof onToggleHaptics === 'function') onToggleHaptics();
          }}
        >
          {hapticsEnabled ? <HapticsOnIcon size={16} /> : <HapticsOffIcon size={16} />}
        </button>
      </div>
    </section>
  );
}
