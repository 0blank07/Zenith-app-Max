'use client';

import { useEffect, useRef, useState } from 'react';
import {
  readVisitorCountryCookie,
  shouldShowStakeBanner
} from '../../src/lib/visitor-region.mjs';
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
 * Fails closed: renders nothing during SSR/SSG, for India (IN), or when visitor geo is unknown.
 */
export default function StakeStickyBanner({ initialVisitorCountry = '' }) {
  const [visitorCountry, setVisitorCountry] = useState(initialVisitorCountry);
  const dockRef = useRef(null);

  useEffect(() => {
    if (initialVisitorCountry) return undefined;

    const cookieCountry = readVisitorCountryCookie();
    if (cookieCountry) {
      setVisitorCountry(cookieCountry);
      return undefined;
    }

    const controller = new AbortController();
    let active = true;

    fetch('/api/geo', {
      cache: 'no-store',
      credentials: 'same-origin',
      signal: controller.signal
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && typeof data?.country === 'string' && data.country) {
          setVisitorCountry(data.country);
        }
      })
      .catch(() => {
        // Fail closed: leave banner hidden if geo lookup fails or is aborted.
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [initialVisitorCountry]);

  const isVisible = shouldShowStakeBanner(visitorCountry);

  useEffect(() => {
    if (!isVisible) return undefined;
    const stickyBanner = dockRef.current;
    if (!stickyBanner) return undefined;

    const rootStyle = document.documentElement.style;
    const mobileNav = document.querySelector('.mobile-nav');

    const syncBottomDockMetrics = () => {
      const mobileNavVisible = mobileNav && window.getComputedStyle(mobileNav).display !== 'none';
      const mobileNavHeight = mobileNavVisible ? Math.ceil(mobileNav.getBoundingClientRect().height) : 0;
      const bannerHeight = Math.ceil(stickyBanner.getBoundingClientRect().height);
      const totalClearance = mobileNavHeight + bannerHeight;

      rootStyle.setProperty('--zenith-mobile-nav-height', `${mobileNavHeight}px`);
      rootStyle.setProperty('--zenith-sticky-banner-height', `${bannerHeight}px`);
      rootStyle.setProperty('--zenith-bottom-dock-clearance', `${totalClearance}px`);
    };

    syncBottomDockMetrics();

    let resizeObserver = null;
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(syncBottomDockMetrics);
      resizeObserver.observe(stickyBanner);
      if (mobileNav) resizeObserver.observe(mobileNav);
    }
    window.addEventListener('resize', syncBottomDockMetrics, { passive: true });

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', syncBottomDockMetrics);
      rootStyle.removeProperty('--zenith-mobile-nav-height');
      rootStyle.removeProperty('--zenith-sticky-banner-height');
      rootStyle.removeProperty('--zenith-bottom-dock-clearance');
    };
  }, [isVisible]);

  if (!isVisible) return null;

  return (
    <aside
      ref={dockRef}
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
