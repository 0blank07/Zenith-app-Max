import { NextResponse } from 'next/server';
import {
  resolveVisitorCountryCode,
  VISITOR_COUNTRY_COOKIE
} from '../../../src/lib/visitor-region.mjs';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function isKnownIsoCountryCode(code) {
  return /^[A-Z]{2}$/.test(code) && code !== 'XX';
}

export async function GET(request) {
  const resolved = resolveVisitorCountryCode(request);
  const country = isKnownIsoCountryCode(resolved) ? resolved : '';

  const response = NextResponse.json(
    { country },
    {
      headers: {
        'Cache-Control': 'private, no-store, max-age=0, must-revalidate',
        Vary: 'CF-IPCountry, X-Vercel-IP-Country, X-Country-Code, X-Geo-Country, Cookie'
      }
    }
  );

  if (country) {
    response.cookies.set(VISITOR_COUNTRY_COOKIE, country, {
      path: '/',
      maxAge: 60 * 60 * 24,
      sameSite: 'lax',
      secure: request?.nextUrl?.protocol === 'https:' || process.env.NODE_ENV === 'production'
    });
  }

  return response;
}
