export function createIdempotencyKey() {
  const webCrypto = globalThis?.crypto;
  if (webCrypto && typeof webCrypto.randomUUID === 'function') {
    return webCrypto.randomUUID();
  }
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    webCrypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  throw new Error('Cryptographic UUID generation is unavailable; pass idempotencyKey explicitly.');
}

export async function packOpenerRequest(
  path,
  {
    method = 'GET',
    body,
    idempotencyKey,
    requiresIdempotency = false,
    fetchImpl,
    signal,
    headers = {}
  } = {}
) {
  const fetchFn = fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return {
      ok: false,
      status: 0,
      code: 'FETCH_UNAVAILABLE',
      data: null,
      error: 'Fetch API is unavailable.'
    };
  }

  const reqHeaders = {
    Accept: 'application/json',
    ...headers
  };

  if (body !== undefined) {
    reqHeaders['Content-Type'] = 'application/json';
  }
  if (requiresIdempotency) {
    const resolvedKey = typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim()
      : createIdempotencyKey();
    reqHeaders['Idempotency-Key'] = resolvedKey;
  }

  const init = {
    method,
    credentials: 'same-origin',
    headers: reqHeaders
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  if (signal !== undefined) {
    init.signal = signal;
  }

  try {
    const response = await fetchFn(path, init);
    const payload = await response.json().catch(() => null);
    if (response.ok) {
      return {
        ok: true,
        status: response.status,
        code: null,
        data: payload,
        error: null
      };
    }
    return {
      ok: false,
      status: response.status,
      code: payload?.code || `HTTP_${response.status}`,
      data: payload?.details !== undefined ? { details: payload.details } : null,
      error: payload?.error || response.statusText || 'Request failed.'
    };
  } catch (err) {
    if (err?.name === 'AbortError') {
      return {
        ok: false,
        status: 0,
        code: 'ABORTED',
        data: null,
        error: 'Request was aborted.'
      };
    }
    return {
      ok: false,
      status: 0,
      code: 'NETWORK_ERROR',
      data: null,
      error: err?.message || 'Network request failed.'
    };
  }
}

export function fetchPackEvents({ view = 'latest', fetchImpl, signal } = {}) {
  const qs = new URLSearchParams({ view: String(view || 'latest') }).toString();
  return packOpenerRequest(`/api/pack-opener/events?${qs}`, { fetchImpl, signal });
}

export function fetchPackEventBySlug(slug, { fetchImpl, signal } = {}) {
  return packOpenerRequest(`/api/pack-opener/events/${encodeURIComponent(String(slug || '').trim())}`, {
    fetchImpl,
    signal
  });
}

export function fetchExtraTimePools({ fetchImpl, signal } = {}) {
  return packOpenerRequest('/api/pack-opener/extra-time', { fetchImpl, signal });
}

export function fetchPackOpenerState({ fetchImpl, signal } = {}) {
  return packOpenerRequest('/api/pack-opener/state', { fetchImpl, signal });
}

export function fetchPackPullHistory({ limit = 50, cursor = null, fetchImpl, signal } = {}) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) {
    params.set('cursor', String(cursor));
  }
  return packOpenerRequest(`/api/pack-opener/history?${params.toString()}`, { fetchImpl, signal });
}

export function openDraftPacksRequest({ eventId, count, idempotencyKey, fetchImpl, signal } = {}) {
  return packOpenerRequest('/api/pack-opener/open', {
    method: 'POST',
    body: { eventId, count },
    idempotencyKey,
    requiresIdempotency: true,
    fetchImpl,
    signal
  });
}

export function executeExchangeRequest({
  targetEventId,
  recipe,
  itemIds,
  idempotencyKey,
  fetchImpl,
  signal
} = {}) {
  return packOpenerRequest('/api/pack-opener/exchange', {
    method: 'POST',
    body: { targetEventId, recipe, itemIds },
    idempotencyKey,
    requiresIdempotency: true,
    fetchImpl,
    signal
  });
}

export function openExtraTimePickRequest({ poolType, idempotencyKey, fetchImpl, signal } = {}) {
  return packOpenerRequest('/api/pack-opener/extra-time/open', {
    method: 'POST',
    body: { poolType },
    idempotencyKey,
    requiresIdempotency: true,
    fetchImpl,
    signal
  });
}

export function claimExtraTimePickRequest({
  pendingPickId,
  playerId,
  idempotencyKey,
  fetchImpl,
  signal
} = {}) {
  return packOpenerRequest('/api/pack-opener/extra-time/claim', {
    method: 'POST',
    body: { pendingPickId, playerId },
    idempotencyKey,
    requiresIdempotency: true,
    fetchImpl,
    signal
  });
}

export function deleteInventoryItemRequest(itemId, { fetchImpl, signal } = {}) {
  return packOpenerRequest(`/api/pack-opener/inventory/${encodeURIComponent(String(itemId || '').trim())}`, {
    method: 'DELETE',
    fetchImpl,
    signal
  });
}

export function batchDeleteInventoryRequest({ itemIds, fetchImpl, signal } = {}) {
  return packOpenerRequest('/api/pack-opener/inventory/batch-delete', {
    method: 'POST',
    body: { itemIds },
    fetchImpl,
    signal
  });
}

export function restoreInventoryItemRequest(itemId, { fetchImpl, signal } = {}) {
  return packOpenerRequest(
    `/api/pack-opener/inventory/${encodeURIComponent(String(itemId || '').trim())}/restore`,
    {
      method: 'POST',
      fetchImpl,
      signal
    }
  );
}

export function fetchGuestSessionRequest({ fetchImpl, signal } = {}) {
  return packOpenerRequest('/api/pack-opener/guest-session', { fetchImpl, signal });
}

export function syncGuestSessionRequest({ vouchersRemaining, fetchImpl, signal } = {}) {
  const body = typeof vouchersRemaining === 'number' && Number.isFinite(vouchersRemaining)
    ? { vouchersRemaining }
    : {};
  return packOpenerRequest('/api/pack-opener/guest-session', {
    method: 'POST',
    body,
    fetchImpl,
    signal
  });
}

export function importGuestCollectionRequest({ guestItems = [], guestPity = {}, fetchImpl, signal } = {}) {
  return packOpenerRequest('/api/pack-opener/guest-import', {
    method: 'POST',
    body: { guestItems, guestPity },
    fetchImpl,
    signal
  });
}
