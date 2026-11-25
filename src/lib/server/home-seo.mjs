import { buildRedeemOrganizationSchema } from './redeem-codes/schema.mjs';

function normalizeSiteUrl(siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://zenithfcm.com') {
  const value = String(siteUrl || '').trim() || 'https://zenithfcm.com';
  return value.replace(/\/+$/, '');
}

/**
 * Build default metadata (including Open Graph and Twitter card fields)
 * for the root `/` route before applying any DB overrides via `resolvePageSeo`.
 */
export function buildHomeDefaultMetadata(siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://zenithfcm.com') {
  const baseUrl = normalizeSiteUrl(siteUrl);
  const title = 'ZenithFCM | FC Mobile Database, Squad Builder & Redeem Codes';
  const description =
    'Explore the ultimate FC Mobile database on ZenithFCM. Compare player stats, build squads, redeem active FC Mobile codes updated daily, and read player reviews.';
  const ogImageUrl = `${baseUrl}/assets/images/1024_banner_2_upload.webp`;

  return {
    title,
    description,
    alternates: { canonical: '/' },
    openGraph: {
      title,
      description,
      url: baseUrl,
      siteName: 'ZenithFCM',
      type: 'website',
      images: [
        {
          url: ogImageUrl,
          width: 1024,
          height: 512,
          alt: title
        }
      ]
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [ogImageUrl]
    }
  };
}

/**
 * Build Organization and WebSite JSON-LD schemas for the homepage.
 */
export function buildHomeSchemas(siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://zenithfcm.com') {
  const baseUrl = normalizeSiteUrl(siteUrl);
  const organization = buildRedeemOrganizationSchema(baseUrl);
  const website = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${baseUrl}/#website`,
    name: 'ZenithFCM',
    alternateName: 'Zenith',
    url: `${baseUrl}/`,
    publisher: {
      '@type': 'Organization',
      name: 'ZenithFCM',
      url: `${baseUrl}/`
    }
  };

  return [organization, website].filter(Boolean);
}
