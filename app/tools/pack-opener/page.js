import Link from 'next/link';
import SiteChrome from '../../components/SiteChrome';
import PackOpenerApp from '../../components/pack-opener/PackOpenerApp.client';
import styles from '../../components/pack-opener/PackOpener.module.css';
import {
  getPageCustomJsonLd,
  getPageH1Override,
  PageSeoCustomJsonLd,
  PageSeoH1,
  resolvePageSeo
} from '../../../src/lib/server/page-seo-metadata.mjs';
import {
  getActiveExtraTimePools,
  getPublicPackEventBySlug,
  listPublicPackEvents
} from '../../../src/lib/server/pack-opener/repository.mjs';

export const revalidate = 60;

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://zenithfcm.com';
const CANONICAL_PATH = '/tools/pack-opener';

const FAQ_ITEMS = [
  {
    q: 'How do draft vouchers and the daily +70 UTC reset work?',
    a: 'Every new player starts with 250 welcome vouchers once. On your first visit each UTC day (after 00:00 UTC), you receive +70 vouchers. Missed days do not stack, unused vouchers never wipe on Thursday resets, and your balance carries over up to a 650-voucher cap.'
  },
  {
    q: 'What happens when my wallet reaches 650/650 vouchers?',
    a: 'When you hold the maximum 650 vouchers, the next daily +70 grant cannot fit in your wallet. Spend vouchers before 00:00 UTC so you can claim the full upcoming daily refill.'
  },
  {
    q: 'What is the difference between Base % and Estimated Long-Run % odds?',
    a: 'Base % shows the raw chance on an unguaranteed single pull. Estimated Long-Run % accounts for the per-event Pool B and Pool A pity counters using an exact Markov chain calculation, so it reflects your true average rate over many pulls.'
  },
  {
    q: 'How are Extra Time Top 50 and Top 100 odds calculated?',
    a: 'Extra Time draws 4 unique cards without replacement from the published Top 50 (240 vouchers, 1/day) or Top 100 (120 vouchers, 2/day) pool. Each percentage shown in the Odds table reflects that card’s single-draw weight share (weightPpm) derived directly from the active pool configuration. Daily limits reset at 00:00 UTC.'
  },
  {
    q: 'Does pity progress stay safe if a draft is paused?',
    a: 'Yes. Paused events keep your existing Pool B and Pool A pity counters untouched. Opening is temporarily disabled while admins review or update the draft, and progress resumes once it reopens.'
  },
  {
    q: 'Why is My Collection capped at 250 cards?',
    a: 'The active inventory cap is 250 cards to keep browsing and exchanges fast. If opening a ×1 or ×10 draft would push you over 250, remove unwanted cards or trade them into exchanges before pulling again.'
  },
  {
    q: 'Can I play as a guest without signing in?',
    a: 'Yes. Guest mode saves your wallet, pity counters, pulls, and collection locally in your browser with the same welcome 250 and daily +70 voucher rules. Signing in syncs your state across devices.'
  },
  {
    q: 'Is the ZenithFCM Pack Opener affiliated with EA Sports or FC Mobile?',
    a: 'No. This is an independent, fan-made simulation tool built by ZenithFCM for entertainment and probability exploration. All pulls are virtual simulator cards with zero real-money value.'
  }
];

export async function generateMetadata() {
  const defaultMetadata = {
    title: 'FC Mobile Pack Opener & Draft Simulator | ZenithFCM',
    description: 'Open simulated FC Mobile drafts with transparent Base vs. Pity-Adjusted odds, daily UTC vouchers, Extra Time picks, and persistent collection tracking.',
    alternates: { canonical: CANONICAL_PATH },
    openGraph: {
      title: 'FC Mobile Pack Opener & Draft Simulator | ZenithFCM',
      description: 'Simulate FC Mobile event drafts with pity progress bars, dual-odds breakdowns, Extra Time picks, and local or synced collection tracking.',
      url: `${siteUrl}${CANONICAL_PATH}`,
      siteName: 'ZenithFCM',
      type: 'website'
    },
    twitter: {
      card: 'summary_large_image',
      title: 'FC Mobile Pack Opener & Draft Simulator | ZenithFCM',
      description: 'Open simulated FC Mobile drafts with transparent Base vs. Pity-Adjusted odds and daily UTC vouchers.'
    }
  };

  return resolvePageSeo(CANONICAL_PATH, defaultMetadata);
}

export default async function PackOpenerPage() {
  const [latestRes, upcomingRes, oldRes, extraTimeRes] = await Promise.allSettled([
    listPublicPackEvents({ view: 'latest' }),
    listPublicPackEvents({ view: 'upcoming' }),
    listPublicPackEvents({ view: 'old' }),
    getActiveExtraTimePools()
  ]);

  const latestData = latestRes.status === 'fulfilled' ? latestRes.value : null;
  const upcomingData = upcomingRes.status === 'fulfilled' ? upcomingRes.value : null;
  const oldData = oldRes.status === 'fulfilled' ? oldRes.value : null;
  const extraTimeData = extraTimeRes.status === 'fulfilled' ? extraTimeRes.value : null;

  const initialEventsByView = {
    latest: Array.isArray(latestData?.events) ? latestData.events : [],
    upcoming: Array.isArray(upcomingData?.events) ? upcomingData.events : [],
    old: Array.isArray(oldData?.events) ? oldData.events : []
  };

  const firstSlug =
    initialEventsByView.latest[0]?.slug
    || initialEventsByView.upcoming[0]?.slug
    || initialEventsByView.old[0]?.slug
    || '';

  let initialSelectedDetail = null;
  if (firstSlug) {
    try {
      initialSelectedDetail = await getPublicPackEventBySlug(firstSlug);
    } catch {
      initialSelectedDetail = null;
    }
  }

  const initialExtraTimePools = Array.isArray(extraTimeData?.pools) ? extraTimeData.pools : [];
  const initialServerNowUtc = latestData?.serverNowUtc || new Date().toISOString();
  const initialNextGrantAtUtc = latestData?.nextGrantAtUtc || null;

  const h1Heading = await getPageH1Override(CANONICAL_PATH);
  const customJsonLd = await getPageCustomJsonLd(CANONICAL_PATH);

  const breadcrumbJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {
        '@type': 'ListItem',
        position: 1,
        name: 'Home',
        item: siteUrl
      },
      {
        '@type': 'ListItem',
        position: 2,
        name: 'Tools',
        item: `${siteUrl}/tools`
      },
      {
        '@type': 'ListItem',
        position: 3,
        name: 'FC Mobile Pack Opener',
        item: `${siteUrl}${CANONICAL_PATH}`
      }
    ]
  };

  const activeTitles = initialEventsByView.latest.map((evt) => evt.name).filter(Boolean);

  return (
    <SiteChrome activeView="tools">
      <PageSeoH1 heading={h1Heading} />
      <PageSeoCustomJsonLd schema={customJsonLd} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbJsonLd) }}
      />

      <main className={styles.pageMain}>
        <aside className="zenith-dev-notice" role="status" aria-label="Feature status">
          <span className="zenith-dev-notice-pill">Under Development</span>
          <span>
            Pack Opener is currently under active development. Features and odds may change while we finish building it.
          </span>
        </aside>
        <PackOpenerApp
          initialEventsByView={initialEventsByView}
          initialSelectedDetail={initialSelectedDetail}
          initialExtraTimePools={initialExtraTimePools}
          initialServerNowUtc={initialServerNowUtc}
          initialNextGrantAtUtc={initialNextGrantAtUtc}
          hasH1Override={Boolean(h1Heading)}
        />

        <section className={styles.seoSection} aria-labelledby="pack-opener-about-heading">
          <div>
            <h2 id="pack-opener-about-heading" className={styles.seoHeading}>
              About the ZenithFCM Pack Opener
            </h2>
            <p className={styles.seoCopy}>
              Explore simulated FC Mobile event drafts without spending real money. Every draft lists its exact schedule window, Pool A/B/C player counts, neutral source label, and side-by-side Base % vs. Estimated Long-Run % odds including pity guarantees.
              {' '}Check out individual player cards anytime in the <Link href="/players">ZenithFCM player database</Link> or plan lineups inside the <Link href="/tools/squad-builder">Squad Builder</Link>.
            </p>
          </div>

          {activeTitles.length > 0 ? (
            <div>
              <h3 className={styles.seoSubHeading}>Currently Live Drafts</h3>
              <ul className={styles.activeEventsList}>
                {activeTitles.map((title) => (
                  <li key={title}>{title}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <section aria-labelledby="pack-faq-heading">
            <h3 id="pack-faq-heading" className={styles.seoHeading}>
              Frequently Asked Questions
            </h3>
            <div className={styles.faqList} style={{ marginTop: '10px' }}>
              {FAQ_ITEMS.map((item) => (
                <details key={item.q} className={styles.faqItem}>
                  <summary className={styles.faqSummary}>{item.q}</summary>
                  <p className={styles.faqAnswer}>{item.a}</p>
                </details>
              ))}
            </div>
          </section>

          <p className={styles.disclaimer}>
            Fan-made simulation tool by ZenithFCM. All card pulls, vouchers, and collections are virtual and have no real-world value. Not affiliated with, endorsed by, or connected to EA Sports or FC Mobile.
          </p>
        </section>
      </main>
    </SiteChrome>
  );
}
