import SiteFooter from './SiteFooter';
import StakeStickyBanner from './StakeStickyBanner';
import Image from 'next/image';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { getTopTickerConfig } from '../../src/lib/server/top-ticker-config.mjs';
import { AuthProvider } from './auth/AuthContext.client';
import {
  RegionalAboveBanner,
  RegionalBelowBanner
} from './RegionalBannerSlots.client';
import SiteChromeAuth from './auth/SiteChromeAuth.client';
import AuthModal from './auth/AuthModal.client';
import AccountLinkingModal from './auth/AccountLinkingModal.client';
import AuthToast from './auth/AuthToast.client';

const MobileNavigation = dynamic(() => import('./MobileNavigation.client'), {
  ssr: true
});

const SiteChromeInteractions = dynamic(() => import('./SiteChromeInteractions.client'), {
  ssr: false
});

function getNavClass(activeView, view) {
  return activeView === view ? 'nav-link active' : 'nav-link';
}

function renderTickerText(text) {
  const emailPattern = /([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/gi;
  const emailAddressPattern = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;

  return String(text || '').split(emailPattern).map((part, index) =>
    emailAddressPattern.test(part) ? (
      <a key={`${part}-${index}`} href={`mailto:${part}`} className="zenith-top-ticker-email">
        {part}
      </a>
    ) : part
  );
}

export default function SiteChrome({ activeView = '', showSlider = false, children }) {
  const topTicker = getTopTickerConfig();
  const seaSponsorEnabled =
    String(process.env.ACTIVATEAD_SEA_ENABLED ?? 'true').trim().toLowerCase() !== 'false';

  return (
    <AuthProvider>
      <RegionalAboveBanner seaSponsorEnabled={seaSponsorEnabled} />
      <header className="header">
        <div className="header-content">
          <div className="logo">
            <Link href="/" data-link="" data-nav-link="" style={{ display: 'flex', alignItems: 'center', gap: '8px', textDecoration: 'none' }}>
              <Image
                src="/assets/images/zenith_logo_main.png"
                alt="Zenith logo"
                className="logo-image"
                width={48}
                height={48}
                sizes="(max-width: 768px) 34px, 48px"
                priority
              />
              <span className="logo-text">Zenith</span>
            </Link>
          </div>

          <nav className="nav-desktop">
            <Link href="/" data-link="" data-nav-link="" className={getNavClass(activeView, 'home')}>
              Home
            </Link>
            <Link href="/players" data-link="" data-nav-link="" className={getNavClass(activeView, 'players')}>
              Players
            </Link>
            <Link href="/fc-mobile-redeem-codes" data-link="" data-nav-link="" className={getNavClass(activeView, 'redeem')}>
              Redeem
            </Link>
            <Link href="/top-10/st" data-link="" data-nav-link="" className={getNavClass(activeView, 'top-10')}>
              Top 10
            </Link>
            <Link href="/blogs" data-link="" data-nav-link="" className={getNavClass(activeView, 'blogs')}>
              Blogs
            </Link>

            <div className="tools-dropdown-wrapper" style={{ alignSelf: 'center' }}>
              <button
                className={`tools-btn${activeView === 'tools' || activeView === 'streaming' || activeView === 'partners' ? ' active' : ''}`}
                id="tools-dropdown-btn"
                type="button"
                aria-haspopup="true"
                aria-expanded="false"
                aria-controls="tools-dropdown-menu"
              >
                Tools ▾
              </button>
              <div className="tools-dropdown-menu" id="tools-dropdown-menu" style={{ display: 'none' }}>
                <Link href="/tools/squad-builder" data-link="" data-nav-link="" className="tools-dropdown-item">
                  🏟️ Squad Builder
                </Link>
                <Link href="/tools/player-compare" data-link="" data-nav-link="" className="tools-dropdown-item">
                  ⚖️ Compare Players
                </Link>
                <Link href="/tools/watchlist" data-link="" data-nav-link="" className="tools-dropdown-item">
                  ❤️ Watchlist
                </Link>
                <Link
                  href="/tools/pack-opener"
                  data-link=""
                  data-nav-link=""
                  className="tools-dropdown-item tools-dropdown-item-stacked"
                  title="Pack Opener is currently under development"
                >
                  <span className="tools-dropdown-item-label">🎴 Pack Opener</span>
                  <span className="zenith-dev-badge">In Dev</span>
                </Link>
                <Link href="/streaming" data-link="" data-nav-link="" className="tools-dropdown-item">
                  🎥 Streaming
                </Link>
                <Link href="/partners" data-link="" data-nav-link="" className="tools-dropdown-item">
                  🤝 Partners
                </Link>
              </div>
            </div>
          </nav>

          <div className="header-actions">

            <SiteChromeAuth />

          </div>
        </div>
      </header>

      <RegionalBelowBanner seaSponsorEnabled={seaSponsorEnabled} />

      {activeView === 'home' && showSlider && topTicker.enabled ? (
        <aside className="zenith-top-ticker" role="status" aria-label="Community announcement">
          <p>{renderTickerText(topTicker.text)}</p>
        </aside>
      ) : null}

      {children}

      <MobileNavigation activeView={activeView} />

      <StakeStickyBanner />

      <SiteFooter />

      <SiteChromeInteractions />
      <AuthModal />
      <AccountLinkingModal />
      <AuthToast />
    </AuthProvider>
  );
}
