import { createHmac, timingSafeEqual } from 'node:crypto';

export const GUEST_RECEIPT_COOKIE = 'zenith_pack_guest';

const GUEST_RECEIPT_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;
const MAX_FUTURE_SKEW_SECONDS = 300;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const DEV_FALLBACK_SECRET = 'zenith-pack-guest-dev-secret-32-chars-minimum';

function resolveEnvSecret(env = process.env) {
  const configured = env?.AUTH_SECRET || env?.AUTH_SESSION_SECRET || env?.BLOG_SESSION_SECRET;
  if (typeof configured === 'string' && configured.trim()) {
    return configured.trim();
  }

  if (String(env?.NODE_ENV || '').trim().toLowerCase() === 'production') {
    throw new Error('Guest receipt signing secret is required in production.');
  }

  return DEV_FALLBACK_SECRET;
}

function resolveSigningSecret(secret) {
  if (secret !== undefined) {
    if (typeof secret !== 'string' || !secret.trim()) {
      throw new TypeError('Guest receipt signing secret must be a non-empty string.');
    }
    return secret.trim();
  }

  return resolveEnvSecret(process.env);
}

function resolveVerifySecret(secret) {
  if (secret !== undefined) {
    if (typeof secret !== 'string' || !secret.trim()) {
      return null;
    }
    return secret.trim();
  }

  try {
    return resolveEnvSecret(process.env);
  } catch {
    return null;
  }
}

function normalizeReceiptPayload(payload, { requireIat = false } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }

  const gid = typeof payload.gid === 'string' ? payload.gid.trim() : '';
  if (!gid) {
    return null;
  }

  if (typeof payload.welcomeBonusClaimed !== 'boolean') {
    return null;
  }

  const vouchersRemaining = payload.vouchersRemaining;
  if (typeof vouchersRemaining !== 'number' || !Number.isInteger(vouchersRemaining) || vouchersRemaining < 0) {
    return null;
  }

  let lastGrantDateUtc = null;
  if (payload.lastGrantDateUtc !== null && payload.lastGrantDateUtc !== undefined) {
    if (typeof payload.lastGrantDateUtc !== 'string') {
      return null;
    }
    const trimmedDate = payload.lastGrantDateUtc.trim();
    lastGrantDateUtc = trimmedDate || null;
  }

  let iat;
  if (payload.iat === undefined || payload.iat === null) {
    if (requireIat) {
      return null;
    }
    iat = Math.floor(Date.now() / 1000);
  } else {
    if (typeof payload.iat !== 'number' || !Number.isInteger(payload.iat) || payload.iat < 0) {
      return null;
    }
    iat = payload.iat;
  }

  return {
    gid,
    welcomeBonusClaimed: payload.welcomeBonusClaimed,
    vouchersRemaining,
    lastGrantDateUtc,
    iat
  };
}

function computeSignatureBuffer(encodedPayload, secret) {
  return createHmac('sha256', secret).update(encodedPayload).digest();
}

/**
 * Sign a guest Pack Opener receipt payload into a compact `base64url.hmacSha256` token.
 */
export function signGuestReceipt(payload, secret) {
  const signingSecret = resolveSigningSecret(secret);
  const normalized = normalizeReceiptPayload(payload, { requireIat: false });
  if (!normalized) {
    throw new TypeError('Guest receipt payload must include gid, boolean welcomeBonusClaimed, and non-negative integer vouchersRemaining.');
  }

  const encodedPayload = Buffer.from(JSON.stringify(normalized), 'utf8').toString('base64url');
  const signature = computeSignatureBuffer(encodedPayload, signingSecret).toString('base64url');
  return `${encodedPayload}.${signature}`;
}

/**
 * Verify a guest Pack Opener receipt token using constant-time HMAC comparison
 * and enforce `iat` expiry (max age) plus a bounded future clock-skew window.
 * Never throws on malformed, tampered, expired, or missing inputs.
 */
export function verifyGuestReceipt(token, secret, { nowSeconds = Math.floor(Date.now() / 1000) } = {}) {
  try {
    if (typeof token !== 'string') {
      return null;
    }

    if (typeof nowSeconds !== 'number' || !Number.isFinite(nowSeconds)) {
      return null;
    }

    const trimmed = token.trim();
    if (!trimmed) {
      return null;
    }

    const parts = trimmed.split('.');
    if (parts.length !== 2) {
      return null;
    }

    const [encodedPayload, encodedSignature] = parts;
    if (!BASE64URL_RE.test(encodedPayload) || !BASE64URL_RE.test(encodedSignature)) {
      return null;
    }

    const verifySecret = resolveVerifySecret(secret);
    if (!verifySecret) {
      return null;
    }

    const expectedSigBuffer = computeSignatureBuffer(encodedPayload, verifySecret);
    const providedSigBuffer = Buffer.from(encodedSignature, 'base64url');
    if (
      providedSigBuffer.length !== expectedSigBuffer.length
      || !timingSafeEqual(providedSigBuffer, expectedSigBuffer)
      || providedSigBuffer.toString('base64url') !== encodedSignature
    ) {
      return null;
    }

    const decoded = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    const normalized = normalizeReceiptPayload(decoded, { requireIat: true });
    if (!normalized) {
      return null;
    }

    if (
      nowSeconds - normalized.iat > GUEST_RECEIPT_MAX_AGE_SECONDS
      || normalized.iat > nowSeconds + MAX_FUTURE_SKEW_SECONDS
    ) {
      return null;
    }

    return normalized;
  } catch {
    return null;
  }
}

/**
 * Return standard cookie attributes for the HttpOnly guest receipt cookie.
 */
export function getGuestReceiptCookieOptions(env = process.env) {
  const isProd = String(env?.NODE_ENV || '').trim().toLowerCase() === 'production';
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/',
    maxAge: GUEST_RECEIPT_MAX_AGE_SECONDS
  };
}
