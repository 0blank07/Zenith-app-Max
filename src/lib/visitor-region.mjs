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

    const cookieHeader = headers.get('cookie');
    if (cookieHeader) {
      const prefix = `${VISITOR_COUNTRY_COOKIE}=`;
      const cookie = cookieHeader
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(prefix));
      if (cookie) {
        const countryCode = normalizeCountryCode(safeDecodeCookieValue(cookie.slice(prefix.length)));
        if (countryCode && countryCode !== 'XX') return countryCode;
      }
    }
  }

  return '';
}
