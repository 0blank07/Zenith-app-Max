import styles from './LagofastBanner.module.css';

export const LAGOFAST_TRACKING_URL =
  'https://lagofast.com/';

export const LAGOFAST_BANNER_ASSET =
  '/assets/images/partners/lagofast-fc-mobile-banner.webp';

export default function LagofastBanner({ position = 'above' }) {
  return (
    <aside
      className={`${styles.band} lagofast-banner`}
      data-banner-position={position}
      aria-label="Lagofast partner promotion"
    >
      <a
        href={LAGOFAST_TRACKING_URL}
        target="_blank"
        rel="sponsored noopener noreferrer"
        className={styles.bannerLink}
        aria-label="Lagofast Game Booster — Free Trial, use code ZENITH (opens in a new tab)"
      >
        <img
          src={LAGOFAST_BANNER_ASSET}
          alt="Lagofast Game Booster for FC Mobile — lower ping, boost FPS and cross-server play"
          width={2048}
          height={682}
          className={styles.bannerImage}
          loading="eager"
          fetchPriority="high"
          decoding="async"
        />
      </a>
    </aside>
  );
}
