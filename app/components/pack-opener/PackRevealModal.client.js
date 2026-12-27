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

const CONFETTI_PIECES_GOLD = [
  { id: 'c1', tx: '-140px', ty: '-130px', rot: '-260deg', color: '#FFE08A', delay: '0ms' },
  { id: 'c2', tx: '132px', ty: '-145px', rot: '240deg', color: '#5EEAD4', delay: '30ms' },
  { id: 'c3', tx: '-165px', ty: '-40px', rot: '-180deg', color: '#FFFFFF', delay: '50ms' },
  { id: 'c4', tx: '168px', ty: '-36px', rot: '210deg', color: '#F5C451', delay: '40ms' },
  { id: 'c5', tx: '-98px', ty: '-175px', rot: '-300deg', color: '#00C2A8', delay: '20ms' },
  { id: 'c6', tx: '92px', ty: '-178px', rot: '290deg', color: '#FFE08A', delay: '10ms' },
  { id: 'c7', tx: '-125px', ty: '68px', rot: '-140deg', color: '#5EEAD4', delay: '60ms' },
  { id: 'c8', tx: '122px', ty: '74px', rot: '160deg', color: '#F5C451', delay: '70ms' },
  { id: 'c9', tx: '-55px', ty: '-190px', rot: '-220deg', color: '#FFFFFF', delay: '35ms' },
  { id: 'c10', tx: '48px', ty: '-192px', rot: '200deg', color: '#7DD3FC', delay: '25ms' },
  { id: 'c11', tx: '-152px', ty: '22px', rot: '-280deg', color: '#FFE08A', delay: '55ms' },
  { id: 'c12', tx: '154px', ty: '18px', rot: '250deg', color: '#FFFFFF', delay: '45ms' },
  { id: 'c13', tx: '-74px', ty: '112px', rot: '-195deg', color: '#F5C451', delay: '80ms' },
  { id: 'c14', tx: '76px', ty: '108px', rot: '175deg', color: '#00C2A8', delay: '75ms' },
  { id: 'c15', tx: '-26px', ty: '-160px', rot: '-320deg', color: '#F5C451', delay: '15ms' },
  { id: 'c16', tx: '28px', ty: '-162px', rot: '310deg', color: '#5EEAD4', delay: '35ms' }
];

const CONFETTI_PIECES_BLUE = CONFETTI_PIECES_GOLD.map((piece, idx) => ({
  ...piece,
  color: ['#BAE6FD', '#38BDF8', '#FFFFFF', '#7DD3FC', '#5EEAD4', '#4DA8FF'][idx % 6]
}));

// Exact hit timestamps (seconds) in winter-wonders-start.m4a:
// 0.00 intro swirl -> 1.95 boom #1 (nation) -> 3.20 boom #2 (position)
// -> 4.45 boom #3 (club) -> 6.05 drop (card slam + applause) -> 7.20 settled (looping stage).
const FOIL_RIP_MS = 420;
const WALKOUT_BEAT_TIMES_SEC = Object.freeze({
  nation: 1.95,
  position: 3.2,
  club: 4.45,
  card: 6.05,
  settled: 7.2
});

function resolveWalkoutBeatAtTime(timeSec) {
  if (timeSec >= WALKOUT_BEAT_TIMES_SEC.settled) return 'settled';
  if (timeSec >= WALKOUT_BEAT_TIMES_SEC.card) return 'card';
  if (timeSec >= WALKOUT_BEAT_TIMES_SEC.club) return 'club';
  if (timeSec >= WALKOUT_BEAT_TIMES_SEC.position) return 'position';
  if (timeSec >= WALKOUT_BEAT_TIMES_SEC.nation) return 'nation';
  return 'stage';
}

// User-supplied local tunnel videos (video-only, no audio track; paired with .m4a cues).
const WALKOUT_VIDEO_REVEAL_SRC = '/assets/video/pack-opener/winter-wonders-reveal.mp4';
const WALKOUT_VIDEO_LOOP_SRC = '/assets/video/pack-opener/winter-wonders-loop.mp4';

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

function formatWalkoutEntityLabel(value, fallback) {
  const text = String(value || '').trim();
  if (!text || /^unknown(?:\b|$)/i.test(text) || /^(?:teamname|leaguename|nationname)_?\d*$/i.test(text) || /^\d+$/.test(text)) {
    return fallback;
  }
  return text;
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

const REVEAL_SPARKS = [
  { id: 's1', x: '14%', y: '22%', delay: '0ms', scale: 1 },
  { id: 's2', x: '86%', y: '20%', delay: '120ms', scale: 1.2 },
  { id: 's3', x: '10%', y: '64%', delay: '220ms', scale: 0.9 },
  { id: 's4', x: '90%', y: '60%', delay: '80ms', scale: 1.05 },
  { id: 's5', x: '30%', y: '14%', delay: '260ms', scale: 0.85 },
  { id: 's6', x: '70%', y: '15%', delay: '180ms', scale: 1.0 },
  { id: 's7', x: '22%', y: '80%', delay: '140ms', scale: 1.15 },
  { id: 's8', x: '78%', y: '78%', delay: '280ms', scale: 0.9 }
];

function SealedPackArtwork({ count = 1, title = 'Draft Pack', idPrefix = 'pack', ripping = false }) {
  const bodyId = `${idPrefix}-body`;
  const trimId = `${idPrefix}-trim`;
  const glowId = `${idPrefix}-glow`;
  const topId = `${idPrefix}-top`;
  const shortTitle = title.length > 18 ? `${title.slice(0, 17)}…` : title;

  return (
    <div className={`${styles.foilPackWrap} ${ripping ? styles.foilPackRipping : ''}`}>
      {/* Tear-off top foil crimp strip */}
      <div className={styles.foilPackTopStrip} aria-hidden="true">
        <svg viewBox="0 0 240 54" fill="none" xmlns="http://www.w3.org/2000/svg" className={styles.foilPackTopSvg}>
          <defs>
            <linearGradient id={topId} x1="0" y1="0" x2="240" y2="54" gradientUnits="userSpaceOnUse">
              <stop stopColor="#14323A" />
              <stop offset="0.5" stopColor="#264D58" />
              <stop offset="1" stopColor="#0E2229" />
            </linearGradient>
          </defs>
          <path d="M12 18L24 4H216L228 18V54H12V18Z" fill={`url(#${topId})`} stroke="#5EEAD4" strokeWidth="2.5" strokeOpacity="0.85" />
          <path d="M14 20H226" stroke="rgba(255,255,255,0.22)" strokeWidth="1.5" />
          <path d="M22 48H218" stroke="#FFE08A" strokeWidth="1.5" strokeDasharray="6 6" strokeOpacity="0.9" />
          <text x="120" y="34" textAnchor="middle" fill="#A7F3D0" fontSize="9.5" fontWeight="800" letterSpacing="2.4" fontFamily="system-ui, sans-serif">
            ZENITHFCM · DRAFT PACK
          </text>
        </svg>
      </div>

      {/* Main foil pack pouch */}
      <svg
        className={styles.foilPackBodySvg}
        viewBox="0 0 240 278"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={bodyId} x1="16" y1="0" x2="224" y2="278" gradientUnits="userSpaceOnUse">
            <stop stopColor="#132D36" />
            <stop offset="0.45" stopColor="#0B1820" />
            <stop offset="0.78" stopColor="#16232D" />
            <stop offset="1" stopColor="#0D1F26" />
          </linearGradient>
          <linearGradient id={trimId} x1="12" y1="0" x2="228" y2="278" gradientUnits="userSpaceOnUse">
            <stop stopColor="#00C2A8" />
            <stop offset="0.5" stopColor="#F5C451" />
            <stop offset="1" stopColor="#00C2A8" />
          </linearGradient>
          <radialGradient id={glowId} cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(120 120) rotate(90) scale(116 88)">
            <stop stopColor="#00E5C4" stopOpacity="0.5" />
            <stop offset="0.55" stopColor="#F5C451" stopOpacity="0.16" />
            <stop offset="1" stopColor="#0B1820" stopOpacity="0" />
          </radialGradient>
        </defs>
        <path d="M12 0H228V254L214 272H26L12 254V0Z" fill={`url(#${bodyId})`} stroke={`url(#${trimId})`} strokeWidth="2.5" />
        <path d="M18 242H222" stroke="rgba(255,255,255,0.16)" strokeWidth="1.5" strokeDasharray="5 5" />
        <ellipse cx="120" cy="118" rx="84" ry="96" fill={`url(#${glowId})`} />
        <polygon points="120,40 176,104 120,168 64,104" stroke="#F5C451" strokeWidth="2.8" fill="rgba(245,196,81,0.09)" />
        <polygon points="120,58 158,104 120,150 82,104" stroke="#5EEAD4" strokeWidth="1.8" fill="rgba(0,194,168,0.12)" />
        <text x="120" y="116" textAnchor="middle" fill="#FFFFFF" fontSize="38" fontWeight="900" fontFamily="CruyffSans, system-ui, sans-serif">
          {count}×
        </text>
        <text x="120" y="196" textAnchor="middle" fill="#5EEAD4" fontSize="11" fontWeight="800" letterSpacing="2.4" fontFamily="system-ui, sans-serif">
          ZENITHFCM
        </text>
        <text x="120" y="218" textAnchor="middle" fill="#E6EEF2" fontSize="13.5" fontWeight="800" fontFamily="CruyffSans, system-ui, sans-serif">
          {shortTitle}
        </text>
      </svg>

      {/* Holographic foil sheen sweep */}
      <span className={styles.foilPackSheen} aria-hidden="true" />
      {/* Rip seam energy burst line */}
      <span className={styles.foilPackTearFlash} aria-hidden="true" />
    </div>
  );
}

function CrestPlaceholder({ label = 'FC', tier = 'A' }) {
  const isBlue = tier === 'B';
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
        fill={isBlue ? 'rgba(77,168,255,0.16)' : 'rgba(245,196,81,0.16)'}
        stroke={isBlue ? '#4DA8FF' : '#F5C451'}
        strokeWidth="3"
      />
      <text x="40" y="47" textAnchor="middle" fill={isBlue ? '#BAE6FD' : '#FFE08A'} fontSize="20" fontWeight="900" fontFamily="system-ui, sans-serif">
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
  const beatRef = useRef('idle');
  const playedRevealKeyRef = useRef('');
  const playedCardAudioKeyRef = useRef('');
  const rafRef = useRef(null);
  const revealVideoRef = useRef(null);
  const loopVideoRef = useRef(null);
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
  const isWalkoutTier = revealTier === 'A' || revealTier === 'B';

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
    ? (animationsEnabled ? (isWalkoutTier ? 'stage' : 'card') : 'settled')
    : 'idle';
  const [stateRevealKey, setStateRevealKey] = useState(() => (open && hasPulls ? computedRevealKey : ''));
  const [phase, setPhase] = useState(() => (open && hasPulls ? defaultPhaseForMode : 'sealed'));
  const [beat, setBeat] = useState(() => (open && hasPulls ? defaultBeatForMode : 'idle'));
  const [replayTick, setReplayTick] = useState(0);
  const [videoStage, setVideoStage] = useState(() => (
    open && hasPulls && mode === 'single' && animationsEnabled && isWalkoutTier
      ? 'reveal'
      : 'hidden'
  ));
  const [videoFailed, setVideoFailed] = useState(false);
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
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const stopRevealAudio = useCallback(() => {
    audioManagerRef.current?.stopAll?.();
  }, []);

  const pauseAndResetVideos = useCallback(() => {
    for (const ref of [revealVideoRef, loopVideoRef]) {
      const el = ref.current;
      if (!el) continue;
      try {
        el.pause();
        el.currentTime = 0;
      } catch {
        // Ignore media reset errors before metadata is loaded.
      }
    }
  }, []);

  const playRevealVideoFromStart = useCallback(() => {
    const loopEl = loopVideoRef.current;
    if (loopEl) {
      try {
        loopEl.pause();
        loopEl.currentTime = 0;
      } catch {
        // Ignore media reset errors before metadata is loaded.
      }
    }
    const revealEl = revealVideoRef.current;
    if (!revealEl) return;
    try {
      revealEl.currentTime = 0;
      const p = revealEl.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      // Ignore autoplay errors in restricted environments; CSS stadium fallback remains visible.
    }
  }, []);

  const playLoopVideoFromStart = useCallback(() => {
    const revealEl = revealVideoRef.current;
    if (revealEl) {
      try {
        revealEl.pause();
      } catch {
        // Ignore pause errors.
      }
    }
    const loopEl = loopVideoRef.current;
    if (!loopEl) return;
    try {
      if (loopEl.paused) {
        const p = loopEl.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch {
      // Ignore autoplay errors.
    }
  }, []);

  // Reset modal phase cleanly whenever closed or opened for a new batch/pick.
  useEffect(() => {
    clearRevealTimers();
    if (!open || !hasPulls) {
      playedRevealKeyRef.current = '';
      playedCardAudioKeyRef.current = '';
      pauseAndResetVideos();
      setVideoStage('hidden');
      setVideoFailed(false);
      setStateRevealKey('');
      setPhase('sealed');
      setBeat('idle');
      setReplayTick(0);
      return undefined;
    }
    if (playedRevealKeyRef.current !== computedRevealKey) {
      playedRevealKeyRef.current = '';
      playedCardAudioKeyRef.current = '';
    }
    beatRef.current = mode === 'single'
      ? (animationsEnabled ? (isWalkoutTier ? 'stage' : 'card') : 'settled')
      : 'idle';
    setReplayTick(0);
    setVideoFailed(false);
    setStateRevealKey(computedRevealKey);
    if (mode === 'single') {
      if (animationsEnabled) {
        setPhase('revealing');
        setBeat(isWalkoutTier ? 'stage' : 'card');
        setVideoStage(isWalkoutTier ? 'reveal' : 'hidden');
      } else {
        pauseAndResetVideos();
        setVideoStage('hidden');
        setPhase('reduced');
        setBeat('settled');
      }
    } else {
      pauseAndResetVideos();
      setVideoStage('hidden');
      setPhase('sealed');
      setBeat('idle');
    }
    return undefined;
    // Intentionally reset only on open / new revealKey / mode change (not on mid-reveal toggle).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, computedRevealKey, mode, hasPulls]);

  // If user toggles Animations OFF mid-reveal, immediately stop motion & audio.
  useEffect(() => {
    if (open && (effectivePhase === 'revealing' || effectivePhase === 'opening') && !animationsEnabled) {
      clearRevealTimers();
      stopRevealAudio();
      pauseAndResetVideos();
      setVideoStage('hidden');
      setPhase('reduced');
      setBeat('settled');
    }
  }, [animationsEnabled, clearRevealTimers, effectivePhase, open, pauseAndResetVideos, stopRevealAudio]);

  // Keep reveal -> loop video playback synchronized with modal state.
  useEffect(() => {
    if (!open || !hasPulls || !isWalkoutTier || !animationsEnabled || videoFailed) {
      pauseAndResetVideos();
      return undefined;
    }
    if (effectivePhase === 'revealing') {
      if (videoStage === 'loop') {
        playLoopVideoFromStart();
      } else if (videoStage === 'reveal') {
        const revealEl = revealVideoRef.current;
        if (revealEl && revealEl.paused) {
          playRevealVideoFromStart();
        }
      } else {
        setVideoStage('reveal');
      }
    } else if (effectivePhase === 'summary') {
      if (videoStage !== 'loop') {
        setVideoStage('loop');
      } else {
        playLoopVideoFromStart();
      }
    } else {
      pauseAndResetVideos();
    }
    return undefined;
  }, [
    animationsEnabled,
    effectivePhase,
    hasPulls,
    isWalkoutTier,
    open,
    pauseAndResetVideos,
    playLoopVideoFromStart,
    playRevealVideoFromStart,
    videoFailed,
    videoStage
  ]);

  // Brief foil-rip & burst choreography before launching the walkout sequence.
  useEffect(() => {
    if (!open || !hasPulls || effectivePhase !== 'opening' || !animationsEnabled) {
      return undefined;
    }

    clearRevealTimers();
    audioManagerRef.current?.unlock?.();
    const id = window.setTimeout(() => {
      setBeat(isWalkoutTier ? 'stage' : 'card');
      setPhase('revealing');
    }, FOIL_RIP_MS);
    timersRef.current.push(id);

    return () => {
      clearRevealTimers();
    };
  }, [animationsEnabled, clearRevealTimers, computedRevealKey, effectivePhase, hasPulls, isWalkoutTier, open]);

  const playRevealAudioForTier = useCallback((tier, { withWalkout = false } = {}) => {
    const manager = audioManagerRef.current;
    if (!manager) return;
    // Stop any lingering Extra Time white-flash track (8.85s) before starting the reveal cue.
    manager.stopAll?.();
    manager.unlock?.();
    if (withWalkout && (tier === 'A' || tier === 'B')) {
      manager.play?.('walkoutStart', { volume: 0.58 });
      return;
    }
    if (tier === 'A') {
      manager.play?.('poolA');
    } else {
      manager.play?.('normalReveal');
    }
  }, []);

  const playCardSlamAudioForTier = useCallback((tier) => {
    const manager = audioManagerRef.current;
    if (!manager) return;
    manager.unlock?.();
    manager.play?.('walkoutApplause', { volume: 0.92 });
    if (tier === 'A') {
      manager.play?.('poolA', { volume: 0.72 });
    } else {
      manager.play?.('normalReveal', { volume: 0.65 });
    }
  }, []);

  // Run the rarity-tiered walkout sequence locked to the audio master clock (with video / wall-clock fallback).
  useEffect(() => {
    if (!open || !hasPulls || effectivePhase !== 'revealing' || !animationsEnabled) {
      return undefined;
    }

    clearRevealTimers();

    const shouldPlay = playedRevealKeyRef.current !== computedRevealKey;
    if (shouldPlay) {
      playedRevealKeyRef.current = computedRevealKey;
      playRevealAudioForTier(revealTier, { withWalkout: isWalkoutTier });
    }

    if (isWalkoutTier) {
      beatRef.current = 'stage';
      setBeat('stage');
      const startWallMs = performance.now();
      let maxSeenSec = 0;

      const tick = () => {
        const audioTime = audioManagerRef.current?.getCurrentTime?.('walkoutStart');
        const videoEl = revealVideoRef.current;
        const videoTime = videoEl && !videoEl.paused && Number.isFinite(videoEl.currentTime)
          ? videoEl.currentTime
          : null;
        const wallSec = (performance.now() - startWallMs) / 1000;

        // Prefer audio playback position when moving; never move backwards if audio resets/finishes.
        let currentSec = wallSec;
        if (typeof audioTime === 'number' && audioTime > 0.01) {
          currentSec = audioTime;
        } else if (typeof videoTime === 'number' && videoTime > 0.01) {
          currentSec = videoTime;
        }
        if (currentSec > maxSeenSec) {
          maxSeenSec = currentSec;
        } else {
          currentSec = maxSeenSec;
        }

        const nextBeat = resolveWalkoutBeatAtTime(currentSec);
        if (nextBeat !== beatRef.current) {
          beatRef.current = nextBeat;
          if (
            (nextBeat === 'card' || nextBeat === 'settled')
            && playedCardAudioKeyRef.current !== computedRevealKey
          ) {
            playedCardAudioKeyRef.current = computedRevealKey;
            playCardSlamAudioForTier(revealTier);
          }
          setBeat(nextBeat);
        }

        if (nextBeat !== 'settled') {
          rafRef.current = window.requestAnimationFrame(tick);
        } else {
          rafRef.current = null;
        }
      };

      rafRef.current = window.requestAnimationFrame(tick);
    } else {
      beatRef.current = 'card';
      setBeat('card');
      const id = window.setTimeout(() => {
        beatRef.current = 'settled';
        setBeat('settled');
      }, 600);
      timersRef.current.push(id);
    }

    return () => {
      clearRevealTimers();
    };
  }, [animationsEnabled, clearRevealTimers, computedRevealKey, effectivePhase, hasPulls, isWalkoutTier, open, playCardSlamAudioForTier, playRevealAudioForTier, replayTick, revealTier]);

  const handleSkipToSummary = useCallback(() => {
    clearRevealTimers();
    stopRevealAudio();
    if (typeof onMenuClick === 'function') onMenuClick();
    if (isWalkoutTier && animationsEnabled && !videoFailed) {
      setVideoStage('loop');
      playLoopVideoFromStart();
    }
    setPhase('summary');
    setBeat('settled');
  }, [animationsEnabled, clearRevealTimers, isWalkoutTier, onMenuClick, playLoopVideoFromStart, stopRevealAudio, videoFailed]);

  const handleCloseModal = useCallback(() => {
    clearRevealTimers();
    stopRevealAudio();
    pauseAndResetVideos();
    setVideoStage('hidden');
    if (typeof onMenuClick === 'function') onMenuClick();
    if (typeof onClose === 'function') onClose();
  }, [clearRevealTimers, onClose, onMenuClick, pauseAndResetVideos, stopRevealAudio]);

  closeModalRef.current = handleCloseModal;
  skipToSummaryRef.current = handleSkipToSummary;

  const handleStartReveal = useCallback(() => {
    audioManager?.unlock?.();
    if (!animationsEnabled) {
      playRevealAudioForTier(revealTier);
      pauseAndResetVideos();
      setVideoStage('hidden');
      beatRef.current = 'settled';
      setPhase('reduced');
      setBeat('settled');
      return;
    }
    // Start audio, video, and walkout beats simultaneously at t=0.00s for tight beat sync.
    playedRevealKeyRef.current = computedRevealKey;
    playedCardAudioKeyRef.current = '';
    playRevealAudioForTier(revealTier, { withWalkout: isWalkoutTier });
    if (isWalkoutTier) {
      if (!videoFailed) {
        setVideoStage('reveal');
        playRevealVideoFromStart();
      }
      beatRef.current = 'stage';
      setBeat('stage');
      setPhase('revealing');
      return;
    }
    beatRef.current = 'idle';
    setBeat('idle');
    setPhase('opening');
  }, [animationsEnabled, audioManager, computedRevealKey, isWalkoutTier, pauseAndResetVideos, playRevealAudioForTier, playRevealVideoFromStart, revealTier, videoFailed]);

  const handleReplayWalkout = useCallback(() => {
    clearRevealTimers();
    stopRevealAudio();
    audioManager?.unlock?.();
    if (!animationsEnabled) {
      pauseAndResetVideos();
      setVideoStage('hidden');
      beatRef.current = 'settled';
      setPhase('reduced');
      setBeat('settled');
      return;
    }
    playedRevealKeyRef.current = computedRevealKey;
    playedCardAudioKeyRef.current = '';
    playRevealAudioForTier(revealTier, { withWalkout: isWalkoutTier });
    if (isWalkoutTier && !videoFailed) {
      setVideoStage('reveal');
      playRevealVideoFromStart();
    }
    const startBeat = isWalkoutTier ? 'stage' : 'card';
    beatRef.current = startBeat;
    setBeat(startBeat);
    setPhase('revealing');
    // Increment replayTick so the rAF master-clock effect restarts even when already in 'revealing'.
    setReplayTick((prev) => prev + 1);
  }, [animationsEnabled, audioManager, clearRevealTimers, computedRevealKey, isWalkoutTier, pauseAndResetVideos, playRevealAudioForTier, playRevealVideoFromStart, revealTier, stopRevealAudio, videoFailed]);

  const handleToggleAnimationsClick = useCallback(() => {
    if (typeof onMenuClick === 'function') onMenuClick();
    if (animationsEnabled && (effectivePhase === 'revealing' || effectivePhase === 'opening')) {
      clearRevealTimers();
      stopRevealAudio();
      pauseAndResetVideos();
      setVideoStage('hidden');
      setPhase('reduced');
      setBeat('settled');
    }
    if (typeof onToggleAnimations === 'function') {
      onToggleAnimations();
    }
  }, [animationsEnabled, clearRevealTimers, effectivePhase, onMenuClick, onToggleAnimations, pauseAndResetVideos, stopRevealAudio]);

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
      playedRevealKeyRef.current = '';
      playedCardAudioKeyRef.current = '';
      stopRevealAudio();
      pauseAndResetVideos();
      if (previousFocusRef.current && previousFocusRef.current.isConnected) {
        previousFocusRef.current.focus();
      }
      previousFocusRef.current = null;
    };
  }, [clearRevealTimers, hasPulls, open, pauseAndResetVideos, stopRevealAudio]);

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
  const isSealedOrRipping = effectivePhase === 'sealed' || effectivePhase === 'opening';
  const showHeroSettled = effectivePhase === 'reduced' || (effectivePhase === 'revealing' && effectiveBeat === 'settled');
  const heroTriggerBadge = formatTriggerBadge(heroCard.triggerReason);
  const heroSourceLabel = heroCard.sourceLabel || formatCardSourceLabel({ acquiredVia: heroCard.acquiredVia });
  const headingText = isSummary
    ? (mode === 'single' ? (title || 'Claimed') : 'Rewards')
    : (title || 'Draft Pack');

  const arenaThemeClass = !isSummary && !isSealedOrRipping
    ? tierStageClass
    : '';

  return (
    <div
      className={`${styles.modalBackdrop} ${styles.revealFullscreenBackdrop}`}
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
        className={`${styles.revealArena} ${arenaThemeClass}`}
      >
        {/* Full-bleed stadium floodlights & pitch horizon backdrop (+ walkout reveal->loop videos) */}
        <div className={styles.stadiumBackdropFx} aria-hidden="true">
          <div className={styles.stadiumBeamLeft} />
          <div className={styles.stadiumBeamRight} />
          <div className={styles.stadiumPitchFloor} />
          {isWalkoutTier && animationsEnabled && !videoFailed ? (
            <div className={styles.revealVideoLayer}>
              <video
                ref={revealVideoRef}
                src={WALKOUT_VIDEO_REVEAL_SRC}
                muted
                playsInline
                preload="auto"
                className={`${styles.revealVideo} ${
                  effectivePhase === 'revealing' && videoStage === 'reveal'
                    ? styles.revealVideoActive
                    : ''
                }`}
                onEnded={() => {
                  setVideoStage('loop');
                  playLoopVideoFromStart();
                }}
                onError={() => setVideoFailed(true)}
              />
              <video
                ref={loopVideoRef}
                src={WALKOUT_VIDEO_LOOP_SRC}
                muted
                playsInline
                loop
                preload="auto"
                className={`${styles.revealVideo} ${
                  (effectivePhase === 'revealing' || isSummary) && videoStage === 'loop'
                    ? styles.revealVideoActive
                    : ''
                }`}
                onError={() => setVideoFailed(true)}
              />
              <div
                className={`${styles.revealVideoScrim} ${
                  isSummary ? styles.revealVideoScrimSummary : ''
                } ${
                  (effectivePhase === 'revealing' || isSummary) && videoStage !== 'hidden'
                    ? styles.revealVideoScrimActive
                    : ''
                }`}
              />
              {revealTier === 'A' && effectivePhase === 'revealing' ? (
                <div className={styles.revealVideoTintA} />
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Minimal floating top bar (always 100% visible, zero ad/nav occlusion) */}
        <header className={styles.revealHeader}>
          <div className={styles.revealTitleWrap}>
            <h2 id={titleId} className={styles.revealTitle}>{headingText}</h2>
            <span className={styles.revealCountPill}>
              {isSummary ? `${safePulls.length}` : `${safePulls.length}×`}
            </span>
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

        {/* Phase 1 & 1b: Sealed foil pack + rip-open burst */}
        {isSealedOrRipping ? (
          <div className={styles.revealArenaBody}>
            <button
              ref={primaryBtnRef}
              type="button"
              className={styles.revealPackBtn}
              disabled={effectivePhase === 'opening'}
              onClick={handleStartReveal}
              aria-label={`Tap to open ${safePulls.length} pack${safePulls.length === 1 ? '' : 's'} from ${title}`}
            >
              <SealedPackArtwork
                count={safePulls.length}
                title={title}
                idPrefix={packSvgIdPrefix}
                ripping={effectivePhase === 'opening'}
              />
            </button>

            <div className={styles.revealBottomDock}>
              {effectivePhase === 'sealed' ? (
                <button
                  type="button"
                  className={styles.fcPrimaryPill}
                  onClick={handleStartReveal}
                >
                  Tap to Open
                </button>
              ) : (
                <span className={styles.revealOpeningPulse}>Opening…</span>
              )}
            </div>
          </div>
        ) : null}

        {/* Phase 2: Rarity-tiered stadium walkout sequence */}
        {effectivePhase === 'revealing' ? (
          <div
            className={`${styles.revealArenaBody} ${styles.revealCinematicStage}`}
            data-tier={revealTier}
            data-beat={effectiveBeat}
            aria-live="polite"
          >
            <div className={styles.revealStageFx} aria-hidden="true">
              {isWalkoutTier ? <div className={styles.revealGoldBeam} /> : null}
              {isWalkoutTier ? (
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

            {isWalkoutTier && effectiveBeat === 'stage' ? (
              <div className={styles.revealBeatCard}>
                <span className={revealTier === 'B' ? styles.revealTierPillB : styles.revealTierPillA}>
                  Walkout
                </span>
                <div className={styles.revealTunnelCrest} aria-hidden="true" />
              </div>
            ) : null}

            {isWalkoutTier && effectiveBeat === 'nation' ? (
              <div className={styles.revealBeatCard}>
                {heroSnapshot.nationFlag ? (
                  <img
                    src={heroSnapshot.nationFlag}
                    alt={formatWalkoutEntityLabel(heroSnapshot.nation, 'Nation')}
                    className={styles.revealEmblemImg}
                  />
                ) : (
                  <CrestPlaceholder
                    label={formatWalkoutEntityLabel(heroSnapshot.nation, 'NAT').slice(0, 3)}
                    tier={revealTier}
                  />
                )}
                <p className={styles.revealBeatTitle}>{formatWalkoutEntityLabel(heroSnapshot.nation, 'Nation')}</p>
              </div>
            ) : null}

            {isWalkoutTier && effectiveBeat === 'position' ? (
              <div className={styles.revealBeatCard}>
                <div className={styles.revealPositionBadge}>
                  {String(heroSnapshot.position || heroCard.position || 'FC').toUpperCase()}
                </div>
                <p className={styles.revealBeatTitle}>
                  {Number(heroSnapshot.ovr) > 0 ? `${heroSnapshot.ovr} OVR` : ''}
                </p>
              </div>
            ) : null}

            {isWalkoutTier && effectiveBeat === 'club' ? (
              <div className={styles.revealBeatCard}>
                {heroSnapshot.clubFlag ? (
                  <img
                    src={heroSnapshot.clubFlag}
                    alt={formatWalkoutEntityLabel(heroSnapshot.club, 'Club')}
                    className={styles.revealEmblemImg}
                  />
                ) : (
                  <CrestPlaceholder
                    label={formatWalkoutEntityLabel(heroSnapshot.club, 'CLB').slice(0, 3)}
                    tier={revealTier}
                  />
                )}
                <p className={styles.revealBeatTitle}>{formatWalkoutEntityLabel(heroSnapshot.club, 'Club')}</p>
              </div>
            ) : null}

            {(effectiveBeat === 'card' || effectiveBeat === 'settled') ? (
              <>
                <div className={styles.revealCardCenter}>
                  {isWalkoutTier ? (
                    <div className={styles.revealConfettiLayer} aria-hidden="true">
                      {(revealTier === 'B' ? CONFETTI_PIECES_BLUE : CONFETTI_PIECES_GOLD).map((piece) => (
                        <span
                          key={piece.id}
                          className={styles.revealConfetti}
                          style={{
                            '--tx': piece.tx,
                            '--ty': piece.ty,
                            '--rot': piece.rot,
                            '--delay': piece.delay,
                            backgroundColor: piece.color
                          }}
                        />
                      ))}
                    </div>
                  ) : null}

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
                        <span className={styles.revealMetaTag}>DUP</span>
                      ) : (
                        <span className={styles.revealMetaTagNew}>NEW</span>
                      )}
                      {heroTriggerBadge ? (
                        <span className={styles.revealMetaTagGold}>{heroTriggerBadge}</span>
                      ) : null}
                    </div>

                    <div className={styles.revealHeroPlinthWrap}>
                      <div className={styles.revealHeroArtWrap}>
                        <PackCardArt snapshot={heroSnapshot} size="lg" showUntradable />
                      </div>
                      <span className={styles.revealHeroPlinth} aria-hidden="true" />
                    </div>

                    <h3 className={styles.revealHeroName}>{heroSnapshot.name}</h3>
                    <p className={styles.revealHeroMeta}>
                      {heroSnapshot.ovr} OVR · {String(heroSnapshot.position || '').toUpperCase()}
                      {heroSourceLabel ? ` · ${heroSourceLabel}` : ''}
                    </p>

                    {typeof renderCardActions === 'function' ? (
                      <div
                        className={`${styles.revealCardActions} ${styles.revealCardActionsDeferred} ${
                          showHeroSettled ? styles.revealCardActionsVisible : ''
                        }`}
                        aria-hidden={!showHeroSettled}
                      >
                        {renderCardActions(heroCard)}
                      </div>
                    ) : null}
                  </div>
                </div>

                {showHeroSettled ? (
                  <div className={`${styles.revealBottomDock} ${styles.revealBottomDockAnimated}`}>
                    {(revealTier === 'A' || revealTier === 'B') && animationsEnabled ? (
                      <button
                        type="button"
                        className={styles.revealReplayPill}
                        onClick={handleReplayWalkout}
                      >
                        ▷ Watch again
                      </button>
                    ) : null}
                    <button
                      ref={primaryBtnRef}
                      type="button"
                      className={styles.fcPrimaryPill}
                      onClick={handleSkipToSummary}
                    >
                      {safePulls.length > 1 ? 'Continue to rewards' : 'Continue'}
                    </button>
                  </div>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}

        {/* Phase 3: Animations OFF instant clean reveal */}
        {effectivePhase === 'reduced' ? (
          <div className={styles.revealArenaBody} aria-live="polite">
            <div className={styles.revealCardCenter}>
              <div className={styles.revealHeroShowcase}>
                <div className={styles.revealHeroBadges}>
                  <span className={`${styles.cardArtPoolTag} ${getPoolBadgeClass(heroCard.pool)}`}>
                    {formatPoolDisplay(heroCard.pool)}
                  </span>
                  {heroCard.isDuplicate ? (
                    <span className={styles.revealMetaTag}>DUP</span>
                  ) : (
                    <span className={styles.revealMetaTagNew}>NEW</span>
                  )}
                  {heroTriggerBadge ? (
                    <span className={styles.revealMetaTagGold}>{heroTriggerBadge}</span>
                  ) : null}
                </div>

                <div className={styles.revealHeroPlinthWrap}>
                  <div className={styles.revealHeroArtWrap}>
                    <PackCardArt snapshot={heroSnapshot} size="lg" showUntradable />
                  </div>
                  <span className={styles.revealHeroPlinth} aria-hidden="true" />
                </div>

                <h3 className={styles.revealHeroName}>{heroSnapshot.name}</h3>
                <p className={styles.revealHeroMeta}>
                  {heroSnapshot.ovr} OVR · {String(heroSnapshot.position || '').toUpperCase()}
                  {heroSourceLabel ? ` · ${heroSourceLabel}` : ''}
                </p>

                {typeof renderCardActions === 'function' ? (
                  <div className={styles.revealCardActions}>
                    {renderCardActions(heroCard)}
                  </div>
                ) : null}
              </div>
            </div>

            <div className={styles.revealBottomDock}>
              <button
                ref={primaryBtnRef}
                type="button"
                className={styles.fcPrimaryPill}
                onClick={handleSkipToSummary}
              >
                {safePulls.length > 1 ? 'Continue to rewards' : 'Continue'}
              </button>
            </div>
          </div>
        ) : null}

        {/* Phase 4: Summary grid */}
        {isSummary ? (
          <div className={styles.revealSummaryBody}>
            <div className={`${styles.revealSummaryGrid} ${safePulls.length === 1 ? styles.revealSummaryGridSingle : ''}`}>
              {sortedSummaryPulls.map(({ pull, originalIndex, isWalkout, snapshot }) => {
                const triggerBadge = formatTriggerBadge(pull.triggerReason);
                return (
                  <article
                    key={pull.inventoryItemId || pull.id || `${pull.playerId}-${originalIndex}`}
                    className={`${styles.revealSummaryCard} ${isWalkout ? styles.revealSummaryCardWalkout : ''}`}
                  >
                    <div className={styles.revealSummaryTop}>
                      <span className={styles.revealOrderTag}>#{originalIndex + 1}</span>
                      {isWalkout ? (
                        <span className={styles.revealWalkoutBadge}>
                          {safePulls.length > 1 ? 'Walkout' : 'Picked'}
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
                        <strong>{snapshot.ovr}</strong> · {String(snapshot.position || '').toUpperCase()}
                      </p>
                      <div className={styles.revealSummaryBadges}>
                        {pull.isDuplicate ? (
                          <span className={styles.revealMetaTag}>DUP</span>
                        ) : (
                          <span className={styles.revealMetaTagNew}>NEW</span>
                        )}
                        {triggerBadge ? (
                          <span className={styles.revealMetaTagGold}>{triggerBadge}</span>
                        ) : null}
                      </div>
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
                className={styles.fcPrimaryPill}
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
