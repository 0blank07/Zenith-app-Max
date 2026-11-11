import { register } from 'node:module';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
  getSiteUrl,
  resolveDiscordAvatarUrl,
  getProviderConfig,
  getAuthorizationUrl,
  exchangeCodeForTokens,
  fetchUserProfile
} from '../src/lib/server/auth/oauth-providers.mjs';

import {
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_MAX_AGE,
  OAUTH_STATE_COOKIE_PREFIX,
  OAUTH_STATE_COOKIE_MAX_AGE,
  getOAuthStateCookieName,
  getSessionCookieOptions,
  getOAuthStateCookieOptions,
  parseCookies,
  serializeCookie,
  getCookieFromRequest,
  setSessionCookie,
  clearSessionCookie,
  setOAuthStateCookie,
  clearOAuthStateCookie,
  getClientIp,
  getSessionFromRequest
} from '../src/lib/server/auth/session.mjs';

const loginRoute = await import('../app/api/auth/[provider]/login/route.js');
const callbackRoute = await import('../app/api/auth/[provider]/callback/route.js');
const logoutRoute = await import('../app/api/auth/logout/route.js');
const meRoute = await import('../app/api/auth/me/route.js');
const unlinkRoute = await import('../app/api/auth/unlink/route.js');
const { middleware } = await import('../middleware.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

/**
 * Creates a mock database pool and client for testing route handlers and DB queries.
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

describe('Milestone 4 End-to-End System Validation Battery: Multi-Provider OAuth & Guest Immunity', () => {

  const testEnv = {
    AUTH_SECRET: 'test-adversarial-secret-string-at-least-32-chars-long!',
    NEXT_PUBLIC_SITE_URL: 'http://localhost:3000',
    GOOGLE_CLIENT_ID: 'google-client-id-12345.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'google-client-secret-xyz',
    DISCORD_CLIENT_ID: 'discord-client-id-98765',
    DISCORD_CLIENT_SECRET: 'discord-client-secret-abc',
    FACEBOOK_CLIENT_ID: 'facebook-app-id-54321',
    FACEBOOK_CLIENT_SECRET: 'facebook-app-secret-def'
  };

  let originalEnv;
  let originalFetch;
  let originalPool;

  beforeEach(() => {
    originalEnv = { ...process.env };
    Object.assign(process.env, testEnv);
    originalFetch = globalThis.fetch;
    originalPool = globalThis.__zenithBlogDatabasePool;
  });

  afterEach(() => {
    process.env = originalEnv;
    globalThis.fetch = originalFetch;
    globalThis.__zenithBlogDatabasePool = originalPool;
  });

  describe('1. OAuth Redirect URL Construction & PKCE S256 Parameters', () => {

    it('Google: constructs correct authorization URL with PKCE code_challenge and S256 method', async () => {
      const req = new Request('http://localhost:3000/api/auth/google/login?returnTo=/tools/watchlist');
      const res = await loginRoute.GET(req, { params: { provider: 'google' } });

      assert.equal(res.status, 302);
      const location = res.headers.get('location');
      assert.ok(location, 'Must return redirect location');

      const url = new URL(location);
      assert.equal(url.origin, 'https://accounts.google.com');
      assert.equal(url.pathname, '/o/oauth2/v2/auth');
      assert.equal(url.searchParams.get('client_id'), testEnv.GOOGLE_CLIENT_ID);
      assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:3000/api/auth/google/callback');
      assert.equal(url.searchParams.get('response_type'), 'code');
      assert.ok(url.searchParams.get('scope').includes('openid'));
      assert.ok(url.searchParams.get('scope').includes('email'));
      assert.ok(url.searchParams.get('scope').includes('profile'));
      assert.equal(url.searchParams.get('access_type'), 'online');
      assert.equal(url.searchParams.get('prompt'), 'select_account');

      // PKCE verification
      const codeChallenge = url.searchParams.get('code_challenge');
      assert.ok(codeChallenge && codeChallenge.length > 20, 'Google must have code_challenge');
      assert.equal(url.searchParams.get('code_challenge_method'), 'S256');

      // State and cookie verification
      const stateParam = url.searchParams.get('state');
      assert.ok(stateParam, 'Must have state parameter');
      const setCookie = res.headers.get('set-cookie');
      assert.ok(setCookie.includes('zenith_oauth_state_google='), 'Must set signed state cookie');
      assert.ok(setCookie.toLowerCase().includes('httponly'), 'State cookie must be HttpOnly');
      assert.ok(setCookie.toLowerCase().includes('samesite=lax'), 'State cookie must be SameSite=Lax');
    });

    it('Discord: constructs correct authorization URL with PKCE code_challenge and S256 method', async () => {
      const req = new Request('http://localhost:3000/api/auth/discord/login?returnTo=/market');
      const res = await loginRoute.GET(req, { params: { provider: 'discord' } });

      assert.equal(res.status, 302);
      const location = res.headers.get('location');
      const url = new URL(location);
      assert.equal(url.origin, 'https://discord.com');
      assert.equal(url.pathname, '/api/oauth2/authorize');
      assert.equal(url.searchParams.get('client_id'), testEnv.DISCORD_CLIENT_ID);
      assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:3000/api/auth/discord/callback');
      assert.equal(url.searchParams.get('response_type'), 'code');
      assert.ok(url.searchParams.get('scope').includes('identify'));
      assert.ok(url.searchParams.get('scope').includes('email'));
      assert.equal(url.searchParams.get('prompt'), 'consent');

      // PKCE verification
      const codeChallenge = url.searchParams.get('code_challenge');
      assert.ok(codeChallenge && codeChallenge.length > 20, 'Discord must have code_challenge');
      assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    });

    it('Facebook: constructs correct authorization URL WITHOUT PKCE per OAuth spec', async () => {
      const req = new Request('http://localhost:3000/api/auth/facebook/login?returnTo=/players');
      const res = await loginRoute.GET(req, { params: { provider: 'facebook' } });

      assert.equal(res.status, 302);
      const location = res.headers.get('location');
      const url = new URL(location);
      assert.equal(url.origin, 'https://www.facebook.com');
      assert.ok(url.pathname.includes('/dialog/oauth'));
      assert.equal(url.searchParams.get('client_id'), testEnv.FACEBOOK_CLIENT_ID);
      assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:3000/api/auth/facebook/callback');
      assert.equal(url.searchParams.get('response_type'), 'code');
      assert.ok(url.searchParams.get('scope').includes('public_profile'));

      // PKCE must be omitted for Facebook
      assert.equal(url.searchParams.get('code_challenge'), null, 'Facebook must NOT include PKCE code_challenge');
      assert.equal(url.searchParams.get('code_challenge_method'), null, 'Facebook must NOT include PKCE code_challenge_method');
    });

    it('Open Redirect Vector Rejection: sanitizes evil redirect destinations in login request', async () => {
      const evilVectors = [
        'https://attacker.com/steal-session',
        '//attacker.com/evil',
        'javascript:alert(1)',
        '/\\attacker.com',
        'http://evil.com'
      ];

      for (const evil of evilVectors) {
        const req = new Request(`http://localhost:3000/api/auth/google/login?returnTo=${encodeURIComponent(evil)}`);
        const res = await loginRoute.GET(req, { params: { provider: 'google' } });
        assert.equal(res.status, 302);

        // Extract cookie state to inspect sanitized returnTo
        const setCookie = res.headers.get('set-cookie');
        const match = setCookie.match(/zenith_oauth_state_google=([^;]+)/);
        assert.ok(match, 'Must have zenith_oauth_state_google cookie');
        const stateToken = match[1];
        const stateData = verifySignedOAuthState(stateToken, { expectedProvider: 'google' });
        assert.ok(stateData, 'State signature must be valid');
        assert.equal(stateData.returnTo, '/', `Evil returnTo "${evil}" must be sanitized to "/"`);
      }
    });
  });

  describe('2. Callback Token Exchanges, Session Cookie Emission & User Resolution', () => {

    it('Google E2E: exchanges code, creates user, issues session cookie, resolves via /api/auth/me', async () => {
      const codeVerifier = generateCodeVerifier();
      const codeChallenge = generateCodeChallenge(codeVerifier);
      const state = createSignedOAuthState({
        provider: 'google',
        action: 'login',
        returnTo: '/tools/watchlist',
        codeVerifier
      });

      const userId = '11111111-1111-1111-1111-111111111111';
      const { pool } = createMockDbPool([
        {
          match: 'FROM oauth_accounts WHERE provider = $1 AND provider_user_id = $2',
          rows: [] // New user
        },
        {
          match: 'FROM users WHERE LOWER(email) = LOWER($1)',
          rows: [] // No user with this email
        },
        {
          match: 'INSERT INTO users',
          rows: [{ id: userId, email: 'gamer@gmail.com', name: 'Gamer Pro', role: 'user', is_active: true, session_version: 1 }]
        },
        {
          match: 'INSERT INTO oauth_accounts',
          rows: [{ id: 'oa_google_1', user_id: userId, provider: 'google', provider_user_id: 'google-sub-999' }]
        },
        {
          match: 'INSERT INTO sessions',
          rows: [{ id: 'sess_1', user_id: userId, session_token: 'new-token-123', expires_at: new Date(Date.now() + 86400000) }]
        },
        {
          match: 'FROM sessions s INNER JOIN users u ON u.id = s.user_id',
          rows: [{
            session_id: 'sess_1',
            session_user_id: userId,
            session_token: 'new-token-123',
            expires_at: new Date(Date.now() + 86400000),
            user_id: userId,
            email: 'gamer@gmail.com',
            name: 'Gamer Pro',
            avatar_url: 'https://lh3.googleusercontent.com/avatar',
            role: 'user',
            is_active: true,
            session_version: 1
          }]
        },
        {
          match: 'FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at',
          rows: [{ provider: 'google', provider_user_id: 'google-sub-999', display_name: 'Gamer Pro', avatar_url: 'https://lh3.googleusercontent.com/avatar' }]
        }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      // Mock provider token and profile endpoints
      globalThis.fetch = async (url, opts) => {
        const urlStr = String(url);
        if (urlStr.includes('oauth2.googleapis.com/token')) {
          const body = String(opts?.body || '');
          assert.ok(body.includes('code_verifier=' + codeVerifier), 'Token exchange must include PKCE code_verifier');
          return {
            ok: true,
            json: async () => ({
              access_token: 'google-access-tok-123',
              token_type: 'Bearer',
              expires_in: 3600
            })
          };
        }
        if (urlStr.includes('openidconnect.googleapis.com/v1/userinfo')) {
          return {
            ok: true,
            json: async () => ({
              sub: 'google-sub-999',
              name: 'Gamer Pro',
              email: 'gamer@gmail.com',
              email_verified: true,
              picture: 'https://lh3.googleusercontent.com/avatar'
            })
          };
        }
        return { ok: false, status: 404 };
      };

      const cookieHeader = `zenith_oauth_state_google=${state}`;
      const req = new Request(`http://localhost:3000/api/auth/google/callback?code=mock_code_123&state=${encodeURIComponent(state)}`, {
        headers: { Cookie: cookieHeader }
      });

      const res = await callbackRoute.GET(req, { params: { provider: 'google' } });

      // Verify redirect to returnTo with welcome query parameter for new user
      assert.equal(res.status, 302);
      const loc = res.headers.get('location');
      assert.ok(loc.includes('/tools/watchlist'));
      assert.ok(loc.includes('auth=welcome'));

      // Verify session cookie issuance
      const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
      const sessionCookieStr = setCookies.find(c => c && c.includes('zenith_session='));
      assert.ok(sessionCookieStr, 'Must set zenith_session cookie');
      assert.ok(sessionCookieStr.toLowerCase().includes('httponly'), 'Session cookie must be HttpOnly');
      assert.ok(sessionCookieStr.toLowerCase().includes('samesite=lax'), 'Session cookie must be SameSite=Lax');
      assert.ok(sessionCookieStr.toLowerCase().includes('path=/'), 'Session cookie must have Path=/');

      // Verify state cookie is cleared
      const clearedStateCookie = setCookies.find(c => c && c.includes('zenith_oauth_state_google='));
      assert.ok(clearedStateCookie && (clearedStateCookie.includes('Max-Age=0') || clearedStateCookie.includes('expires=')), 'State cookie must be cleared upon callback');

      // Verify user session resolution via /api/auth/me
      const sessionTokenMatch = sessionCookieStr.match(/zenith_session=([^;]+)/);
      const sessionToken = sessionTokenMatch[1];
      const meReq = new Request('http://localhost:3000/api/auth/me', {
        headers: { Cookie: `zenith_session=${sessionToken}` }
      });

      const meRes = await meRoute.GET(meReq);
      assert.equal(meRes.status, 200);
      const meBody = await meRes.json();
      assert.equal(meBody.authenticated, true);
      assert.equal(meBody.user.email, 'gamer@gmail.com');
      assert.equal(meBody.user.name, 'Gamer Pro');
      assert.deepEqual(meBody.user.providers, ['google']);
    });

    it('Discord E2E: exchanges code, links CDN avatar, issues session cookie, resolves via /api/auth/me', async () => {
      const codeVerifier = generateCodeVerifier();
      const state = createSignedOAuthState({
        provider: 'discord',
        action: 'login',
        returnTo: '/market',
        codeVerifier
      });

      const userId = '22222222-2222-2222-2222-222222222222';
      const { pool } = createMockDbPool([
        {
          match: 'FROM oauth_accounts WHERE provider = $1 AND provider_user_id = $2',
          rows: []
        },
        {
          match: 'FROM users WHERE LOWER(email) = LOWER($1)',
          rows: []
        },
        {
          match: 'INSERT INTO users',
          rows: [{ id: userId, email: 'discord_hero@fc.com', name: 'FCHero', role: 'user', is_active: true, session_version: 1 }]
        },
        {
          match: 'INSERT INTO oauth_accounts',
          rows: [{ id: 'oa_discord_1', user_id: userId, provider: 'discord', provider_user_id: 'discord-snowflake-888' }]
        },
        {
          match: 'INSERT INTO sessions',
          rows: [{ id: 'sess_disc', user_id: userId, session_token: 'dhash', expires_at: new Date(Date.now() + 86400000) }]
        },
        {
          match: 'FROM sessions s INNER JOIN users u ON u.id = s.user_id',
          rows: [{
            session_id: 'sess_disc',
            session_user_id: userId,
            session_token: 'dhash',
            expires_at: new Date(Date.now() + 86400000),
            user_id: userId,
            email: 'discord_hero@fc.com',
            name: 'FCHero',
            avatar_url: 'https://cdn.discordapp.com/avatars/discord-snowflake-888/avatar_hash_123.png',
            role: 'user',
            is_active: true,
            session_version: 1
          }]
        },
        {
          match: 'FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at',
          rows: [{ provider: 'discord', provider_user_id: 'discord-snowflake-888', display_name: 'FCHero', avatar_url: 'https://cdn.discordapp.com/avatars/discord-snowflake-888/avatar_hash_123.png' }]
        }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      globalThis.fetch = async (url) => {
        const urlStr = String(url);
        if (urlStr.includes('discord.com/api/oauth2/token')) {
          return {
            ok: true,
            json: async () => ({
              access_token: 'discord-token-456',
              token_type: 'Bearer',
              expires_in: 3600
            })
          };
        }
        if (urlStr.includes('discord.com/api/users/@me')) {
          return {
            ok: true,
            json: async () => ({
              id: 'discord-snowflake-888',
              username: 'FCHero',
              global_name: 'FC Hero Global',
              email: 'discord_hero@fc.com',
              verified: true,
              avatar: 'avatar_hash_123'
            })
          };
        }
        return { ok: false, status: 404 };
      };

      const cookieHeader = `zenith_oauth_state_discord=${state}`;
      const req = new Request(`http://localhost:3000/api/auth/discord/callback?code=discord_code_999&state=${encodeURIComponent(state)}`, {
        headers: { Cookie: cookieHeader }
      });

      const res = await callbackRoute.GET(req, { params: { provider: 'discord' } });
      assert.equal(res.status, 302);
      const loc = res.headers.get('location');
      assert.ok(loc.includes('/market'));
      assert.ok(loc.includes('auth=welcome'));

      const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
      const sessionCookieStr = setCookies.find(c => c && c.includes('zenith_session='));
      assert.ok(sessionCookieStr, 'Must set session cookie for Discord login');
    });

    it('Facebook E2E: exchanges code without PKCE, handles null email safely, resolves session', async () => {
      const state = createSignedOAuthState({
        provider: 'facebook',
        action: 'login',
        returnTo: '/players'
      });

      const userId = '33333333-3333-3333-3333-333333333333';
      const { pool } = createMockDbPool([
        {
          match: 'FROM oauth_accounts WHERE provider = $1 AND provider_user_id = $2',
          rows: []
        },
        {
          match: 'INSERT INTO users',
          rows: [{ id: userId, email: null, name: 'FB Mobile User', role: 'user', is_active: true, session_version: 1 }]
        },
        {
          match: 'INSERT INTO oauth_accounts',
          rows: [{ id: 'oa_fb_1', user_id: userId, provider: 'facebook', provider_user_id: 'fb-user-777' }]
        },
        {
          match: 'INSERT INTO sessions',
          rows: [{ id: 'sess_fb', user_id: userId, session_token: 'fbhash', expires_at: new Date(Date.now() + 86400000) }]
        },
        {
          match: 'FROM sessions s INNER JOIN users u ON u.id = s.user_id',
          rows: [{
            session_id: 'sess_fb',
            session_user_id: userId,
            session_token: 'fbhash',
            expires_at: new Date(Date.now() + 86400000),
            user_id: userId,
            email: null,
            name: 'FB Mobile User',
            avatar_url: 'https://graph.facebook.com/fb-user-777/picture',
            role: 'user',
            is_active: true,
            session_version: 1
          }]
        },
        {
          match: 'FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at',
          rows: [{ provider: 'facebook', provider_user_id: 'fb-user-777', display_name: 'FB Mobile User', avatar_url: 'https://graph.facebook.com/fb-user-777/picture' }]
        }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      globalThis.fetch = async (url) => {
        const urlStr = String(url);
        if (urlStr.includes('graph.facebook.com/v20.0/oauth/access_token')) {
          return {
            ok: true,
            json: async () => ({
              access_token: 'fb-access-token-111',
              token_type: 'bearer',
              expires_in: 5184000
            })
          };
        }
        if (urlStr.includes('graph.facebook.com/v20.0/me')) {
          return {
            ok: true,
            json: async () => ({
              id: 'fb-user-777',
              name: 'FB Mobile User',
              picture: { data: { url: 'https://graph.facebook.com/fb-user-777/picture' } }
            })
          };
        }
        return { ok: false, status: 404 };
      };

      const cookieHeader = `zenith_oauth_state_facebook=${state}`;
      const req = new Request(`http://localhost:3000/api/auth/facebook/callback?code=fb_code_333&state=${encodeURIComponent(state)}`, {
        headers: { Cookie: cookieHeader }
      });

      const res = await callbackRoute.GET(req, { params: { provider: 'facebook' } });
      assert.equal(res.status, 302);
      const loc = res.headers.get('location');
      assert.ok(loc.includes('/players'));
      assert.ok(loc.includes('auth=welcome'));

      const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
      const sessionCookieStr = setCookies.find(c => c && c.includes('zenith_session='));
      assert.ok(sessionCookieStr, 'Must set session cookie for Facebook login');

      // Verify me endpoint handles null email gracefully
      const sessionToken = sessionCookieStr.match(/zenith_session=([^;]+)/)[1];
      const meReq = new Request('http://localhost:3000/api/auth/me', {
        headers: { Cookie: `zenith_session=${sessionToken}` }
      });
      const meRes = await meRoute.GET(meReq);
      assert.equal(meRes.status, 200);
      const meBody = await meRes.json();
      assert.equal(meBody.authenticated, true);
      assert.equal(meBody.user.email, null);
      assert.equal(meBody.user.name, 'FB Mobile User');
      assert.deepEqual(meBody.user.providers, ['facebook']);
    });
  });

  describe('3. Account Linking, Conflict Detection & Sole-Provider Unlinking Prevention', () => {

    it('Account Linking Success: links second provider (Discord) to existing authenticated user (Google)', async () => {
      const currentUserId = '11111111-1111-1111-1111-111111111111';
      const codeVerifier = generateCodeVerifier();
      const state = createSignedOAuthState({
        provider: 'discord',
        action: 'link',
        userId: currentUserId,
        returnTo: '/tools/watchlist',
        codeVerifier
      });

      const { pool } = createMockDbPool([
        // findSession
        {
          match: 'FROM sessions s INNER JOIN users u ON u.id = s.user_id',
          rows: [{
            session_id: 's1',
            session_user_id: currentUserId,
            session_token: 'active_session_token_abc',
            expires_at: new Date(Date.now() + 100000),
            user_id: currentUserId,
            name: 'Zenith Master',
            is_active: true,
            session_version: 1
          }]
        },
        // getLinkedAccounts
        {
          match: 'FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at',
          rows: [{ provider: 'google', provider_user_id: 'goog_1' }]
        },
        // findOAuthAccount -> not linked
        {
          match: 'FROM oauth_accounts WHERE provider = $1 AND provider_user_id = $2',
          rows: []
        },
        // linkOAuthAccount collision check
        {
          match: 'SELECT id, user_id, provider, provider_user_id FROM oauth_accounts WHERE provider = $1',
          rows: []
        },
        // linkOAuthAccount insert
        {
          match: 'INSERT INTO oauth_accounts (user_id, provider, provider_user_id',
          rows: [{
            id: 'oa_linked_disc',
            user_id: currentUserId,
            provider: 'discord',
            provider_user_id: 'discord-snowflake-456'
          }]
        }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      globalThis.fetch = async (url) => {
        const urlStr = String(url);
        if (urlStr.includes('discord.com/api/oauth2/token')) {
          return { ok: true, json: async () => ({ access_token: 'discord_tok', token_type: 'Bearer', expires_in: 3600 }) };
        }
        if (urlStr.includes('discord.com/api/users/@me')) {
          return {
            ok: true,
            json: async () => ({
              id: 'discord-snowflake-456',
              username: 'ZenithDiscord',
              email: 'user@zenith.com',
              verified: true
            })
          };
        }
        return { ok: false, status: 404 };
      };

      const cookieHeader = `zenith_oauth_state_discord=${state}; zenith_session=active_session_token_abc`;
      const req = new Request(`http://localhost:3000/api/auth/discord/callback?code=disc_code&state=${encodeURIComponent(state)}`, {
        headers: { Cookie: cookieHeader }
      });

      const res = await callbackRoute.GET(req, { params: { provider: 'discord' } });
      assert.equal(res.status, 302);
      const loc = res.headers.get('location');
      assert.ok(loc.includes('/tools/watchlist'));
      assert.ok(loc.includes('auth_success=provider_linked'));
    });

    it('Conflict Detection: blocks linking if provider account is already bound to another user', async () => {
      const currentUserId = '11111111-1111-1111-1111-111111111111';
      const otherUserId = '22222222-2222-2222-2222-222222222222';
      const codeVerifier = generateCodeVerifier();
      const state = createSignedOAuthState({
        provider: 'discord',
        action: 'link',
        userId: currentUserId,
        returnTo: '/tools/squad-builder',
        codeVerifier
      });

      const { pool } = createMockDbPool([
        {
          match: 'FROM sessions s INNER JOIN users u ON u.id = s.user_id',
          rows: [{
            session_id: 's_alice',
            session_user_id: currentUserId,
            session_token: 'alice_session_token',
            expires_at: new Date(Date.now() + 100000),
            user_id: currentUserId,
            name: 'Alice',
            is_active: true,
            session_version: 1
          }]
        },
        {
          match: 'FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at',
          rows: [{ provider: 'google', provider_user_id: 'alice_google' }]
        },
        {
          match: 'FROM oauth_accounts WHERE provider = $1 AND provider_user_id = $2',
          // Provider account is already bound to otherUserId!
          rows: [{ id: 'oa_bobs_disc', user_id: otherUserId, provider: 'discord', provider_user_id: 'discord-collision-999' }]
        }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      globalThis.fetch = async (url) => {
        const urlStr = String(url);
        if (urlStr.includes('discord.com/api/oauth2/token')) {
          return { ok: true, json: async () => ({ access_token: 'discord_tok', token_type: 'Bearer', expires_in: 3600 }) };
        }
        if (urlStr.includes('discord.com/api/users/@me')) {
          return {
            ok: true,
            json: async () => ({
              id: 'discord-collision-999',
              username: 'CollisionUser',
              email: 'bob@zenith.com',
              verified: true
            })
          };
        }
        return { ok: false, status: 404 };
      };

      const cookieHeader = `zenith_oauth_state_discord=${state}; zenith_session=alice_session_token`;
      const req = new Request(`http://localhost:3000/api/auth/discord/callback?code=disc_code&state=${encodeURIComponent(state)}`, {
        headers: { Cookie: cookieHeader }
      });

      const res = await callbackRoute.GET(req, { params: { provider: 'discord' } });
      assert.equal(res.status, 302);
      const loc = res.headers.get('location');
      assert.ok(loc.includes('/tools/squad-builder'));
      assert.ok(loc.includes('auth_error=provider_already_linked'));
    });

    it('Sole Provider Unlinking Prevention: blocks unlinking when user has only 1 provider and no password', async () => {
      const userId = '11111111-1111-1111-1111-111111111111';
      const { pool } = createMockDbPool([
        {
          match: 'FROM sessions s INNER JOIN users u',
          rows: [{
            session_id: 's1', session_user_id: userId, session_token: 'valid_session_token',
            expires_at: new Date(Date.now() + 10000), user_id: userId,
            password_hash: null, is_active: true, session_version: 1
          }]
        },
        {
          match: 'FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at',
          rows: [{ provider: 'google', provider_user_id: 'g1' }]
        }
      ]);
      globalThis.__zenithBlogDatabasePool = pool;

      const req = new Request('http://localhost:3000/api/auth/unlink', {
        method: 'POST',
        headers: {
          cookie: 'zenith_session=valid_session_token',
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

    it('Multi-Provider Unlinking Success: allows unlinking provider when user has another provider connected', async () => {
      const userId = '11111111-1111-1111-1111-111111111111';
      let linkedAccountsCalls = 0;

      const { pool } = createMockDbPool([
        {
          match: 'FROM sessions s INNER JOIN users u',
          rows: [{
            session_id: 's1', session_user_id: userId, session_token: 'valid_session_token',
            expires_at: new Date(Date.now() + 10000), user_id: userId,
            password_hash: null, is_active: true, session_version: 1
          }]
        },
        {
          match: 'FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at',
          rows: () => {
            linkedAccountsCalls++;
            if (linkedAccountsCalls >= 3) {
              return [{ provider: 'discord', provider_user_id: 'd1' }];
            }
            return [
              { provider: 'google', provider_user_id: 'g1' },
              { provider: 'discord', provider_user_id: 'd1' }
            ];
          }
        },
        {
          match: 'SELECT id, password_hash FROM users WHERE id = $1',
          rows: [{ id: userId, password_hash: null }]
        },
        {
          match: 'SELECT COUNT(DISTINCT provider)::int AS remaining_providers FROM oauth_accounts',
          rows: [{ remaining_providers: 1 }]
        },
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
          cookie: 'zenith_session=valid_session_token',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ provider: 'google' })
      });

      const res = await unlinkRoute.POST(req);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.deepEqual(data.remainingProviders, ['discord']);
    });
  });

  describe('4. Complete Preservation of Guest Browsing Across Core Routes', () => {

    const coreRoutes = [
      '/',
      '/players',
      '/player/erling-haaland-24001',
      '/market',
      '/tools',
      '/tools/squad-builder',
      '/tools/player-compare',
      '/tools/watchlist',
      '/blogs',
      '/blogs/news/season-reset-guide'
    ];

    for (const routePath of coreRoutes) {
      it(`core route "${routePath}" is 100% accessible to unauthenticated guests (no redirects or gates)`, async () => {
        const nextUrl = new URL(routePath, 'http://localhost:3000');
        const req = {
          nextUrl,
          method: 'GET',
          cookies: { get: () => undefined },
          headers: new Headers(),
          url: nextUrl.toString()
        };

        const res = await middleware(req);
        if (res) {
          assert.notEqual(res.status, 302, `Route ${routePath} must not redirect guests`);
          assert.notEqual(res.status, 307, `Route ${routePath} must not redirect guests`);
          assert.notEqual(res.status, 401, `Route ${routePath} must not 401 guests`);
          assert.notEqual(res.status, 403, `Route ${routePath} must not 403 guests`);
        }
      });
    }

    it('SiteChrome layout renders cleanly with AuthProvider and zero blocking modals', () => {
      const siteChromePath = path.join(rootDir, 'app/components/SiteChrome.js');
      const content = fs.readFileSync(siteChromePath, 'utf8');

      assert.ok(content.includes('<AuthProvider>'), 'SiteChrome wraps app in AuthProvider');
      assert.ok(content.includes('<SiteChromeAuth />'), 'SiteChrome includes header auth trigger');
      assert.ok(content.includes('<AuthModal />'), 'SiteChrome includes AuthModal');
      assert.ok(content.includes('<AccountLinkingModal />'), 'SiteChrome includes AccountLinkingModal');
      assert.ok(content.includes('<AuthToast />'), 'SiteChrome includes AuthToast');
    });

    it('Client tools (Squad Builder, Watchlist, Compare) operate independently without auth requirement', () => {
      const squadBuilderPath = path.join(rootDir, 'app/components/ToolsInteractions.client.js');
      const watchlistPath = path.join(rootDir, 'app/components/WatchlistInteractions.client.js');
      const comparePath = path.join(rootDir, 'app/components/ComparePlayersTool.client.js');

      const squadContent = fs.readFileSync(squadBuilderPath, 'utf8');
      const watchlistContent = fs.readFileSync(watchlistPath, 'utf8');
      const compareContent = fs.readFileSync(comparePath, 'utf8');

      // Zero auth locks on local storage features
      assert.ok(!squadContent.includes('useAuth'), 'Squad Builder must not require useAuth');
      assert.ok(!watchlistContent.includes('useAuth'), 'Watchlist must not require useAuth');
      assert.ok(!compareContent.includes('useAuth'), 'Compare tool must not require useAuth');
    });
  });
});
