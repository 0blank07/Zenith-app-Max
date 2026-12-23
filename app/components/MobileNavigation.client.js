'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';

const MOBILE_TOOL_ITEMS = [
  {
    key: 'squadbuilder',
    label: 'Squad Builder',
    href: '/tools/squad-builder',
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M3 10.5 12 4l9 6.5" />
        <path d="M5 9.5V20h14V9.5" />
        <path d="M9 20v-5h6v5" />
      </svg>
    )
  },
  {
    key: 'compare',
    label: 'Compare Players',
    href: '/tools/player-compare',
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M12 3v18" />
        <path d="M6 8h12" />
        <path d="m7 8-3 5h6l-3-5Z" />
        <path d="m17 16-3 5h6l-3-5Z" />
      </svg>
    )
  },
  {
    key: 'watchlist',
    label: 'Watchlist',
    href: '/tools/watchlist',
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
      </svg>
    )
  },
  {
    key: 'packopener',
    label: 'Pack Opener',
    badge: 'In Dev',
    href: '/tools/pack-opener',
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <rect x="4" y="3" width="16" height="18" rx="2" />
        <path d="M8 7h8" />
        <path d="M8 11h8" />
        <path d="M8 15h5" />
      </svg>
    )
  },
  {
    key: 'blogs',
    label: 'Blogs',
    href: '/blogs',
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
        <path d="M6.5 17A2.5 2.5 0 0 0 4 19.5V5a2 2 0 0 1 2-2h14v14" />
        <path d="M8 7h8" />
        <path d="M8 11h8" />
      </svg>
    )
  },
  {
    key: 'streaming',
    label: 'Streaming',
    href: '/streaming',
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <circle cx="12" cy="12" r="2" />
        <path d="M16.24 7.76a6 6 0 0 1 0 8.48" />
        <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
        <path d="M7.76 16.24a6 6 0 0 1 0-8.48" />
        <path d="M4.93 19.07a10 10 0 0 1 0-14.14" />
      </svg>
    )
  },
  {
    key: 'partners',
    label: 'Partners',
    href: '/partners',
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
        <path d="M16 3.13a4 4 0 0 1 0 7.75" />
      </svg>
    )
  }
];

const MOBILE_PREFETCH_ROUTES = Object.freeze([
  '/',
  '/players',
  '/fc-mobile-redeem-codes',
  '/tools',
  '/tools/squad-builder',
  '/tools/player-compare',
  '/tools/watchlist',
  '/tools/pack-opener',
  '/blogs',
  '/streaming',
  '/partners'
]);

function getButtonClassName(isActive, extraClassName = '') {
  return `${['mobile-nav-btn', extraClassName, isActive ? 'active' : ''].filter(Boolean).join(' ')}`;
}

export default function MobileNavigation({ activeView = '' }) {
  const router = useRouter();
  const [isToolsSheetOpen, setIsToolsSheetOpen] = useState(false);

  useEffect(() => {
    if (!isToolsSheetOpen) return undefined;

    const previousOverflow = document.body.style.overflow;
    const mediaQuery = window.matchMedia('(max-width: 767px)');
    const handleResize = (event) => {
      if (!event.matches) {
        setIsToolsSheetOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setIsToolsSheetOpen(false);
    };

    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', handleKeyDown);
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleResize);
    } else {
      mediaQuery.addListener(handleResize);
    }

    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleKeyDown);
      if (typeof mediaQuery.removeEventListener === 'function') {
        mediaQuery.removeEventListener('change', handleResize);
      } else {
        mediaQuery.removeListener(handleResize);
      }
    };
  }, [isToolsSheetOpen]);

  const navigateTo = (href) => {
    setIsToolsSheetOpen(false);
    router.push(href);
  };

  const openToolsSheet = () => {
    setIsToolsSheetOpen((current) => !current);
  };

  const closeToolsSheet = () => {
    setIsToolsSheetOpen(false);
  };

  return (
    <>
      <nav className="mobile-nav" aria-label="Mobile navigation">
        <button
          className={getButtonClassName(activeView === 'home')}
          data-view="dashboard"
          type="button"
          onClick={() => navigateTo('/')}
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            <polyline points="9 22 9 12 15 12 15 22" />
          </svg>
          <span>Home</span>
        </button>
        <button
          className={getButtonClassName(activeView === 'players')}
          data-view="database"
          type="button"
          onClick={() => navigateTo('/players')}
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.35-4.35" />
          </svg>
          <span>Players</span>
        </button>
        <button
          className={getButtonClassName(activeView === 'redeem')}
          data-view="redeem"
          type="button"
          onClick={() => navigateTo('/fc-mobile-redeem-codes')}
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M20 12h-2M4 12H2m10 10v-2m0-16V2m5 5-1.5 1.5M7 7l1.5 1.5m8 8-1.5-1.5M7 17l1.5-1.5" />
            <rect x="6" y="9" width="12" height="8" rx="2" />
          </svg>
          <span>Redeem</span>
        </button>
        <button
          className={getButtonClassName(activeView === 'top-10')}
          data-view="top-10"
          type="button"
          onClick={() => navigateTo('/top-10/st')}
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
            <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
            <path d="M4 22h16" />
            <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
            <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
            <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
          </svg>
          <span>Top 10</span>
        </button>
        <button
          className={getButtonClassName(activeView === 'tools' || isToolsSheetOpen, 'tools-btn')}
          type="button"
          title="Tools"
          aria-controls="tools-sheet"
          aria-expanded={isToolsSheetOpen}
          onClick={openToolsSheet}
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="3" y="3" width="7" height="7" />
            <rect x="14" y="3" width="7" height="7" />
            <rect x="14" y="14" width="7" height="7" />
            <rect x="3" y="14" width="7" height="7" />
          </svg>
          <span>Tools</span>
        </button>
      </nav>

      <div
        className={`tools-sheet-backdrop${isToolsSheetOpen ? ' active' : ''}`}
        aria-hidden={isToolsSheetOpen ? 'false' : 'true'}
        onClick={closeToolsSheet}
      />
      <div
        id="tools-sheet"
        className={`tools-sheet${isToolsSheetOpen ? ' active' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-hidden={isToolsSheetOpen ? 'false' : 'true'}
        aria-labelledby="mobile-tools-title"
      >
        <div className="tools-sheet-handle" />
        <div className="tools-sheet-content">
          <div className="tools-sheet-header">
            <h2 id="mobile-tools-title">Tools</h2>
            <button className="tools-sheet-close" type="button" onClick={closeToolsSheet} aria-label="Close tools menu">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
          <div className="tools-sheet-grid">
            {MOBILE_TOOL_ITEMS.map((item) => (
              <button
                key={item.key}
                className="tool-item"
                type="button"
                onClick={() => navigateTo(item.href)}
                title={item.badge ? `${item.label} is currently under development` : undefined}
              >
                <div className="tool-item-icon">{item.icon}</div>
                <span>{item.label}</span>
                {item.badge ? <span className="zenith-mobile-dev-badge">{item.badge}</span> : null}
              </button>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
