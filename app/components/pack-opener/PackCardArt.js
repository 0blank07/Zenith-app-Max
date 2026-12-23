'use client';

import { getOptimizedZenithUrl } from '../../../src/lib/image-optimization.mjs';
import { UNTRADABLE_CARD_BADGE_URL } from '../image-asset-urls';
import { getPlayerCardVariant } from '../player-detail-utils';
import styles from './PackOpener.module.css';

const SIZE_CLASS_MAP = {
  sm: styles.cardArtSm,
  md: styles.cardArtMd,
  lg: styles.cardArtLg
};

export function CollectionIcon({ className = '', size = 18 }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="4" y="6" width="12" height="15" rx="2" />
      <path d="M8 6V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-2" />
      <path d="M8 12h4" />
      <path d="M8 15.5h3" />
    </svg>
  );
}

export function TicketIcon({ className = '', size = 16 }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z" />
      <path d="M13 5v2" />
      <path d="M13 17v2" />
      <path d="M13 11v2" />
    </svg>
  );
}

export function SoundOnIcon({ className = '', size = 17 }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </svg>
  );
}

export function SoundOffIcon({ className = '', size = 17 }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <line x1="22" y1="9" x2="16" y2="15" />
      <line x1="16" y1="9" x2="22" y2="15" />
    </svg>
  );
}

export function MotionOnIcon({ className = '', size = 17 }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3z" />
    </svg>
  );
}

export function MotionOffIcon({ className = '', size = 17 }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l1.5 4.6" />
      <path d="M15.4 10.5L21 12l-4.2 1.4" />
      <path d="M12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l4.2-1.4" />
      <line x1="3" y1="3" x2="21" y2="21" />
    </svg>
  );
}

export function HapticsOnIcon({ className = '', size = 17 }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="8" y="4" width="8" height="16" rx="2" />
      <path d="M4.5 9.5a5 5 0 0 0 0 5" />
      <path d="M19.5 9.5a5 5 0 0 1 0 5" />
    </svg>
  );
}

export function HapticsOffIcon({ className = '', size = 17 }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="8" y="4" width="8" height="16" rx="2" />
      <line x1="3" y1="3" x2="21" y2="21" />
    </svg>
  );
}

export function InfoIcon({ className = '', size = 15 }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5" />
      <path d="M12 8h.01" />
    </svg>
  );
}

export function ChevronLeftIcon({ className = '', size = 18 }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="15 18 9 12 15 6" />
    </svg>
  );
}

export function ChevronRightIcon({ className = '', size = 18 }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="9 18 15 12 9 6" />
    </svg>
  );
}

export function PackCardArt({
  snapshot,
  size = 'md',
  poolLabel = '',
  showUntradable = true
}) {
  const safe = snapshot && typeof snapshot === 'object' ? snapshot : null;
  const ovr = Number(safe?.ovr) > 0 ? Math.floor(Number(safe.ovr)) : null;
  const position = safe?.position ? String(safe.position).toUpperCase() : 'FC';
  const name = safe?.name ? String(safe.name) : 'Player Card';
  const variant = getPlayerCardVariant(safe);
  const sizeClass = SIZE_CLASS_MAP[size] || styles.cardArtMd;
  const bgUrl = safe?.cardBackground ? getOptimizedZenithUrl(safe.cardBackground, 1024) : '';
  const playerUrl = safe?.playerImage ? getOptimizedZenithUrl(safe.playerImage, 256) : '';
  const poolBadgeClass =
    poolLabel === 'A'
      ? styles.poolBadgeA
      : poolLabel === 'B'
        ? styles.poolBadgeB
        : poolLabel === 'C'
          ? styles.poolBadgeC
          : '';

  return (
    <div className={`${styles.cardArt} ${sizeClass}`}>
      {poolLabel ? (
        <span className={`${styles.cardArtPoolTag} ${poolBadgeClass}`}>
          Pool {poolLabel}
        </span>
      ) : null}

      <div className={styles.cardArtFrame}>
        {bgUrl ? (
          <img
            src={bgUrl}
            alt=""
            className={styles.cardArtBg}
            loading={size === 'lg' ? 'eager' : 'lazy'}
            decoding="async"
          />
        ) : (
          <div className={styles.cardArtFallbackBg} aria-hidden="true" />
        )}

        {playerUrl ? (
          <img
            src={playerUrl}
            alt={name}
            className={styles.cardArtPlayer}
            loading={size === 'lg' ? 'eager' : 'lazy'}
            decoding="async"
          />
        ) : null}

        <div
          className={styles.cardArtOvr}
          style={{ color: safe?.colorRating || '#FFFFFF' }}
        >
          {ovr ?? '--'}
        </div>
        <div
          className={styles.cardArtPos}
          style={{ color: safe?.colorPosition || '#FFFFFF' }}
        >
          {position}
        </div>
        <div
          className={styles.cardArtName}
          style={{ color: safe?.colorName || '#FFFFFF' }}
        >
          {name}
        </div>

        {safe?.nationFlag ? (
          <img
            src={safe.nationFlag}
            alt={safe.nation || 'Nation'}
            className={`${styles.cardArtFlag} ${
              variant === 'normal' ? styles.cardArtNationNormal : styles.cardArtNationHero
            }`}
            loading="lazy"
            decoding="async"
          />
        ) : null}
        {variant === 'normal' && safe?.leagueImage ? (
          <img
            src={safe.leagueImage}
            alt={safe.league || 'League'}
            className={`${styles.cardArtFlag} ${styles.cardArtLeagueNormal}`}
            loading="lazy"
            decoding="async"
          />
        ) : null}
        {safe?.clubFlag ? (
          <img
            src={safe.clubFlag}
            alt={safe.club || 'Club'}
            className={`${styles.cardArtFlag} ${
              variant === 'normal' ? styles.cardArtClubNormal : styles.cardArtClubHero
            }`}
            loading="lazy"
            decoding="async"
          />
        ) : null}

        {showUntradable && safe?.isUntradable ? (
          <img
            src={UNTRADABLE_CARD_BADGE_URL}
            alt="Untradable"
            className={styles.cardArtUntradable}
            loading="lazy"
            decoding="async"
          />
        ) : null}
      </div>
    </div>
  );
}
