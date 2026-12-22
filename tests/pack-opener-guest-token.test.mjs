import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  GUEST_RECEIPT_COOKIE,
  signGuestReceipt,
  verifyGuestReceipt,
  getGuestReceiptCookieOptions
} from '../src/lib/server/pack-opener/guest-token.mjs';

import {
  computeRequestHash,
  checkIdempotencyKey,
  saveIdempotencyKey
} from '../src/lib/server/pack-opener/idempotency.mjs';

const TEST_SECRET = 'test-pack-opener-guest-secret-key-32bytes';
const MAX_AGE_SECONDS = 365 * 24 * 60 * 60;
const FIXED_NOW_SECONDS = 1_800_000_000;

describe('guest-token', () => {
  it('exposes the expected cookie name and cookie options', () => {
    assert.equal(GUEST_RECEIPT_COOKIE, 'zenith_pack_guest');

    assert.deepEqual(getGuestReceiptCookieOptions({ NODE_ENV: 'development' }), {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/',
      maxAge: 365 * 24 * 60 * 60
    });

    assert.deepEqual(getGuestReceiptCookieOptions({ NODE_ENV: 'production' }), {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 365 * 24 * 60 * 60
    });
  });

  it('round-trips valid signed guest receipt tokens', () => {
    const payload = {
      gid: 'guest-abc-123',
      welcomeBonusClaimed: true,
      vouchersRemaining: 180,
      lastGrantDateUtc: '2026-12-22',
      iat: Math.floor(Date.now() / 1000)
    };

    const token = signGuestReceipt(payload, TEST_SECRET);
    assert.equal(typeof token, 'string');
    assert.equal(token.split('.').length, 2);

    const decoded = verifyGuestReceipt(token, TEST_SECRET);
    assert.deepEqual(decoded, payload);
  });

  it('enforces token expiry and rejects far-future iat timestamps', () => {
    const basePayload = {
      gid: 'guest-expiry-test',
      welcomeBonusClaimed: true,
      vouchersRemaining: 200,
      lastGrantDateUtc: '2026-12-22'
    };

    const atMaxAge = signGuestReceipt(
      { ...basePayload, iat: FIXED_NOW_SECONDS - MAX_AGE_SECONDS },
      TEST_SECRET
    );
    assert.equal(
      verifyGuestReceipt(atMaxAge, TEST_SECRET, { nowSeconds: FIXED_NOW_SECONDS })?.gid,
      'guest-expiry-test'
    );

    const expired = signGuestReceipt(
      { ...basePayload, iat: FIXED_NOW_SECONDS - MAX_AGE_SECONDS - 1 },
      TEST_SECRET
    );
    assert.equal(
      verifyGuestReceipt(expired, TEST_SECRET, { nowSeconds: FIXED_NOW_SECONDS }),
      null
    );

    const atSkewLimit = signGuestReceipt(
      { ...basePayload, iat: FIXED_NOW_SECONDS + 300 },
      TEST_SECRET
    );
    assert.equal(
      verifyGuestReceipt(atSkewLimit, TEST_SECRET, { nowSeconds: FIXED_NOW_SECONDS })?.gid,
      'guest-expiry-test'
    );

    const farFuture = signGuestReceipt(
      { ...basePayload, iat: FIXED_NOW_SECONDS + 301 },
      TEST_SECRET
    );
    assert.equal(
      verifyGuestReceipt(farFuture, TEST_SECRET, { nowSeconds: FIXED_NOW_SECONDS }),
      null
    );
  });

  it('returns null when payload is modified after signing', () => {
    const now = Math.floor(Date.now() / 1000);
    const token = signGuestReceipt(
      {
        gid: 'guest-abc-123',
        welcomeBonusClaimed: true,
        vouchersRemaining: 100,
        lastGrantDateUtc: '2026-12-22',
        iat: now
      },
      TEST_SECRET
    );
    const [, signature] = token.split('.');
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        gid: 'guest-abc-123',
        welcomeBonusClaimed: false,
        vouchersRemaining: 250,
        lastGrantDateUtc: '2026-12-22',
        iat: now
      })
    ).toString('base64url');

    assert.equal(verifyGuestReceipt(`${tamperedPayload}.${signature}`, TEST_SECRET), null);
  });

  it('returns null when verified with the wrong secret or empty secret', () => {
    const token = signGuestReceipt(
      {
        gid: 'guest-abc-123',
        welcomeBonusClaimed: true,
        vouchersRemaining: 120,
        lastGrantDateUtc: '2026-12-22',
        iat: Math.floor(Date.now() / 1000)
      },
      TEST_SECRET
    );

    assert.equal(verifyGuestReceipt(token, 'wrong-secret-key'), null);
    assert.equal(verifyGuestReceipt(token, ''), null);
    assert.equal(verifyGuestReceipt(token, null), null);
  });

  it('returns null without throwing on malformed, empty, or non-string tokens', () => {
    const badTokens = [
      '',
      '   ',
      null,
      undefined,
      12345,
      {},
      [],
      'not-a-token',
      'a.b.c',
      '.sig',
      'payload.',
      '!!!.@@@',
      `${Buffer.from('not-json').toString('base64url')}.invalid`
    ];

    for (const bad of badTokens) {
      assert.doesNotThrow(() => verifyGuestReceipt(bad, TEST_SECRET));
      assert.equal(verifyGuestReceipt(bad, TEST_SECRET), null);
    }
  });

  it('throws when signing in production with no secret configured', () => {
    const prevEnv = {
      NODE_ENV: process.env.NODE_ENV,
      AUTH_SECRET: process.env.AUTH_SECRET,
      AUTH_SESSION_SECRET: process.env.AUTH_SESSION_SECRET,
      BLOG_SESSION_SECRET: process.env.BLOG_SESSION_SECRET
    };

    try {
      process.env.NODE_ENV = 'production';
      delete process.env.AUTH_SECRET;
      delete process.env.AUTH_SESSION_SECRET;
      delete process.env.BLOG_SESSION_SECRET;

      assert.throws(
        () => signGuestReceipt({ gid: 'guest-prod', welcomeBonusClaimed: true, vouchersRemaining: 250, lastGrantDateUtc: '2026-12-22' }),
        /secret/i
      );
    } finally {
      for (const [key, value] of Object.entries(prevEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

describe('idempotency helpers', () => {
  it('computes identical SHA-256 hash regardless of key order or itemIds order', () => {
    const hashA = computeRequestHash({
      eventId: 'evt-1',
      recipe: 'pool_b',
      itemIds: ['item-3', 'item-1', 'item-2'],
      meta: { b: 2, a: 1 }
    });

    const hashB = computeRequestHash({
      meta: { a: 1, b: 2 },
      itemIds: ['item-2', 'item-3', 'item-1'],
      recipe: 'pool_b',
      eventId: 'evt-1'
    });

    assert.match(hashA, /^[a-f0-9]{64}$/);
    assert.equal(hashA, hashB);
  });

  it('computes distinct hashes when count or eventId changes', () => {
    const base = computeRequestHash({ eventId: 'evt-1', count: 1 });
    const diffCount = computeRequestHash({ eventId: 'evt-1', count: 10 });
    const diffEvent = computeRequestHash({ eventId: 'evt-2', count: 1 });

    assert.notEqual(base, diffCount);
    assert.notEqual(base, diffEvent);
    assert.notEqual(diffCount, diffEvent);
  });

  it('checks and saves idempotency ledger rows using the provided pg client', async () => {
    const rows = new Map();
    const client = {
      async query(sql, params) {
        if (/SELECT/i.test(sql)) {
          const row = rows.get(`${params[0]}::${params[1]}`);
          return { rows: row ? [row] : [] };
        }
        if (/INSERT/i.test(sql)) {
          const record = {
            user_id: params[0],
            idempotency_key: params[1],
            action: params[2],
            request_hash: params[3],
            response_json: JSON.parse(params[4])
          };
          rows.set(`${params[0]}::${params[1]}`, record);
          return { rows: [record] };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      }
    };

    const requestHash = computeRequestHash({ eventId: 'evt-1', count: 10 });
    assert.deepEqual(
      await checkIdempotencyKey(client, { userId: 'u1', key: 'k1', requestHash }),
      { hit: false }
    );

    await saveIdempotencyKey(client, {
      userId: 'u1',
      key: 'k1',
      action: 'draft_open',
      requestHash,
      responseJson: { ok: true, count: 10 }
    });

    assert.deepEqual(
      await checkIdempotencyKey(client, { userId: 'u1', key: 'k1', requestHash }),
      { hit: true, responseJson: { ok: true, count: 10 } }
    );

    assert.deepEqual(
      await checkIdempotencyKey(client, {
        userId: 'u1',
        key: 'k1',
        requestHash: computeRequestHash({ eventId: 'evt-1', count: 1 })
      }),
      { hit: true, conflict: true }
    );
  });
});
