export const SEA_COUNTRY_CODES = Object.freeze([
  'BN',
  'KH',
  'ID',
  'LA',
  'MY',
  'MM',
  'PH',
  'SG',
  'TH',
  'TL',
  'VN'
]);

export const STAKE_BLOCKED_COUNTRY_CODES = Object.freeze(['IN']);

export const VISITOR_COUNTRY_COOKIE = 'zenith_visitor_country';

export function normalizeCountryCode(value) {
  return String(value || '').trim().toUpperCase();
}

function safeDecodeCookieValue(value) {
  try {
    return decodeURIComponent(String(value || ''));
  } catch {
    return '';
  }
}

export function isSeaCountryCode(value) {
  const countryCode = normalizeCountryCode(value);
  return SEA_COUNTRY_CODES.includes(countryCode);
}

/**
 * Fails closed: returns true only for a valid 2-letter ISO country code
 * that is neither unknown ('XX') nor in STAKE_BLOCKED_COUNTRY_CODES (e.g. 'IN').
 */
export function shouldShowStakeBanner(value) {
  const countryCode = normalizeCountryCode(value);
  if (!/^[A-Z]{2}$/.test(countryCode) || countryCode === 'XX') {
    return false;
  }
  return !STAKE_BLOCKED_COUNTRY_CODES.includes(countryCode);
}

export function readVisitorCountryCookie(cookieHeader = typeof document === 'undefined' ? '' : document.cookie) {
  if (!cookieHeader) return '';

  const prefix = `${VISITOR_COUNTRY_COOKIE}=`;
  const cookie = String(cookieHeader)
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));
  if (!cookie) return '';

  const countryCode = normalizeCountryCode(safeDecodeCookieValue(cookie.slice(prefix.length)));
  return countryCode && countryCode !== 'XX' ? countryCode : '';
}

export function resolveVisitorCountryCode(request) {
  const geoCountry = normalizeCountryCode(request?.geo?.country);
  if (geoCountry) return geoCountry;

  const headers = request?.headers;
  if (headers?.get) {
    for (const name of [
      'cf-ipcountry',
      'x-vercel-ip-country',
      'x-country-code',
      'x-geo-country'
    ]) {
      const countryCode = normalizeCountryCode(headers.get(name));
      if (countryCode && countryCode !== 'XX') return countryCode;
    }

    const countryCode = readVisitorCountryCookie(headers.get('cookie'));
    if (countryCode) return countryCode;
  }

  return '';
}
