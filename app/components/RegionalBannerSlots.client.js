'use client';

import { useEffect, useState } from 'react';
import ActivateadTopBanner from './ActivateadTopBanner';
import LagofastBanner from './LagofastBanner';
import { isSeaCountryCode, VISITOR_COUNTRY_COOKIE } from '../../src/lib/visitor-region.mjs';

function readVisitorCountryCookie() {
  if (typeof document === 'undefined') return '';

  const prefix = `${VISITOR_COUNTRY_COOKIE}=`;
  const cookie = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix));

  try {
    return cookie ? decodeURIComponent(cookie.slice(prefix.length)) : '';
  } catch {
    return '';
  }
}

export function RegionalAboveBanner({ seaSponsorEnabled = true, initialVisitorCountry = '' }) {
  const [visitorCountry, setVisitorCountry] = useState(initialVisitorCountry);

  useEffect(() => {
    if (!initialVisitorCountry) {
      setVisitorCountry(readVisitorCountryCookie());
    }
  }, [initialVisitorCountry]);

  const isSea = isSeaCountryCode(visitorCountry);
  const showSeaSponsor = isSea && seaSponsorEnabled;

  if (showSeaSponsor) {
    return <ActivateadTopBanner />;
  }

  return <LagofastBanner position="above" />;
}

export function RegionalBelowBanner({ seaSponsorEnabled = true, initialVisitorCountry = '' }) {
  const [visitorCountry, setVisitorCountry] = useState(initialVisitorCountry);

  useEffect(() => {
    if (!initialVisitorCountry) {
      setVisitorCountry(readVisitorCountryCookie());
    }
  }, [initialVisitorCountry]);

  const showLagofastBelowNavbar =
    isSeaCountryCode(visitorCountry) && seaSponsorEnabled;

  if (!showLagofastBelowNavbar) return null;

  return <LagofastBanner position="below" />;
}
