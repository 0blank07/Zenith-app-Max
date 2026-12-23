import styles from './ActivateadTopBanner.module.css';

export const ACTIVATEAD_IFRAME_URL = 'https://ads.zenithfcm.com/';
export const ACTIVATEAD_SANDBOX_FLAGS =
  'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation';

/**
 * Sitewide non-sticky top billboard slot above the navbar (970x250 desktop, 300x250 mobile).
 * Isolated on https://ads.zenithfcm.com/ so third-party ad scripts cannot access zenithfcm.com DOM/cookies.
 */
export default function ActivateadTopBanner() {
  return (
    <aside
      className={`${styles.band} activatead-top-banner`}
      aria-label="Sponsored advertisement"
    >
      <div className={styles.frameWrap}>
        <iframe
          src={ACTIVATEAD_IFRAME_URL}
          title="Sponsored advertisement"
          sandbox={ACTIVATEAD_SANDBOX_FLAGS}
          referrerPolicy="strict-origin-when-cross-origin"
          scrolling="no"
          loading="eager"
          className={styles.frame}
        />
      </div>
    </aside>
  );
}
