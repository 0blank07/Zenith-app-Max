import { buildPlayerPath } from '../../player-slug.mjs';
import { buildRedeemBreadcrumbSchema } from '../redeem-codes/schema.mjs';

const MONTH_YEAR_PATTERN =
  /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+20\d{2}\b/gi;

export function formatTopTenMonthYear(referenceDate = new Date()) {
  const date = referenceDate instanceof Date && !Number.isNaN(referenceDate.getTime()) ? referenceDate : new Date();
  return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(date);
}

/**
 * Replace stale "Month YYYY" labels (including DB-stored overrides) with the current month/year.
 */
export function refreshTopTenMonthYear(value, referenceDate = new Date()) {
  if (typeof value !== 'string' || !value.trim()) {
    return value;
  }

  const currentMonthYear = formatTopTenMonthYear(referenceDate);
  return value.replace(MONTH_YEAR_PATTERN, currentMonthYear);
}

export function applyTopTenFreshDates(metadata = {}, referenceDate = new Date()) {
  if (!metadata || typeof metadata !== 'object') {
    return metadata;
  }

  const next = { ...metadata };

  if (typeof next.title === 'string') {
    next.title = refreshTopTenMonthYear(next.title, referenceDate);
  }
  if (typeof next.description === 'string') {
    next.description = refreshTopTenMonthYear(next.description, referenceDate);
  }
  if (next.openGraph && typeof next.openGraph === 'object') {
    next.openGraph = {
      ...next.openGraph,
      ...(typeof next.openGraph.title === 'string'
        ? { title: refreshTopTenMonthYear(next.openGraph.title, referenceDate) }
        : {}),
      ...(typeof next.openGraph.description === 'string'
        ? { description: refreshTopTenMonthYear(next.openGraph.description, referenceDate) }
        : {})
    };
  }
  if (next.twitter && typeof next.twitter === 'object') {
    next.twitter = {
      ...next.twitter,
      ...(typeof next.twitter.title === 'string'
        ? { title: refreshTopTenMonthYear(next.twitter.title, referenceDate) }
        : {}),
      ...(typeof next.twitter.description === 'string'
        ? { description: refreshTopTenMonthYear(next.twitter.description, referenceDate) }
        : {})
    };
  }

  return next;
}

export function buildTopTenSchemas({
  pos = 'ST',
  title = '',
  description = '',
  rankings = [],
  siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://zenithfcm.com'
} = {}) {
  const normalizedPos = String(pos || 'ST').trim().toUpperCase();
  const baseUrl = String(siteUrl || 'https://zenithfcm.com').trim().replace(/\/+$/, '');
  const path = `/top-10/${normalizedPos.toLowerCase()}`;

  const breadcrumbSchema = buildRedeemBreadcrumbSchema(
    [
      { name: 'Home', path: '/' },
      { name: `Top 10 ${normalizedPos}`, path }
    ],
    baseUrl
  );

  const itemListElements = (Array.isArray(rankings) ? rankings : [])
    .filter((entry) => entry?.player?.playerId || entry?.player?.name)
    .map((entry, index) => {
      const playerPath = buildPlayerPath(entry.player);
      return {
        '@type': 'ListItem',
        position: Number(entry.rank) || index + 1,
        name: entry.player?.name || `Player ${index + 1}`,
        url: new URL(playerPath, baseUrl).toString()
      };
    });

  const itemListSchema = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: title || `Top 10 Best ${normalizedPos} in FC Mobile`,
    description: description || `Top 10 ${normalizedPos} player rankings in FC Mobile.`,
    url: `${baseUrl}${path}`,
    numberOfItems: itemListElements.length,
    itemListElement: itemListElements
  };

  return [breadcrumbSchema, itemListSchema].filter(Boolean);
}
