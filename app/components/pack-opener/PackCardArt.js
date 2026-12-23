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
  const bgUrl = safe?.cardBackground ? getOptimizedZenithUrl(safe.cardBackground, 384) : '';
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
            loading="lazy"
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
            loading="lazy"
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

        {(safe?.nationFlag || safe?.clubFlag || (variant === 'normal' && safe?.leagueImage)) ? (
          <div className={styles.cardArtFlags}>
            {safe?.nationFlag ? (
              <img
                src={safe.nationFlag}
                alt={safe.nation || 'Nation'}
                className={styles.cardArtFlag}
                loading="lazy"
                decoding="async"
              />
            ) : null}
            {safe?.clubFlag ? (
              <img
                src={safe.clubFlag}
                alt={safe.club || 'Club'}
                className={styles.cardArtFlag}
                loading="lazy"
                decoding="async"
              />
            ) : null}
            {variant === 'normal' && safe?.leagueImage ? (
              <img
                src={safe.leagueImage}
                alt={safe.league || 'League'}
                className={styles.cardArtFlag}
                loading="lazy"
                decoding="async"
              />
            ) : null}
          </div>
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
