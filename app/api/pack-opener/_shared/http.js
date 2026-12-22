import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '../../../../src/lib/server/auth/session.mjs';
import { PackOpenerError } from '../../../../src/lib/server/pack-opener/repository.mjs';

export const PUBLIC_CACHE_HEADERS = Object.freeze({
  'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300'
});

export const NO_STORE_HEADERS = Object.freeze({
  'Cache-Control': 'no-store'
});

export const MAX_IDEMPOTENCY_KEY_LENGTH = 255;
export const MAX_GUARANTEE = 500;
export const DEFAULT_GUARANTEE_A = 70;
export const DEFAULT_GUARANTEE_B = 10;

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function jsonOk(data, status = 200, headers = NO_STORE_HEADERS) {
  return NextResponse.json(data, { status, headers });
}

export function jsonError(status, code, error, details = undefined) {
  const payload = { error, code };
  if (details !== undefined) {
    payload.details = details;
  }
  return NextResponse.json(payload, { status, headers: NO_STORE_HEADERS });
}

export function handlePackOpenerError(err, label = 'api') {
  if (
    err instanceof PackOpenerError
    || (
      err
      && typeof err.status === 'number'
      && err.status >= 400
      && err.status < 600
      && typeof err.code === 'string'
    )
  ) {
    return jsonError(err.status, err.code, err.message, err.details);
  }

  console.error('[pack-opener-api]', label, err?.name || 'Error', err?.code || 'INTERNAL_ERROR');
  return jsonError(500, 'INTERNAL_ERROR', 'An unexpected server error occurred.');
}

export async function parseJsonBody(request, { allowEmpty = false } = {}) {
  let rawText;
  try {
    rawText = await request.text();
  } catch {
    return { response: jsonError(400, 'INVALID_JSON', 'Request body must be valid JSON.') };
  }

  if (!rawText || !rawText.trim()) {
    if (allowEmpty) {
      return { body: {} };
    }
    return { response: jsonError(400, 'INVALID_JSON', 'Request body must be valid JSON.') };
  }

  try {
    const parsed = JSON.parse(rawText);
    if (!isPlainObject(parsed)) {
      return { response: jsonError(400, 'INVALID_JSON', 'Request body must be a JSON object.') };
    }
    return { body: parsed };
  } catch {
    return { response: jsonError(400, 'INVALID_JSON', 'Request body must be valid JSON.') };
  }
}

export function requireIdempotencyKey(request) {
  const raw = request?.headers?.get?.('idempotency-key')
    ?? request?.headers?.get?.('Idempotency-Key')
    ?? '';
  const key = typeof raw === 'string' ? raw.trim() : '';

  if (!key) {
    return {
      response: jsonError(400, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency-Key header is required.')
    };
  }

  if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    return {
      response: jsonError(
        400,
        'INVALID_IDEMPOTENCY_KEY',
        `Idempotency-Key header must be ${MAX_IDEMPOTENCY_KEY_LENGTH} characters or fewer.`
      )
    };
  }

  return { key };
}

export async function requireAuthenticatedUser(request) {
  const session = await getSessionFromRequest(request);
  if (!session?.user?.id) {
    return {
      response: jsonError(401, 'UNAUTHORIZED', 'Authentication required.')
    };
  }
  return { user: session.user, session: session.session };
}

export function getSearchParams(request) {
  return new URL(request.url).searchParams;
}

export function requireNonEmptyParam(value, code, message) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) {
    return { response: jsonError(400, code, message) };
  }
  return { value: text };
}

function parseStrictPositiveInt(raw) {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) ? raw : NaN;
  }
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const num = Number(raw.trim());
    return Number.isSafeInteger(num) ? num : NaN;
  }
  return NaN;
}

export function validateGuaranteeBounds(body) {
  const hasA = Object.hasOwn(body, 'guaranteeA') || Object.hasOwn(body, 'guarantee_a');
  const hasB = Object.hasOwn(body, 'guaranteeB') || Object.hasOwn(body, 'guarantee_b');

  const guaranteeA = hasA
    ? parseStrictPositiveInt(body.guaranteeA ?? body.guarantee_a)
    : DEFAULT_GUARANTEE_A;
  const guaranteeB = hasB
    ? parseStrictPositiveInt(body.guaranteeB ?? body.guarantee_b)
    : DEFAULT_GUARANTEE_B;

  if (hasA && (!Number.isSafeInteger(guaranteeA) || guaranteeA < 1 || guaranteeA > MAX_GUARANTEE)) {
    return {
      response: jsonError(
        400,
        'INVALID_GUARANTEE',
        `guaranteeA must be an integer between 1 and ${MAX_GUARANTEE}.`
      )
    };
  }

  if (hasB && (!Number.isSafeInteger(guaranteeB) || guaranteeB < 1 || guaranteeB > MAX_GUARANTEE)) {
    return {
      response: jsonError(
        400,
        'INVALID_GUARANTEE',
        `guaranteeB must be an integer between 1 and ${MAX_GUARANTEE}.`
      )
    };
  }

  if (guaranteeB > guaranteeA) {
    return {
      response: jsonError(
        400,
        'INVALID_GUARANTEE',
        'guaranteeB must be less than or equal to guaranteeA.'
      )
    };
  }

  return { ok: true };
}
