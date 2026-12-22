import { createHash } from 'node:crypto';

function compareAscii(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function canonicalizeValue(value, keyName = '') {
  if (value instanceof Date) {
    return value.toISOString();
  }

  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (Array.isArray(value)) {
    const normalizedItems = value.map((item) => canonicalizeValue(item));
    if (keyName === 'itemIds') {
      normalizedItems.sort((a, b) => compareAscii(JSON.stringify(a), JSON.stringify(b)));
    }
    return normalizedItems;
  }

  if (value && typeof value === 'object') {
    const sorted = {};
    const keys = Object.keys(value).sort(compareAscii);
    for (const key of keys) {
      const propValue = value[key];
      if (propValue === undefined) continue;
      sorted[key] = canonicalizeValue(propValue, key);
    }
    return sorted;
  }

  return value;
}

/**
 * Compute a deterministic lowercase hex SHA-256 digest over canonical key-sorted JSON.
 * Any `itemIds` array is sorted before hashing so identical sets produce identical digests.
 */
export function computeRequestHash(payload) {
  if (payload === undefined) {
    throw new TypeError('Idempotency payload must not be undefined.');
  }

  const canonical = canonicalizeValue(payload);
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

/**
 * Look up an existing idempotency ledger record for a user/key pair.
 * Returns `{ hit: false }`, `{ hit: true, responseJson }`, or `{ hit: true, conflict: true }`.
 */
export async function checkIdempotencyKey(client, { userId, key, requestHash } = {}) {
  const result = await client.query(
    `SELECT request_hash, response_json
     FROM pack_idempotency_ledger
     WHERE user_id = $1 AND idempotency_key = $2
     LIMIT 1`,
    [userId, key]
  );

  const row = result.rows[0];
  if (!row) {
    return { hit: false };
  }

  if (row.request_hash !== requestHash) {
    return { hit: true, conflict: true };
  }

  return { hit: true, responseJson: row.response_json };
}

/**
 * Persist an idempotency ledger record inside the caller's database transaction.
 */
export async function saveIdempotencyKey(client, { userId, key, action, requestHash, responseJson } = {}) {
  const serialized = JSON.stringify(responseJson ?? null);
  const result = await client.query(
    `INSERT INTO pack_idempotency_ledger (user_id, idempotency_key, action, request_hash, response_json)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     RETURNING user_id, idempotency_key, action, request_hash, response_json, created_at`,
    [userId, key, action, requestHash, serialized]
  );

  return result.rows[0] || null;
}
