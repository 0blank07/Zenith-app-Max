'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  formatCardSourceLabel,
  getPositionGroupPriority
} from '../../../src/lib/pack-opener/constants.mjs';
import { selectWalkoutCard } from '../../../src/lib/pack-opener/engine.mjs';
import { lockBodyScroll } from './modal-scroll-lock';
import {
  MotionOffIcon,
  MotionOnIcon,
  PackCardArt,
  SoundOffIcon,
  SoundOnIcon
} from './PackCardArt';
import styles from './PackOpener.module.css';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ');

const REVEAL_SPARKS = [
  { id: 's1', x: '18%', y: '24%', delay: '0ms', scale: 1 },
  { id: 's2', x: '82%', y: '22%', delay: '120ms', scale: 1.15 },
  { id: 's3', x: '12%', y: '62%', delay: '220ms', scale: 0.9 },
  { id: 's4', x: '88%', y: '58%', delay: '80ms', scale: 1.05 },
  { id: 's5', x: '34%', y: '14%', delay: '260ms', scale: 0.85 },
  { id: 's6', x: '68%', y: '16%', delay: '180ms', scale: 0.95 },
  { id: 's7', x: '26%', y: '78%', delay: '140ms', scale: 1.1 },
  { id: 's8', x: '76%', y: '76%', delay: '280ms', scale: 0.85 }
];

function getFocusableElements(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement
  );
}

function resolveRevealTier(card, explicitTier) {
  if (explicitTier === 'A' || explicitTier === 'B' || explicitTier === 'C') {
    return explicitTier;
  }
  const pool = String(card?.pool || '').toUpperCase();
  if (pool === 'A' || pool === 'MAX' || pool === 'ET') return 'A';
  if (pool === 'B') return 'B';
  return 'C';
}

function normalizeDisplaySnapshot(pull) {
  const base = pull?.cardSnapshot && typeof pull.cardSnapshot === 'object'
    ? pull.cardSnapshot
    : {};
  return {
    ...base,
    name: base.name || pull?.name || String(pull?.playerId || 'Player Card'),
    ovr: Number(base.ovr) > 0 ? Number(base.ovr) : Number(pull?.ovr) || 0,
    position: base.position || pull?.position || '',
    isUntradable: typeof pull?.isTradable === 'boolean' ? !pull.isTradable : Boolean(base.isUntradable)
  };
}

function formatTriggerBadge(triggerReason) {
  if (triggerReason === 'pity_a') return 'Pity A';
  if (triggerReason === 'pity_b') return 'Pity B';
  if (triggerReason === 'rng_on_b_floor') return 'Pool A Hit';
  return '';
}

function formatPoolDisplay(pool) {
  const normalized = String(pool || '').toUpperCase();
  if (normalized === 'ET') return 'Extra Time';
  if (normalized === 'MAX') return 'Max OVR';
  if (normalized === 'A' || normalized === 'B' || normalized === 'C') return `Pool ${normalized}`;
  return normalized || 'Reward';
}

function getPoolBadgeClass(pool) {
  const normalized = String(pool || '').toUpperCase();
  if (normalized === 'A' || normalized === 'MAX') return styles.poolBadgeA;
  if (normalized === 'B' || normalized === 'ET') return styles.poolBadgeB;
  return styles.poolBadgeC;
}

function SealedPackSvg({ count = 1, title = 'Draft Pack', idPrefix = 'pack' }) {
  const bodyId = `${idPrefix}-body`;
  const trimId = `${idPrefix}-trim`;
  const glowId = `${idPrefix}-glow`;
  return (
    <svg
      className={styles.revealPackSvg}
      viewBox="0 0 220 300"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={bodyId} x1="20" y1="12" x2="200" y2="288" gradientUnits="userSpaceOnUse">
          <stop stopColor="#1B3238" />
          <stop offset="0.5" stopColor="#0E1B20" />
          <stop offset="1" stopColor="#18222B" />
        </linearGradient>
        <linearGradient id={trimId} x1="16" y1="0" x2="204" y2="300" gradientUnits="userSpaceOnUse">
          <stop stopColor="#00C2A8" />
          <stop offset="0.5" stopColor="#F5C451" />
          <stop offset="1" stopColor="#00C2A8" />
        </linearGradient>
        <radialGradient id={glowId} cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(110 132) rotate(90) scale(110 82)">
          <stop stopColor="#00C2A8" stopOpacity="0.48" />
          <stop offset="0.65" stopColor="#F5C451" stopOpacity="0.16" />
          <stop offset="1" stopColor="#0E1B20" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path d="M18 28L34 10H186L202 28V272L186 290H34L18 272V28Z" fill={`url(#${bodyId})`} stroke={`url(#${trimId})`} strokeWidth="3" />
      <path d="M22 44H198" stroke="rgba(255,255,255,0.16)" strokeWidth="1.5" strokeDasharray="5 5" />
      <path d="M22 256H198" stroke="rgba(255,255,255,0.16)" strokeWidth="1.5" strokeDasharray="5 5" />
      <ellipse cx="110" cy="132" rx="76" ry="96" fill={`url(#${glowId})`} />
      <polygon points="110,64 156,112 110,160 64,112" stroke="#F5C451" strokeWidth="2.5" fill="rgba(245,196,81,0.08)" />
      <polygon points="110,78 142,112 110,146 78,112" stroke="#5EEAD4" strokeWidth="1.5" fill="rgba(0,194,168,0.1)" />
      <text x="110" y="121" textAnchor="middle" fill="#FFFFFF" fontSize="28" fontWeight="900" fontFamily="system-ui, sans-serif">
        {count}×
      </text>
      <text x="110" y="196" textAnchor="middle" fill="#5EEAD4" fontSize="11" fontWeight="800" letterSpacing="2" fontFamily="system-ui, sans-serif">
        ZENITHFCM
      </text>
      <text x="110" y="216" textAnchor="middle" fill="#E6EEF2" fontSize="12" fontWeight="700" fontFamily="system-ui, sans-serif">
        {title.length > 20 ? `${title.slice(0, 19)}…` : title}
      </text>
      <text x="110" y="242" textAnchor="middle" fill="#F5C451" fontSize="10" fontWeight="800" letterSpacing="1.6" fontFamily="system-ui, sans-serif">
        TAP TO OPEN
      </text>
    </svg>
  );
}

function CrestPlaceholder({ label = 'FC' }) {
  return (
    <svg
      className={styles.revealEmblemSvg}
      viewBox="0 0 80 80"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        d="M40 8L68 19V40C68 56.5 56 67.5 40 73C24 67.5 12 56.5 12 40V19L40 8Z"
        fill="rgba(245,196,81,0.16)"
        stroke="#F5C451"
        strokeWidth="3"
      />
      <text x="40" y="47" textAnchor="middle" fill="#FFE08A" fontSize="20" fontWeight="900" fontFamily="system-ui, sans-serif">
        {String(label || 'FC').slice(0, 3).toUpperCase()}
      </text>
    </svg>
  );
}

export default function PackRevealModal({
  open = false,
  revealKey = '',
  mode = 'draft',
  title = 'Draft Pack',
  subtitle = '',
  pulls = [],
  celebrationTier = null,
  soundMuted = false,
  animationsEnabled = true,
  audioManager = null,
  onToggleSound,
  onToggleAnimations,
  renderCardActions = null,
  suspended = false,
  onClose,
  onMenuClick
}) {
  const titleId = useId();
  const packSvgIdPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const dialogRef = useRef(null);
  const previousFocusRef = useRef(null);
  const timersRef = useRef([]);
  const primaryBtnRef = useRef(null);
  const phaseRef = useRef('sealed');
  const closeModalRef = useRef(null);
  const skipToSummaryRef = useRef(null);
  const audioManagerRef = useRef(audioManager);
  audioManagerRef.current = audioManager;

  const safePulls = useMemo(() => (Array.isArray(pulls) ? pulls : []), [pulls]);
  const hasPulls = safePulls.length > 0;
  const computedRevealKey = revealKey || (
    hasPulls
      ? `${mode}:${safePulls.length}:${safePulls[0]?.inventoryItemId || safePulls[0]?.id || safePulls[0]?.playerId || ''}`
      : 'empty'
  );

  const walkout = useMemo(() => {
    if (!hasPulls) return null;
    try {
      return selectWalkoutCard(safePulls);
    } catch {
      return { index: 0, card: safePulls[0] };
    }
  }, [hasPulls, safePulls]);

  const heroCard = walkout?.card || null;
  const heroSnapshot = useMemo(() => normalizeDisplaySnapshot(heroCard), [heroCard]);
  const revealTier = useMemo(
    () => resolveRevealTier(heroCard, celebrationTier),
    [celebrationTier, heroCard]
  );

  const sortedSummaryPulls = useMemo(() => {
    if (!hasPulls) return [];
    const indexed = safePulls.map((pull, originalIndex) => ({
      pull,
      originalIndex,
      isWalkout: walkout ? originalIndex === walkout.index : false,
      snapshot: normalizeDisplaySnapshot(pull)
    }));
    indexed.sort((a, b) => {
      const ovrDiff = (Number(b.pull?.ovr) || Number(b.snapshot?.ovr) || 0)
        - (Number(a.pull?.ovr) || Number(a.snapshot?.ovr) || 0);
      if (ovrDiff !== 0) return ovrDiff;
      const posDiff = getPositionGroupPriority(b.pull?.position || b.snapshot?.position)
        - getPositionGroupPriority(a.pull?.position || a.snapshot?.position);
      if (posDiff !== 0) return posDiff;
      return a.originalIndex - b.originalIndex;
    });
    return indexed;
  }, [hasPulls, safePulls, walkout]);

  const defaultPhaseForMode = mode === 'single'
    ? (animationsEnabled ? 'revealing' : 'reduced')
    : 'sealed';
  const defaultBeatForMode = mode === 'single'
    ? (animationsEnabled ? (revealTier === 'A' ? 'stage' : revealTier === 'B' ? 'anticipation' : 'card') : 'settled')
    : 'idle';
  const [stateRevealKey, setStateRevealKey] = useState(() => (open && hasPulls ? computedRevealKey : ''));
  const [phase, setPhase] = useState(() => (open && hasPulls ? defaultPhaseForMode : 'sealed'));
  const [beat, setBeat] = useState(() => (open && hasPulls ? defaultBeatForMode : 'idle'));
  // Never paint a previous opening's summary/reveal frame when a new batch opens.
  const isStaleKey = open && hasPulls && stateRevealKey !== computedRevealKey;
  const effectivePhase = isStaleKey ? defaultPhaseForMode : phase;
  const effectiveBeat = isStaleKey ? defaultBeatForMode : beat;
  phaseRef.current = effectivePhase;

  const clearRevealTimers = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
  }, []);

  const stopRevealAudio = useCallback(() => {
    audioManagerRef.current?.stopAll?.();
  }, []);

  // Reset modal phase cleanly whenever closed or opened for a new batch/pick.
  useEffect(() => {
    clearRevealTimers();
    if (!open || !hasPulls) {
      setStateRevealKey('');
      setPhase('sealed');
      setBeat('idle');
      return undefined;
    }
    setStateRevealKey(computedRevealKey);
    if (mode === 'single') {
      if (animationsEnabled) {
        setPhase('revealing');
        setBeat(revealTier === 'A' ? 'stage' : revealTier === 'B' ? 'anticipation' : 'card');
      } else {
        setPhase('reduced');
        setBeat('settled');
      }
    } else {
      setPhase('sealed');
      setBeat('idle');
    }
    return undefined;
    // Intentionally reset only on open / new revealKey / mode change (not on mid-reveal toggle).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, computedRevealKey, mode, hasPulls]);

  // If user toggles Animations OFF mid-reveal, immediately stop motion & audio.
  useEffect(() => {
    if (open && effectivePhase === 'revealing' && !animationsEnabled) {
      clearRevealTimers();
      stopRevealAudio();
      setPhase('reduced');
      setBeat('settled');
    }
  }, [animationsEnabled, clearRevealTimers, effectivePhase, open, stopRevealAudio]);

  // Run the rarity-tiered walkout sequence ONCE for the single highest-OVR hero card.
  useEffect(() => {
    if (!open || !hasPulls || effectivePhase !== 'revealing' || !animationsEnabled) {
      return undefined;
    }

    clearRevealTimers();
    const queue = (fn, delayMs) => {
      const id = window.setTimeout(fn, delayMs);
      timersRef.current.push(id);
    };

    if (revealTier === 'A') {
      setBeat('stage');
      audioManagerRef.current?.unlock?.();
      audioManagerRef.current?.play?.('poolA');
      queue(() => setBeat('nation'), 900);
      queue(() => setBeat('position'), 1900);
      queue(() => setBeat('club'), 2900);
      queue(() => setBeat('card'), 4000);
      queue(() => setBeat('settled'), 5200);
    } else if (revealTier === 'B') {
      setBeat('anticipation');
      audioManagerRef.current?.unlock?.();
      audioManagerRef.current?.play?.('normalReveal');
      queue(() => setBeat('card'), 1200);
      queue(() => setBeat('settled'), 2200);
    } else {
      setBeat('card');
      audioManagerRef.current?.unlock?.();
      audioManagerRef.current?.play?.('normalReveal');
      queue(() => setBeat('settled'), 600);
    }

    return () => {
      clearRevealTimers();
    };
  }, [animationsEnabled, clearRevealTimers, computedRevealKey, effectivePhase, hasPulls, open, revealTier]);

  const handleSkipToSummary = useCallback(() => {
    clearRevealTimers();
    stopRevealAudio();
    if (typeof onMenuClick === 'function') onMenuClick();
    setPhase('summary');
    setBeat('settled');
  }, [clearRevealTimers, onMenuClick, stopRevealAudio]);

  const handleCloseModal = useCallback(() => {
    clearRevealTimers();
    stopRevealAudio();
    if (typeof onMenuClick === 'function') onMenuClick();
    if (typeof onClose === 'function') onClose();
  }, [clearRevealTimers, onClose, onMenuClick, stopRevealAudio]);

  closeModalRef.current = handleCloseModal;
  skipToSummaryRef.current = handleSkipToSummary;

  const handleStartReveal = useCallback(() => {
    if (typeof onMenuClick === 'function') onMenuClick();
    audioManager?.unlock?.();
    if (!animationsEnabled) {
      setPhase('reduced');
      setBeat('settled');
      return;
    }
    setBeat(revealTier === 'A' ? 'stage' : revealTier === 'B' ? 'anticipation' : 'card');
    setPhase('revealing');
  }, [animationsEnabled, audioManager, onMenuClick, revealTier]);

  const handleToggleAnimationsClick = useCallback(() => {
    if (typeof onMenuClick === 'function') onMenuClick();
    if (animationsEnabled && phase === 'revealing') {
      clearRevealTimers();
      stopRevealAudio();
      setPhase('reduced');
      setBeat('settled');
    }
    if (typeof onToggleAnimations === 'function') {
      onToggleAnimations();
    }
  }, [animationsEnabled, clearRevealTimers, onMenuClick, onToggleAnimations, phase, stopRevealAudio]);

  // Ref-counted body scroll lock, focus save/restore, and timer/audio cleanup.
  // Kept independent of `phase` and `suspended` so stacked modals preserve
  // saved focus and active reveal state underneath.
  useEffect(() => {
    if (!open || !hasPulls) return undefined;

    previousFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;

    const releaseScrollLock = lockBodyScroll();

    const focusTimer = window.setTimeout(() => {
      if (primaryBtnRef.current) {
        primaryBtnRef.current.focus();
      } else if (dialogRef.current) {
        const focusables = getFocusableElements(dialogRef.current);
        (focusables[0] || dialogRef.current).focus();
      }
    }, 0);

    return () => {
      window.clearTimeout(focusTimer);
      releaseScrollLock();
      clearRevealTimers();
      stopRevealAudio();
      if (previousFocusRef.current && previousFocusRef.current.isConnected) {
        previousFocusRef.current.focus();
      }
      previousFocusRef.current = null;
    };
  }, [clearRevealTimers, hasPulls, open, stopRevealAudio]);

  // Escape & focus-trap listener detached while a higher modal (e.g. SharePullModal) is open.
  useEffect(() => {
    if (!open || !hasPulls || suspended) return undefined;

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (phaseRef.current === 'summary') {
          closeModalRef.current?.();
        } else {
          skipToSummaryRef.current?.();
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
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [hasPulls, open, suspended]);

  // Keep focus anchored cleanly if a phase button unmounts into summary/reduced view.
  useEffect(() => {
    if (!open || !hasPulls || suspended) return;
    const active = document.activeElement;
    if (!dialogRef.current || (active && dialogRef.current.contains(active))) return;
    if (primaryBtnRef.current) {
      primaryBtnRef.current.focus();
    } else {
      dialogRef.current.focus();
    }
  }, [beat, hasPulls, open, phase, suspended]);

  if (!open || !hasPulls || !heroCard) {
    return null;
  }

  const tierStageClass = revealTier === 'A'
    ? styles.revealStageTierA
    : revealTier === 'B'
      ? styles.revealStageTierB
      : styles.revealStageTierC;

  const isSummary = effectivePhase === 'summary';
  const showHeroSettled = effectivePhase === 'reduced' || (effectivePhase === 'revealing' && effectiveBeat === 'settled');
  const heroTriggerBadge = formatTriggerBadge(heroCard.triggerReason);
  const heroSourceLabel = heroCard.sourceLabel || formatCardSourceLabel({ acquiredVia: heroCard.acquiredVia });
  const headingText = isSummary
    ? (mode === 'single' ? (title || 'Claimed reward') : 'Draft rewards')
    : (title || 'Pack Opening');
  const subHeadingText = isSummary
    ? `${safePulls.length} card${safePulls.length === 1 ? '' : 's'} sorted highest OVR first · Original pull order preserved`
    : (subtitle || `${safePulls.length}× Pack Opening`);

  return (
    <div
      className={styles.modalBackdrop}
      role="presentation"
      onPointerDown={(e) => {
        if (!suspended && e.target === e.currentTarget && isSummary) {
          handleCloseModal();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`${styles.modalDialog} ${styles.revealDialog} ${!isSummary && effectivePhase !== 'sealed' ? tierStageClass : ''}`}
      >
        {/* Top toolbar: title + Mute / Animations / Skip / Close */}
        <header className={styles.revealHeader}>
          <div className={styles.revealTitleWrap}>
            <h2 id={titleId} className={styles.revealTitle}>{headingText}</h2>
            <p className={styles.revealSubtitle}>{subHeadingText}</p>
          </div>
          <div className={styles.revealToolbar}>
            <button
              type="button"
              className={`${styles.revealToolBtn} ${styles.revealToolIconBtn}`}
              aria-pressed={!soundMuted}
              aria-label={soundMuted ? 'Sound off (click to unmute)' : 'Sound on (click to mute)'}
              title={soundMuted ? 'Sound: Off' : 'Sound: On'}
              onClick={() => {
                if (typeof onToggleSound === 'function') onToggleSound();
              }}
            >
              {soundMuted ? <SoundOffIcon size={17} /> : <SoundOnIcon size={17} />}
            </button>
            <button
              type="button"
              className={`${styles.revealToolBtn} ${styles.revealToolIconBtn}`}
              aria-pressed={animationsEnabled}
              aria-label={animationsEnabled ? 'Animations on (click to disable)' : 'Animations off (click to enable)'}
              title={animationsEnabled ? 'Animations: On' : 'Animations: Off'}
              onClick={handleToggleAnimationsClick}
            >
              {animationsEnabled ? <MotionOnIcon size={17} /> : <MotionOffIcon size={17} />}
            </button>
            {!isSummary ? (
              <button
                type="button"
                className={styles.revealSkipBtn}
                onClick={handleSkipToSummary}
              >
                Skip
              </button>
            ) : (
              <button
                type="button"
                className={styles.revealCloseBtn}
                aria-label="Close rewards summary"
                onClick={handleCloseModal}
              >
                Close
              </button>
            )}
          </div>
        </header>

        {/* Phase 1: Sealed pack tap-to-open */}
        {effectivePhase === 'sealed' ? (
          <div className={styles.revealStageBody}>
            <button
              ref={primaryBtnRef}
              type="button"
              className={styles.revealPackBtn}
              onClick={handleStartReveal}
              aria-label={`Tap to open ${safePulls.length} pack${safePulls.length === 1 ? '' : 's'} from ${title}`}
            >
              <SealedPackSvg count={safePulls.length} title={title} idPrefix={packSvgIdPrefix} />
              <span className={styles.revealTapCta}>Tap to open</span>
            </button>
            <p className={styles.revealHint}>
              Highest-OVR card walks out once ({safePulls.length === 1 ? '1 card' : `${safePulls.length} cards inside`}).
            </p>
          </div>
        ) : null}

        {/* Phase 2: Rarity-tiered reveal sequence (original CSS/SVG only) */}
        {effectivePhase === 'revealing' ? (
          <div
            className={`${styles.revealStageBody} ${styles.revealCinematicStage}`}
            data-tier={revealTier}
            data-beat={effectiveBeat}
            aria-live="polite"
          >
            <div className={styles.revealStageFx} aria-hidden="true">
              {revealTier === 'A' ? <div className={styles.revealGoldBeam} /> : null}
              {(revealTier === 'A' || revealTier === 'B') ? (
                <div className={styles.revealSparks}>
                  {REVEAL_SPARKS.map((spark) => (
                    <span
                      key={spark.id}
                      className={styles.revealSpark}
                      style={{
                        left: spark.x,
                        top: spark.y,
                        animationDelay: spark.delay,
                        '--spark-scale': spark.scale
                      }}
                    />
                  ))}
                </div>
              ) : null}
            </div>

            {/* Pool A beat sequence: Stage -> Nation -> Position -> Club -> Hero Card Slam */}
            {revealTier === 'A' && effectiveBeat === 'stage' ? (
              <div className={styles.revealBeatCard}>
                <span className={styles.revealTierPillA}>Walkout · Pool A</span>
                <p className={styles.revealBeatTitle}>Stand by…</p>
              </div>
            ) : null}

            {revealTier === 'A' && effectiveBeat === 'nation' ? (
              <div className={styles.revealBeatCard}>
                <span className={styles.revealTierPillA}>Nation</span>
                {heroSnapshot.nationFlag ? (
                  <img
                    src={heroSnapshot.nationFlag}
                    alt={heroSnapshot.nation || 'Nation'}
                    className={styles.revealEmblemImg}
                  />
                ) : (
                  <CrestPlaceholder label={heroSnapshot.nation ? heroSnapshot.nation.slice(0, 3) : 'NAT'} />
                )}
                <p className={styles.revealBeatTitle}>{heroSnapshot.nation || 'Featured Nation'}</p>
              </div>
            ) : null}

            {revealTier === 'A' && effectiveBeat === 'position' ? (
              <div className={styles.revealBeatCard}>
                <span className={styles.revealTierPillA}>Position</span>
                <div className={styles.revealPositionBadge}>
                  {String(heroSnapshot.position || heroCard.position || 'FC').toUpperCase()}
                </div>
                <p className={styles.revealBeatTitle}>
                  {Number(heroSnapshot.ovr) > 0 ? `${heroSnapshot.ovr} OVR` : 'Top Rating'}
                </p>
              </div>
            ) : null}

            {revealTier === 'A' && effectiveBeat === 'club' ? (
              <div className={styles.revealBeatCard}>
                <span className={styles.revealTierPillA}>Club</span>
                {heroSnapshot.clubFlag ? (
                  <img
                    src={heroSnapshot.clubFlag}
                    alt={heroSnapshot.club || 'Club'}
                    className={styles.revealEmblemImg}
                  />
                ) : (
                  <CrestPlaceholder label={heroSnapshot.club ? heroSnapshot.club.slice(0, 3) : 'CLB'} />
                )}
                <p className={styles.revealBeatTitle}>{heroSnapshot.club || 'Featured Club'}</p>
              </div>
            ) : null}

            {revealTier === 'B' && effectiveBeat === 'anticipation' ? (
              <div className={styles.revealBeatCard}>
                <div className={styles.revealFlareRing} aria-hidden="true" />
                <span className={styles.revealTierPillB}>Enhanced Pull · {formatPoolDisplay(heroCard.pool)}</span>
                <p className={styles.revealBeatTitle}>Revealing…</p>
              </div>
            ) : null}

            {(effectiveBeat === 'card' || effectiveBeat === 'settled') ? (
              <div
                className={`${styles.revealHeroShowcase} ${
                  revealTier === 'A'
                    ? styles.revealHeroSlamA
                    : revealTier === 'B'
                      ? styles.revealHeroFlareB
                      : styles.revealHeroPopC
                }`}
              >
                <div className={styles.revealHeroBadges}>
                  <span className={`${styles.cardArtPoolTag} ${getPoolBadgeClass(heroCard.pool)}`}>
                    {formatPoolDisplay(heroCard.pool)}
                  </span>
                  {heroCard.isDuplicate ? (
                    <span className={styles.revealMetaTag}>Duplicate</span>
                  ) : (
                    <span className={styles.revealMetaTagNew}>New</span>
                  )}
                  {heroTriggerBadge ? (
                    <span className={styles.revealMetaTagGold}>{heroTriggerBadge}</span>
                  ) : null}
                </div>

                <div className={styles.revealHeroArtWrap}>
                  <PackCardArt snapshot={heroSnapshot} size="lg" showUntradable />
                </div>

                <h3 className={styles.revealHeroName}>{heroSnapshot.name}</h3>
                <p className={styles.revealHeroMeta}>
                  {heroSnapshot.ovr} OVR · {String(heroSnapshot.position || '').toUpperCase()}
                  {heroCard.isTradable ? ' · Tradable' : ' · Untradable'}
                  {heroSourceLabel ? ` · ${heroSourceLabel}` : ''}
                </p>

                {showHeroSettled && typeof renderCardActions === 'function' ? (
                  <div className={styles.revealCardActions}>
                    {renderCardActions(heroCard)}
                  </div>
                ) : null}

                {showHeroSettled ? (
                  <button
                    ref={primaryBtnRef}
                    type="button"
                    className={`${styles.openBtn} ${styles.openBtnPrimary} ${styles.revealContinueBtn}`}
                    onClick={handleSkipToSummary}
                  >
                    {safePulls.length > 1 ? 'Continue to rewards' : 'Continue'}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Phase 3: Animations OFF instant clean reveal */}
        {effectivePhase === 'reduced' ? (
          <div className={styles.revealStageBody} aria-live="polite">
            <p className={styles.revealReducedNote}>Animations are off.</p>
            <div className={styles.revealHeroShowcase}>
              <div className={styles.revealHeroBadges}>
                <span className={`${styles.cardArtPoolTag} ${getPoolBadgeClass(heroCard.pool)}`}>
                  {formatPoolDisplay(heroCard.pool)}
                </span>
                {heroCard.isDuplicate ? (
                  <span className={styles.revealMetaTag}>Duplicate</span>
                ) : (
                  <span className={styles.revealMetaTagNew}>New</span>
                )}
                {heroTriggerBadge ? (
                  <span className={styles.revealMetaTagGold}>{heroTriggerBadge}</span>
                ) : null}
              </div>

              <div className={styles.revealHeroArtWrap}>
                <PackCardArt snapshot={heroSnapshot} size="lg" showUntradable />
              </div>

              <h3 className={styles.revealHeroName}>{heroSnapshot.name}</h3>
              <p className={styles.revealHeroMeta}>
                {heroSnapshot.ovr} OVR · {String(heroSnapshot.position || '').toUpperCase()}
                {heroCard.isTradable ? ' · Tradable' : ' · Untradable'}
                {heroSourceLabel ? ` · ${heroSourceLabel}` : ''}
              </p>

              {typeof renderCardActions === 'function' ? (
                <div className={styles.revealCardActions}>
                  {renderCardActions(heroCard)}
                </div>
              ) : null}

              <button
                ref={primaryBtnRef}
                type="button"
                className={`${styles.openBtn} ${styles.openBtnPrimary} ${styles.revealContinueBtn}`}
                onClick={handleSkipToSummary}
              >
                Continue
              </button>
            </div>
          </div>
        ) : null}

        {/* Phase 4: Summary grid (sorted highest OVR down, original pull order + walkout badge preserved) */}
        {isSummary ? (
          <div className={styles.revealSummaryBody}>
            <div className={styles.revealSummaryGrid}>
              {sortedSummaryPulls.map(({ pull, originalIndex, isWalkout, snapshot }) => {
                const triggerBadge = formatTriggerBadge(pull.triggerReason);
                const sourceLabel = pull.sourceLabel || formatCardSourceLabel({ acquiredVia: pull.acquiredVia });
                return (
                  <article
                    key={pull.inventoryItemId || pull.id || `${pull.playerId}-${originalIndex}`}
                    className={`${styles.revealSummaryCard} ${isWalkout ? styles.revealSummaryCardWalkout : ''}`}
                  >
                    <div className={styles.revealSummaryTop}>
                      <span className={styles.revealOrderTag}>#{originalIndex + 1}</span>
                      {isWalkout ? (
                        <span className={styles.revealWalkoutBadge}>
                          {safePulls.length > 1 ? 'Walkout' : 'Claimed'}
                        </span>
                      ) : null}
                    </div>

                    <PackCardArt
                      snapshot={snapshot}
                      size="md"
                      poolLabel={pull.pool === 'A' || pull.pool === 'B' || pull.pool === 'C' ? pull.pool : ''}
                      showUntradable
                    />

                    <div className={styles.revealSummaryInfo}>
                      <h3 className={styles.revealSummaryName} title={snapshot.name}>
                        {snapshot.name}
                      </h3>
                      <p className={styles.revealSummaryMeta}>
                        <strong>{snapshot.ovr} OVR</strong> · {String(snapshot.position || '').toUpperCase()} · {formatPoolDisplay(pull.pool)}
                      </p>
                      <div className={styles.revealSummaryBadges}>
                        {pull.isDuplicate ? (
                          <span className={styles.revealMetaTag}>Duplicate</span>
                        ) : (
                          <span className={styles.revealMetaTagNew}>New</span>
                        )}
                        <span className={styles.revealMetaTag}>
                          {pull.isTradable ? 'Tradable' : 'Untradable'}
                        </span>
                        {triggerBadge ? (
                          <span className={styles.revealMetaTagGold}>{triggerBadge}</span>
                        ) : null}
                      </div>
                      {sourceLabel ? (
                        <span className={styles.revealSourceText}>{sourceLabel}</span>
                      ) : null}
                    </div>

                    {typeof renderCardActions === 'function' ? (
                      <div className={styles.revealCardActions}>
                        {renderCardActions(pull)}
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>

            <footer className={styles.revealSummaryFooter}>
              <button
                ref={primaryBtnRef}
                type="button"
                className={`${styles.openBtn} ${styles.openBtnPrimary} ${styles.revealDoneBtn}`}
                onClick={handleCloseModal}
              >
                Done
              </button>
            </footer>
          </div>
        ) : null}
      </div>
    </div>
  );
}
