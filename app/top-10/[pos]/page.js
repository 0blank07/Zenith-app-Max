import React from 'react';
import SiteChrome from '../../components/SiteChrome';
import { getTopTenRankings } from '../../../src/lib/server/top-10/repository.mjs';
import { fetchPlayersByIds } from '../../../src/lib/server/top-players.mjs';
import {
  applyTopTenFreshDates,
  buildTopTenSchemas,
  formatTopTenMonthYear,
  refreshTopTenMonthYear
} from '../../../src/lib/server/top-10/seo.mjs';
import { serializeJsonLd } from '../../../src/lib/server/redeem-codes/schema.mjs';
import PlayerPreviewMiniPlayerCard from '../../components/PlayerPreviewMiniPlayerCard';
import AdsenseAd from '../../components/AdsenseAd';
import styles from '../TopTen.module.css';
import Link from 'next/link';

export const dynamic = 'force-dynamic';
export const revalidate = 3600; // Cache for 1 hour

const POSITIONS = ['ST', 'LW', 'RW', 'CAM', 'CDM', 'CM', 'CB', 'LB', 'RB', 'GK'];

export async function generateMetadata({ params }) {
  const pos = (params?.pos || 'st').toUpperCase();
  const monthYear = formatTopTenMonthYear();
  const defaultMetadata = {
    title: `Top 10 Best ${pos} Players in FC Mobile (${monthYear})`,
    description: `Discover the best 10 ${pos} players in FC Mobile for ${monthYear}. Expert curated rankings to help you build the ultimate squad.`,
    alternates: {
      canonical: `/top-10/${pos.toLowerCase()}`
    },
  };
  const { resolvePageSeo } = await import('../../../src/lib/server/page-seo-metadata.mjs');
  const resolved = await resolvePageSeo(`/top-10/${pos.toLowerCase()}`, defaultMetadata);
  return applyTopTenFreshDates(resolved);
}

export default async function TopTenPositionPage({ params }) {
  const currentPos = String(params?.pos || 'st').trim().toUpperCase();
  
  const dbRankings = await getTopTenRankings(currentPos, 'live');
  const playerIds = dbRankings.map(r => r.playerId);
  const players = playerIds.length > 0 ? await fetchPlayersByIds(playerIds) : [];

  const rankings = dbRankings.map(r => {
    const rId = String(r.playerId || '').trim();
    const player = players.find(p => String(p.playerId || '').trim() === rId);
    return { ...r, player };
  }).filter(r => r.player);

  const { getPageH1Override, getPageCustomJsonLd, PageSeoCustomJsonLd } = await import('../../../src/lib/server/page-seo-metadata.mjs');
  const rawH1Heading = await getPageH1Override(`/top-10/${currentPos.toLowerCase()}`);
  const h1Heading = refreshTopTenMonthYear(rawH1Heading) || `Top 10 Best ${currentPos} Players (${formatTopTenMonthYear()})`;
  const customJsonLd = await getPageCustomJsonLd(`/top-10/${currentPos.toLowerCase()}`);
  const topTenSchemas = buildTopTenSchemas({
    pos: currentPos,
    title: h1Heading,
    description: `The definitive guide to the best FC Mobile ${currentPos} players, curated by experts.`,
    rankings,
    siteUrl: process.env.NEXT_PUBLIC_SITE_URL || 'https://zenithfcm.com'
  });

  return (
    <SiteChrome activeView="top-10">
      {topTenSchemas.map((schema, index) => (
        <script
          key={`top-ten-schema-${index}`}
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(schema) }}
        />
      ))}
      <PageSeoCustomJsonLd schema={customJsonLd} />
      <main className={styles.container}>
        <div className={styles.header}>
          <h1 className={styles.title}>{h1Heading}</h1>
          <p className={styles.subtitle}>
            The definitive guide to the best FC Mobile {currentPos} players, curated by experts.
          </p>
        </div>

        <nav className={styles.posTabs}>
          {POSITIONS.map(pos => (
            <Link
              key={pos}
              href={`/top-10/${pos.toLowerCase()}`}
              className={`${styles.tab} ${currentPos === pos ? styles.tabActive : ''}`}
            >
              {pos}
            </Link>
          ))}
        </nav>

        {rankings.length > 0 ? (
          <div className={styles.content}>
            <div className={styles.rankingsGrid}>
              {rankings.map((item, index) => (
                <React.Fragment key={item.playerId}>
                  <PlayerPreviewMiniPlayerCard
                    player={item.player}
                    rank={item.rank}
                    archetype={item.archetype}
                  />
                  {(index + 1) % 3 === 0 && (
                    <div style={{ gridColumn: '1 / -1', margin: '12px 0' }}>
                      <AdsenseAd 
                        slot="9548907329" 
                        format="fluid" 
                        layoutKey="-6t+ed+2i-1n-4w" 
                        style={{ margin: '0' }}
                      />
                    </div>
                  )}
                </React.Fragment>
              ))}
            </div>

            <div style={{ maxWidth: '1240px', margin: '48px auto 0', width: '100%' }}>
              <AdsenseAd slot="4153110413" format="autorelaxed" />
            </div>
          </div>
        ) : (
          <div className={styles.emptyState}>
            <div className={styles.emptyIcon}>🏆</div>
            <h3>Rankings Coming Soon</h3>
            <p>Our experts are currently analyzing the meta for {currentPos}. Check back shortly!</p>
          </div>
        )}
      </main>
    </SiteChrome>
  );
}
