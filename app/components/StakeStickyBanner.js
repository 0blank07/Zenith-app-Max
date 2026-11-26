import styles from './StakeStickyBanner.module.css';

export const STAKE_TRACKING_URL = 'https://stake.ac/?c=ZenithFCM';

export const STAKE_BANNER_ASSETS = Object.freeze({
  mobileAnimated: '/assets/images/partners/stake-sports-320x50.gif',
  mobileStatic: '/assets/images/partners/stake-sports-320x50.png',
  desktopAnimated: '/assets/images/partners/stake-sports-728x90.gif',
  desktopStatic: '/assets/images/partners/stake-sports-728x90.png'
});

/**
 * Exclusive sticky footer sponsorship banner (320x50 mobile, 728x90 desktop).
 * Swaps to static PNG creatives automatically when prefers-reduced-motion is enabled.
 */
export default function StakeStickyBanner() {
  return (
    <aside
      className={`${styles.dock} stake-sticky-banner`}
      aria-label="Official partner promotion"
    >
      <a
        href={STAKE_TRACKING_URL}
        target="_blank"
        rel="sponsored noopener noreferrer"
        className={styles.bannerLink}
        aria-label="Stake.com Sports Betting — Play Now (opens in a new tab)"
      >
        <picture className={styles.picture}>
          <source
            media="(prefers-reduced-motion: reduce) and (max-width: 767px)"
            srcSet={STAKE_BANNER_ASSETS.mobileStatic}
            width={320}
            height={50}
          />
          <source
            media="(prefers-reduced-motion: reduce) and (min-width: 768px)"
            srcSet={STAKE_BANNER_ASSETS.desktopStatic}
            width={728}
            height={90}
          />
          <source
            media="(max-width: 767px)"
            srcSet={STAKE_BANNER_ASSETS.mobileAnimated}
            width={320}
            height={50}
          />
          <img
            src={STAKE_BANNER_ASSETS.desktopAnimated}
            alt="Stake.com Sports Betting — Play Now"
            width={728}
            height={90}
            className={styles.bannerImage}
            decoding="async"
            fetchPriority="low"
          />
        </picture>
      </a>
    </aside>
  );
}
