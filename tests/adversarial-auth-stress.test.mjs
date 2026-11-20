import { register } from 'node:module';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

// Register test loader to resolve Next.js subpath imports in Node ESM
register('./auth-test-loader.mjs', import.meta.url);

import {
  getAuthSecret,
  sanitizeReturnTo,
  generateCodeVerifier,
  generateCodeChallenge,
  createSignedOAuthState,
  verifySignedOAuthState,
  generateSessionToken
} from '../src/lib/server/auth/crypto.mjs';

import {
  SUPPORTED_PROVIDERS,
  isSupportedProvider,
  getAuthorizationUrl,
  exchangeCodeForTokens,
  fetchUserProfile
} from '../src/lib/server/auth/oauth-providers.mjs';

import {
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_MAX_AGE,
  getOAuthStateCookieName,
  getSessionCookieOptions,
  getOAuthStateCookieOptions,
  getCookieFromRequest,
  setSessionCookie,
  clearSessionCookie,
  setOAuthStateCookie,
  clearOAuthStateCookie,
  getClientIp,
  getSessionFromRequest
} from '../src/lib/server/auth/session.mjs';

import {
  findUserById,
  findUserByEmail,
  findOAuthAccount,
  createOAuthUserWithAccount,
  linkOAuthAccount,
  getLinkedAccounts,
  unlinkOAuthAccount,
  createSession,
  findSession,
  deleteSession
} from '../src/lib/server/auth/db.mjs';

// Dynamic imports for Next.js App Router route handlers & middleware
const loginRoute = await import('../app/api/auth/[provider]/login/route.js');
const callbackRoute = await import('../app/api/auth/[provider]/callback/route.js');
const logoutRoute = await import('../app/api/auth/logout/route.js');
const meRoute = await import('../app/api/auth/me/route.js');
const unlinkRoute = await import('../app/api/auth/unlink/route.js');
const { middleware } = await import('../middleware.js');

/**
 * Creates a mock database pool and client for test harnesses.
 */
function createMockDbPool(handlers = []) {
  const queries = [];

  const executeHandler = async (text, values) => {
    queries.push({ text: text.trim(), values });
    const normalized = text.replace(/\s+/g, ' ').trim();

    for (const handler of handlers) {
      const match = handler.match
        ? (typeof handler.match === 'function' ? handler.match(normalized, values) : normalized.includes(handler.match))
        : true;

      if (match) {
        if (handler.error) throw handler.error;
        const rows = typeof handler.rows === 'function' ? handler.rows(values) : (handler.rows || []);
        return {
          rows,
          rowCount: handler.rowCount !== undefined ? handler.rowCount : rows.length
        };
      }
    }
    return { rows: [], rowCount: 0 };
  };

  const client = {
    queries,
    query: executeHandler,
    release: () => {}
  };

  const pool = {
    queries,
    query: executeHandler,
    connect: async () => client,
    end: async () => {}
  };

  return { pool, client, queries };
}

describe('Adversarial Security & Stress Test Suite', () => {

  describe('1. Open Redirect Defense (sanitizeReturnTo)', () => {
    it('rejects protocol-relative URL attack vectors', () => {
      const attackVectors = [
        '//evil.com',
        '//evil.com/phish',
        '///evil.com',
        '////evil.com/path',
        '//127.0.0.1:8080/evil',
        '//localhost:3000/evil',
        '//attacker.org',
        '//google.com.attacker.com'
      ];

      for (const vector of attackVectors) {
        const result = sanitizeReturnTo(vector, '/fallback');
        assert.equal(
          result,
          '/fallback',
          `Expected protocol-relative vector "${vector}" to be rejected`
        );
      }
    });

    it('rejects absolute external URLs and arbitrary schemes', () => {
      const attackVectors = [
        'https://evil.com',
        'http://evil.com',
        'http://localhost:3000',
        'https://zenithfcm.com.evil.com',
        'ftp://evil.com/exploit',
        'file:///etc/passwd',
        'data:text/html,<script>alert(1)</script>',
        'blob:http://evil.com/uuid',
        'ws://evil.com/socket',
        'wss://evil.com/socket'
      ];

      for (const vector of attackVectors) {
        const result = sanitizeReturnTo(vector, '/fallback');
        assert.equal(
          result,
          '/fallback',
          `Expected scheme/external URL vector "${vector}" to be rejected`
        );
      }
    });

    it('rejects javascript: and pseudo-protocol script execution vectors', () => {
      const attackVectors = [
        'javascript:alert(document.cookie)',
        'javascript:void(0)',
        'JAVASCRIPT:alert(1)',
        'java\0script:alert(1)',
        'vbscript:msgbox(1)',
        'VBSCRIPT:alert(1)'
      ];

      for (const vector of attackVectors) {
        const result = sanitizeReturnTo(vector, '/fallback');
        assert.equal(
          result,
          '/fallback',
          `Expected script execution vector "${vector}" to be rejected`
        );
      }
    });

    it('rejects backslash evasion techniques', () => {
      const attackVectors = [
        '/\\evil.com',
        '\\evil.com',
        '\\\\evil.com',
        '\\/evil.com',
        '/\\/evil.com'
      ];

      for (const vector of attackVectors) {
        const result = sanitizeReturnTo(vector, '/fallback');
        assert.equal(
          result,
          '/fallback',
          `Expected backslash vector "${vector}" to be rejected`
        );
      }
    });

    it('rejects CRLF and HTTP response splitting attempts', () => {
      const attackVectors = [
        '/players\r\nSet-Cookie:malicious=1',
        '/tools\nLocation:http://evil.com',
        '/market\rLocation:http://evil.com',
        '/tools\r\n\r\n<script>alert(1)</script>'
      ];

      for (const vector of attackVectors) {
        const result = sanitizeReturnTo(vector, '/fallback');
        assert.equal(
          result,
          '/fallback',
          `Expected CRLF vector "${vector}" to be rejected`
        );
      }
    });

    it('preserves valid, legitimate internal application routes', () => {
      const validRoutes = [
        '/',
        '/players',
        '/players?page=2&search=messi',
        '/tools/squad-builder',
        '/tools/squad-builder?formation=433&pos=ST#bench',
        '/tools/watchlist',
        '/tools/player-compare?p1=123&p2=456',
        '/market',
        '/blogs',
        '/blogs/fc-mobile-update-2026',
        '/fc-mobile-redeem-codes'
      ];

      for (const route of validRoutes) {
        const result = sanitizeReturnTo(route, '/fallback');
        assert.equal(result, route, `Expected valid route "${route}" to be preserved`);
      }
    });

    it('handles falsy, non-string, or empty inputs safely', () => {
      assert.equal(sanitizeReturnTo('', '/fallback'), '/fallback');
      assert.equal(sanitizeReturnTo('   ', '/fallback'), '/fallback');
      assert.equal(sanitizeReturnTo(null, '/fallback'), '/fallback');
      assert.equal(sanitizeReturnTo(undefined, '/fallback'), '/fallback');
      assert.equal(sanitizeReturnTo(12345, '/fallback'), '/fallback');
      assert.equal(sanitizeReturnTo({}, '/fallback'), '/fallback');
      assert.equal(sanitizeReturnTo([], '/fallback'), '/fallback');
      assert.equal(sanitizeReturnTo(true, '/fallback'), '/fallback');
    });
  });

  describe('2. Multi-Provider Account Linking Concurrency & Conflict Defense', () => {
    let originalFetch;

    beforeEach(() => {
      originalFetch = globalThis.fetch;
    });

    afterEach(() => {
      globalThis.fetch = originalFetch;
      delete globalThis.__zenithBlogDatabasePool;
    });

    it('blocks linking if provider account is already bound to another user (Account Collision)', async () => {
      const userA = '11111111-1111-1111-1111-111111111111';
      const userB = '22222222-2222-2222-2222-222222222222';

      // State created for userB wanting to link google
      const stateToken = createSignedOAuthState({
        provider: 'google',
        action: 'link',
        userId: userB,
        returnTo: '/tools/watchlist'
      });

      // Mock provider token and profile returning google UID 'g-colliding-uid'
      globalThis.fetch = async (url) => {
        if (String(url).includes('token')) {
          return { ok: true, json: async () => ({ access_token: 'google_token' }) };
        }
        return {
          ok: true,
          json: async () => ({
            sub: 'g-colliding-uid',
            email: 'victim@gmail.com',
            name: 'Victim'
          })
        };
      };

      const { pool } = createMockDbPool([
        // Session query for userB (logged in)
        {
          match: 'FROM sessions s INNER JOIN users u ON u.id = s.user_id',
          rows: [{
            session_id: 'sess-b',
            session_user_id: userB,
            session_token: 'user_b_token',
            expires_at: new Date(Date.now() + 100000),
            user_id: userB,
            name: 'User B',
            is_active: true,
            session_version: 1
          }]
        },
        // getLinkedAccounts for userB
        {
          match: 'FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at',
          rows: [{ provider: 'discord', provider_user_id: 'discord-b' }]
        },
        // findOAuthAccount: Already bound to userA!
        {
          match: 'FROM oauth_accounts WHERE provider = $1 AND provider_user_id = $2',
          rows: [{
            id: 'acc-victim',
            user_id: userA, // Belongs to userA!
            provider: 'google',
            provider_user_id: 'g-colliding-uid'
          }]
        }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      const req = new Request(`http://localhost:3000/api/auth/google/callback?code=good_code&state=${encodeURIComponent(stateToken)}`, {
        headers: {
          cookie: `zenith_oauth_state_google=${stateToken}; zenith_session=user_b_token`
        }
      });

      const res = await callbackRoute.GET(req, { params: { provider: 'google' } });
      assert.equal(res.status, 302);
      const targetUrl = new URL(res.headers.get('location'), 'http://localhost:3000');
      assert.equal(targetUrl.pathname, '/tools/watchlist');
      assert.equal(targetUrl.searchParams.get('auth_error'), 'provider_already_linked');
    });

    it('rejects link attempt if state token was initiated by a different user session (Session Hijack Prevention)', async () => {
      const userInitiator = '11111111-1111-1111-1111-111111111111';
      const userAttacker = '99999999-9999-9999-9999-999999999999';

      // State token was minted for userInitiator
      const stateToken = createSignedOAuthState({
        provider: 'discord',
        action: 'link',
        userId: userInitiator,
        returnTo: '/tools'
      });

      // Attacker is logged in with userAttacker session
      const { pool } = createMockDbPool([
        {
          match: 'FROM sessions s INNER JOIN users u ON u.id = s.user_id',
          rows: [{
            session_id: 'sess-atk',
            session_user_id: userAttacker,
            session_token: 'attacker_session',
            expires_at: new Date(Date.now() + 100000),
            user_id: userAttacker,
            is_active: true
          }]
        },
        {
          match: 'FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at',
          rows: []
        }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      globalThis.fetch = async () => ({
        ok: true,
        json: async () => ({ access_token: 'tok', id: 'd-123', global_name: 'Name' })
      });

      const req = new Request(`http://localhost:3000/api/auth/discord/callback?code=good_code&state=${encodeURIComponent(stateToken)}`, {
        headers: {
          cookie: `zenith_oauth_state_discord=${stateToken}; zenith_session=attacker_session`
        }
      });

      const res = await callbackRoute.GET(req, { params: { provider: 'discord' } });
      assert.equal(res.status, 302);
      const targetUrl = new URL(res.headers.get('location'), 'http://localhost:3000');
      assert.equal(targetUrl.searchParams.get('auth_error'), 'user_mismatch');
    });

    it('rejects link attempt if user session is expired or invalid', async () => {
      const stateToken = createSignedOAuthState({
        provider: 'google',
        action: 'link',
        userId: 'some-user',
        returnTo: '/tools'
      });

      // No active session in DB
      const { pool } = createMockDbPool([
        { match: 'FROM sessions s INNER JOIN users u', rows: [] }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      globalThis.fetch = async () => ({
        ok: true,
        json: async () => ({ access_token: 'tok', sub: 'g-123' })
      });

      const req = new Request(`http://localhost:3000/api/auth/google/callback?code=good_code&state=${encodeURIComponent(stateToken)}`, {
        headers: {
          cookie: `zenith_oauth_state_google=${stateToken}; zenith_session=expired_session_token`
        }
      });

      const res = await callbackRoute.GET(req, { params: { provider: 'google' } });
      assert.equal(res.status, 302);
      const targetUrl = new URL(res.headers.get('location'), 'http://localhost:3000');
      assert.equal(targetUrl.searchParams.get('auth_error'), 'unauthenticated');
    });

    it('re-linking the same provider account updates profile without error (Idempotency)', async () => {
      const userId = '11111111-1111-1111-1111-111111111111';

      const stateToken = createSignedOAuthState({
        provider: 'discord',
        action: 'link',
        userId: userId,
        returnTo: '/tools'
      });

      globalThis.fetch = async (url) => {
        if (String(url).includes('token')) {
          return { ok: true, json: async () => ({ access_token: 'discord_tok' }) };
        }
        return {
          ok: true,
          json: async () => ({
            id: 'discord-already-mine',
            email: 'updated@discord.com',
            global_name: 'Updated Discord Name'
          })
        };
      };

      const { pool } = createMockDbPool([
        // Active session
        {
          match: 'FROM sessions s INNER JOIN users u',
          rows: [{
            session_id: 's1', session_user_id: userId, session_token: 'tok',
            expires_at: new Date(Date.now() + 10000), user_id: userId, is_active: true
          }]
        },
        // getLinkedAccounts
        {
          match: 'FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at',
          rows: [{ provider: 'discord', provider_user_id: 'discord-already-mine' }]
        },
        // findOAuthAccount -> already belongs to userId!
        {
          match: 'FROM oauth_accounts WHERE provider = $1 AND provider_user_id = $2',
          rows: [{
            id: 'my-acc',
            user_id: userId,
            provider: 'discord',
            provider_user_id: 'discord-already-mine'
          }]
        }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      const req = new Request(`http://localhost:3000/api/auth/discord/callback?code=good_code&state=${encodeURIComponent(stateToken)}`, {
        headers: {
          cookie: `zenith_oauth_state_discord=${stateToken}; zenith_session=tok`
        }
      });

      const res = await callbackRoute.GET(req, { params: { provider: 'discord' } });
      assert.equal(res.status, 302);
      const targetUrl = new URL(res.headers.get('location'), 'http://localhost:3000');
      assert.equal(targetUrl.searchParams.get('auth_success'), 'already_linked');
    });
  });

  describe('3. Sole Provider Lockout Prevention', () => {
    afterEach(() => {
      delete globalThis.__zenithBlogDatabasePool;
    });

    it('strictly forbids unlinking when user has only 1 OAuth provider and no password', async () => {
      const userId = 'user-locked-test';
      const { pool } = createMockDbPool([
        // findSession
        {
          match: 'FROM sessions s INNER JOIN users u',
          rows: [{
            session_id: 's1', session_user_id: userId, session_token: 'session_t',
            expires_at: new Date(Date.now() + 10000), user_id: userId,
            password_hash: null, is_active: true
          }]
        },
        // getLinkedAccounts: Only google
        {
          match: 'FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at',
          rows: [{ provider: 'google', provider_user_id: 'g-only' }]
        }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      const req = new Request('http://localhost:3000/api/auth/unlink', {
        method: 'POST',
        headers: {
          cookie: 'zenith_session=session_t',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ provider: 'google' })
      });

      const res = await unlinkRoute.POST(req);
      assert.equal(res.status, 400);
      const data = await res.json();
      assert.equal(data.success, false);
      assert.equal(data.error, 'Cannot unlink sole provider');
    });

    it('forbids unlinking when user has duplicate accounts of the same provider and no password', async () => {
      const userId = 'user-dup-test';
      const { pool } = createMockDbPool([
        // findSession
        {
          match: 'FROM sessions s INNER JOIN users u',
          rows: [{
            session_id: 's1', session_user_id: userId, session_token: 'session_t',
            expires_at: new Date(Date.now() + 10000), user_id: userId,
            password_hash: null, is_active: true
          }]
        },
        // getLinkedAccounts: Two google accounts, no other providers
        {
          match: 'FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at',
          rows: [
            { provider: 'google', provider_user_id: 'g-1' },
            { provider: 'google', provider_user_id: 'g-2' }
          ]
        }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      const req = new Request('http://localhost:3000/api/auth/unlink', {
        method: 'POST',
        headers: {
          cookie: 'zenith_session=session_t',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ provider: 'google' })
      });

      const res = await unlinkRoute.POST(req);
      assert.equal(res.status, 400);
      const data = await res.json();
      assert.equal(data.success, false);
      assert.equal(data.error, 'Cannot unlink sole provider');
    });

    it('permits unlinking sole OAuth provider if user has a password hash set', async () => {
      const userId = 'user-admin-pw';
      let deleted = false;
      let linkedCalls = 0;

      const { pool } = createMockDbPool([
        // findSession
        {
          match: 'FROM sessions s INNER JOIN users u',
          rows: [{
            session_id: 's1', session_user_id: userId, session_token: 'session_t',
            expires_at: new Date(Date.now() + 10000), user_id: userId,
            password_hash: '$2b$12$securepasswordhash', is_active: true
          }]
        },
        // getLinkedAccounts
        {
          match: 'FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at',
          rows: () => {
            linkedCalls++;
            return linkedCalls >= 3 ? [] : [{ provider: 'facebook', provider_user_id: 'fb-1' }];
          }
        },
        // unlinkOAuthAccount password check
        {
          match: 'SELECT id, password_hash FROM users WHERE id = $1',
          rows: [{ id: userId, password_hash: '$2b$12$securepasswordhash' }]
        },
        // unlinkOAuthAccount count remaining
        {
          match: 'SELECT COUNT(DISTINCT provider)::int AS remaining_providers FROM oauth_accounts',
          rows: [{ remaining_providers: 0 }]
        },
        // delete
        {
          match: 'DELETE FROM oauth_accounts WHERE user_id = $1 AND provider = $2',
          rows: [],
          rowCount: 1
        }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      const req = new Request('http://localhost:3000/api/auth/unlink', {
        method: 'POST',
        headers: {
          cookie: 'zenith_session=session_t',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ provider: 'facebook' })
      });

      const res = await unlinkRoute.POST(req);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.deepEqual(data.remainingProviders, []);
    });

    it('rejects unlink attempt for provider not linked to user with 404', async () => {
      const userId = 'user-unlinked';
      const { pool } = createMockDbPool([
        {
          match: 'FROM sessions s INNER JOIN users u',
          rows: [{
            session_id: 's1', session_user_id: userId, session_token: 'session_t',
            expires_at: new Date(Date.now() + 10000), user_id: userId, is_active: true
          }]
        },
        {
          match: 'FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at',
          rows: [{ provider: 'google', provider_user_id: 'g-1' }]
        }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      const req = new Request('http://localhost:3000/api/auth/unlink', {
        method: 'POST',
        headers: {
          cookie: 'zenith_session=session_t',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ provider: 'discord' }) // Discord is not linked
      });

      const res = await unlinkRoute.POST(req);
      assert.equal(res.status, 404);
      const data = await res.json();
      assert.equal(data.error, 'Provider account not found');
    });

    it('rejects unlink with malicious/malformed provider input', async () => {
      const userId = 'user-malicious';
      const { pool } = createMockDbPool([
        {
          match: 'FROM sessions s INNER JOIN users u',
          rows: [{
            session_id: 's1', session_user_id: userId, session_token: 'session_t',
            expires_at: new Date(Date.now() + 10000), user_id: userId, is_active: true
          }]
        }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      const badInputs = [
        "google' OR '1'='1",
        "__proto__",
        "constructor",
        "",
        null,
        123
      ];

      for (const badProvider of badInputs) {
        const req = new Request('http://localhost:3000/api/auth/unlink', {
          method: 'POST',
          headers: {
            cookie: 'zenith_session=session_t',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ provider: badProvider })
        });

        const res = await unlinkRoute.POST(req);
        assert.equal(res.status, 400);
      }
    });
  });

  describe('4. Logout & Session Invalidation Protocols', () => {
    afterEach(() => {
      delete globalThis.__zenithBlogDatabasePool;
    });

    it('POST /api/auth/logout deletes DB session and sets expiring cookie', async () => {
      let deletedToken = null;
      const { pool } = createMockDbPool([
        {
          match: (text, vals) => {
            if (text.includes('DELETE FROM sessions WHERE session_token = $1')) {
              deletedToken = vals[0];
              return true;
            }
            return false;
          },
          rowCount: 1
        }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      const req = new Request('http://localhost:3000/api/auth/logout', {
        method: 'POST',
        headers: {
          cookie: 'zenith_session=tok_to_revoke',
          accept: 'application/json'
        }
      });

      const res = await logoutRoute.POST(req);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.equal(deletedToken, 'tok_to_revoke', 'Must invoke deleteSession with token');

      // Check Set-Cookie deletion
      const setCookie = res.headers.get('set-cookie');
      assert.ok(setCookie);
      assert.ok(setCookie.includes('zenith_session='));
      assert.ok(setCookie.includes('Max-Age=0') || setCookie.includes('Expires=Thu, 01 Jan 1970'));
    });

    it('GET /api/auth/logout sanitizes open redirect in returnTo query param', async () => {
      const { pool } = createMockDbPool([
        { match: 'DELETE FROM sessions', rowCount: 1 }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      const req = new Request('http://localhost:3000/api/auth/logout?returnTo=https://evil.com/phish', {
        headers: {
          cookie: 'zenith_session=tok_to_revoke'
        }
      });

      const res = await logoutRoute.GET(req);
      assert.equal(res.status, 302);
      const redirectLocation = res.headers.get('location');
      const targetUrl = new URL(redirectLocation, 'http://localhost:3000');
      assert.equal(targetUrl.pathname, '/', 'Open redirect must be sanitized to /');
    });

    it('GET /api/auth/me returns unauthenticated for revoked/non-existent session', async () => {
      const { pool } = createMockDbPool([
        { match: 'FROM sessions s INNER JOIN users u', rows: [] }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      const req = new Request('http://localhost:3000/api/auth/me', {
        headers: {
          cookie: 'zenith_session=revoked_token'
        }
      });

      const res = await meRoute.GET(req);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.authenticated, false);
      assert.equal(data.user, null);
    });

    it('GET /api/auth/me returns unauthenticated when user is deactivated (is_active = false)', async () => {
      const { pool } = createMockDbPool([
        {
          match: 'FROM sessions s INNER JOIN users u',
          rows: [{
            session_id: 's1', session_user_id: 'u-deact', session_token: 'valid_tok',
            expires_at: new Date(Date.now() + 100000), user_id: 'u-deact', is_active: false
          }]
        }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      const req = new Request('http://localhost:3000/api/auth/me', {
        headers: {
          cookie: 'zenith_session=valid_tok'
        }
      });

      const res = await meRoute.GET(req);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.authenticated, false);
      assert.equal(data.user, null);
    });
  });

  describe('5. Public Route Immunity (Zero Login Wall Verification)', () => {
    let originalFetch;

    beforeEach(() => {
      originalFetch = globalThis.fetch;
      globalThis.fetch = async (url) => {
        if (String(url).includes('/api/internal/redirects')) {
          return new Response(JSON.stringify({}), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response('Not found', { status: 404 });
      };
    });

    afterEach(() => {
      globalThis.fetch = originalFetch;
    });

    it('middleware allows unauthenticated access to all public site routes', async () => {
      const publicRoutes = [
        '/',
        '/players',
        '/player/12345',
        '/market',
        '/tools/squad-builder',
        '/tools/player-compare',
        '/tools/watchlist',
        '/blogs',
        '/blogs/latest-fc-mobile-update',
        '/fc-mobile-redeem-codes'
      ];

      for (const route of publicRoutes) {
        const nextUrl = new URL(route, 'http://localhost:3000');
        const req = {
          nextUrl,
          method: 'GET',
          cookies: { get: () => null },
          headers: new Headers()
        };

        const res = await middleware(req);
        // Middleware returns NextResponse.next() (or undefined/status 200), NEVER a redirect to login
        if (res) {
          assert.notEqual(
            res.status,
            302,
            `Public route "${route}" must NOT redirect unauthenticated guests`
          );
          assert.notEqual(
            res.status,
            401,
            `Public route "${route}" must NOT return 401 Unauthorized`
          );
        }
      }
    });

    it('middleware strictly protects /admin routes while leaving public routes open', async () => {
      const adminUrl = new URL('/admin/posts', 'http://localhost:3000');
      const req = {
        nextUrl: adminUrl,
        method: 'GET',
        cookies: { get: () => null },
        headers: new Headers(),
        url: adminUrl.toString()
      };

      const res = await middleware(req);
      assert.ok(res, 'Admin route must produce response from middleware');
      assert.ok([302, 307].includes(res.status), `Admin route must redirect unauthenticated users to login (got ${res.status})`);
      const location = res.headers.get('location');
      assert.ok(location.includes('/admin'));
    });

    it('middleware returns 410 Gone for /blogs/redeem-codes and its subpaths to prevent doorway spillover', async () => {
      const gonePathsToTest = [
        '/blogs/redeem-codes',
        '/blogs/redeem-codes/',
        '/blogs/redeem-codes/expired-march-code'
      ];

      for (const route of gonePathsToTest) {
        const testUrl = new URL(route, 'http://localhost:3000');
        const req = {
          nextUrl: testUrl,
          method: 'GET',
          cookies: { get: () => null },
          headers: new Headers(),
          url: testUrl.toString()
        };

        const res = await middleware(req);
        assert.ok(res, `Route "${route}" must produce a response from middleware`);
        assert.equal(res.status, 410, `Route "${route}" must return 410 Gone, got ${res.status}`);
      }
    });
  });
});
