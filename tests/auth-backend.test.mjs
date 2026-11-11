import { register } from 'node:module';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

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

// Dynamic imports for route handlers
const loginRoute = await import('../app/api/auth/[provider]/login/route.js');
const callbackRoute = await import('../app/api/auth/[provider]/callback/route.js');
const logoutRoute = await import('../app/api/auth/logout/route.js');
const meRoute = await import('../app/api/auth/me/route.js');
const unlinkRoute = await import('../app/api/auth/unlink/route.js');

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

describe('Milestone 2 OAuth Backend Services & API Routes', () => {

  describe('1. Crypto Helpers & Open-Redirect Protection', () => {
    it('getAuthSecret returns configured secret or fallback in development', () => {
      const customEnv = { AUTH_SECRET: 'super-secret-key-for-test-32-chars' };
      assert.equal(getAuthSecret(customEnv), 'super-secret-key-for-test-32-chars');

      const fallbackSecret = getAuthSecret({ NODE_ENV: 'development' });
      assert.ok(fallbackSecret.length >= 32);

      assert.throws(() => {
        getAuthSecret({ NODE_ENV: 'production' });
      }, /AUTH_SECRET is required in production/);
    });

    it('sanitizeReturnTo permits safe relative paths and rejects open redirect vectors', () => {
      // Safe paths
      assert.equal(sanitizeReturnTo('/tools/watchlist'), '/tools/watchlist');
      assert.equal(sanitizeReturnTo('/players?search=messi'), '/players?search=messi');
      assert.equal(sanitizeReturnTo('/'), '/');

      // Unsafe vectors
      assert.equal(sanitizeReturnTo('https://evil.com'), '/');
      assert.equal(sanitizeReturnTo('http://evil.com'), '/');
      assert.equal(sanitizeReturnTo('//evil.com/phish'), '/');
      assert.equal(sanitizeReturnTo('/\\evil.com'), '/');
      assert.equal(sanitizeReturnTo('javascript:alert(1)'), '/');
      assert.equal(sanitizeReturnTo('data:text/html,evil'), '/');
      assert.equal(sanitizeReturnTo('/tools\r\nSet-Cookie:bad=1'), '/');
      assert.equal(sanitizeReturnTo('   '), '/');
      assert.equal(sanitizeReturnTo(null), '/');
      assert.equal(sanitizeReturnTo(undefined), '/');
      assert.equal(sanitizeReturnTo(123), '/');
    });

    it('generateCodeVerifier produces valid RFC 7636 PKCE code_verifier with high entropy', () => {
      const verifier1 = generateCodeVerifier();
      const verifier2 = generateCodeVerifier();

      assert.ok(verifier1.length >= 43, 'Verifier must be at least 43 characters (RFC 7636)');
      assert.notEqual(verifier1, verifier2, 'Verifiers must be cryptographically random');
      assert.match(verifier1, /^[a-zA-Z0-9_-]+$/, 'Verifier must be URL-safe base64');
    });

    it('generateCodeChallenge produces correct S256 challenge matching SHA-256 base64url', () => {
      const verifier = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
      const expectedChallenge = crypto
        .createHash('sha256')
        .update(verifier)
        .digest('base64url');

      const challenge = generateCodeChallenge(verifier);
      assert.equal(challenge, expectedChallenge);

      assert.throws(() => generateCodeChallenge(''), /PKCE verifier must be a non-empty string/);
    });

    it('createSignedOAuthState & verifySignedOAuthState handles genuine tokens and rejects tampering', () => {
      const state = createSignedOAuthState({
        provider: 'google',
        action: 'login',
        returnTo: '/tools/squad-builder',
        codeVerifier: 'mock-pkce-verifier-123'
      });

      assert.ok(state.includes('.'), 'State must be formatted as payload.signature');

      // Valid verification
      const verified = verifySignedOAuthState(state, { expectedProvider: 'google' });
      assert.ok(verified);
      assert.equal(verified.provider, 'google');
      assert.equal(verified.action, 'login');
      assert.equal(verified.returnTo, '/tools/squad-builder');
      assert.equal(verified.codeVerifier, 'mock-pkce-verifier-123');
      assert.ok(verified.exp > Math.floor(Date.now() / 1000));

      // Provider mismatch
      assert.equal(verifySignedOAuthState(state, { expectedProvider: 'discord' }), null);

      // Action mismatch
      assert.equal(verifySignedOAuthState(state, { expectedAction: 'link' }), null);

      // Tampered payload
      const [payload, sig] = state.split('.');
      const tamperedPayload = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString()), returnTo: '/evil' })).toString('base64url');
      assert.equal(verifySignedOAuthState(`${tamperedPayload}.${sig}`), null);

      // Tampered signature
      assert.equal(verifySignedOAuthState(`${payload}.invalidsig`), null);

      // Expired state
      const futureTime = Math.floor(Date.now() / 1000) + 1200;
      assert.equal(verifySignedOAuthState(state, { currentTime: futureTime }), null);

      // Malformed inputs
      assert.equal(verifySignedOAuthState(''), null);
      assert.equal(verifySignedOAuthState('invalid-dotless-token'), null);
      assert.equal(verifySignedOAuthState(null), null);
    });

    it('generateSessionToken produces 256-bit entropy random token', () => {
      const token1 = generateSessionToken();
      const token2 = generateSessionToken();
      assert.equal(typeof token1, 'string');
      assert.ok(token1.length >= 40);
      assert.notEqual(token1, token2);
    });
  });

  describe('2. OAuth Provider Configuration & Adapters', () => {
    it('isSupportedProvider checks provider support', () => {
      assert.equal(isSupportedProvider('google'), true);
      assert.equal(isSupportedProvider('discord'), true);
      assert.equal(isSupportedProvider('facebook'), true);
      assert.equal(isSupportedProvider('GOOGLE'), true);
      assert.equal(isSupportedProvider('twitter'), false);
      assert.equal(isSupportedProvider(''), false);
      assert.equal(isSupportedProvider(null), false);
    });

    it('getSiteUrl trims trailing slashes', () => {
      assert.equal(getSiteUrl({ NEXT_PUBLIC_SITE_URL: 'https://zenithfcm.com/' }), 'https://zenithfcm.com');
      assert.equal(getSiteUrl({ SITE_URL: 'http://localhost:3000' }), 'http://localhost:3000');
    });

    it('resolveDiscordAvatarUrl resolves custom CDN hash or snowflake fallback', () => {
      // Animated avatar
      assert.equal(
        resolveDiscordAvatarUrl('8035111022', 'a_123456789abcdef'),
        'https://cdn.discordapp.com/avatars/8035111022/a_123456789abcdef.gif'
      );
      // Static avatar
      assert.equal(
        resolveDiscordAvatarUrl('8035111022', '123456789abcdef'),
        'https://cdn.discordapp.com/avatars/8035111022/123456789abcdef.png'
      );
      // No avatar hash -> default snowflake avatar
      const defaultUrl = resolveDiscordAvatarUrl('8035111022', null);
      assert.match(defaultUrl, /^https:\/\/cdn\.discordapp\.com\/embed\/avatars\/[0-5]\.png$/);
    });

    it('getProviderConfig returns correct endpoints for all three providers', () => {
      const google = getProviderConfig('google');
      assert.equal(google.id, 'google');
      assert.ok(google.authEndpoint.includes('accounts.google.com'));
      assert.ok(google.supportsPkce);

      const discord = getProviderConfig('discord');
      assert.equal(discord.id, 'discord');
      assert.ok(discord.authEndpoint.includes('discord.com'));
      assert.ok(discord.supportsPkce);

      const fb = getProviderConfig('facebook');
      assert.equal(fb.id, 'facebook');
      assert.ok(fb.authEndpoint.includes('facebook.com'));
      assert.equal(fb.supportsPkce, false);

      assert.throws(() => getProviderConfig('unsupported'), /Unsupported OAuth provider/);
    });

    it('getAuthorizationUrl builds complete authorization URLs for Google, Discord, and Facebook', () => {
      const mockState = 'mock-signed-state-token';
      const mockChallenge = 'mock-code-challenge';

      const googleUrl = new URL(getAuthorizationUrl('google', { state: mockState, codeChallenge: mockChallenge }));
      assert.equal(googleUrl.origin, 'https://accounts.google.com');
      assert.equal(googleUrl.searchParams.get('state'), mockState);
      assert.equal(googleUrl.searchParams.get('code_challenge'), mockChallenge);
      assert.equal(googleUrl.searchParams.get('code_challenge_method'), 'S256');
      assert.equal(googleUrl.searchParams.get('access_type'), 'online');
      assert.equal(googleUrl.searchParams.get('prompt'), 'select_account');

      const discordUrl = new URL(getAuthorizationUrl('discord', { state: mockState, codeChallenge: mockChallenge }));
      assert.equal(discordUrl.origin, 'https://discord.com');
      assert.equal(discordUrl.searchParams.get('state'), mockState);
      assert.equal(discordUrl.searchParams.get('code_challenge'), mockChallenge);
      assert.equal(discordUrl.searchParams.get('prompt'), 'consent');

      const fbUrl = new URL(getAuthorizationUrl('facebook', { state: mockState }));
      assert.equal(fbUrl.origin, 'https://www.facebook.com');
      assert.equal(fbUrl.searchParams.get('state'), mockState);
      assert.equal(fbUrl.searchParams.get('scope'), 'email,public_profile');

      assert.throws(() => getAuthorizationUrl('google', {}), /OAuth state is required/);
    });

    it('exchangeCodeForTokens exchanges code for access token via simulated fetch', async () => {
      const mockFetch = async (url, options) => {
        assert.equal(options.method, 'POST');
        return {
          ok: true,
          json: async () => ({
            access_token: 'mock-token-xyz',
            token_type: 'Bearer',
            expires_in: 3600
          })
        };
      };

      const result = await exchangeCodeForTokens('google', 'test-code', {
        fetchImpl: mockFetch,
        codeVerifier: 'test-verifier'
      });
      assert.equal(result.accessToken, 'mock-token-xyz');
      assert.equal(result.tokenType, 'Bearer');
    });

    it('fetchUserProfile normalizes user profiles from Google, Discord, and Facebook', async () => {
      // 1. Google
      const mockGoogleFetch = async () => ({
        ok: true,
        json: async () => ({
          sub: 'google-sub-12345',
          email: 'google_user@gmail.com',
          email_verified: true,
          name: 'Google Gamer',
          picture: 'https://lh3.googleusercontent.com/avatar.jpg'
        })
      });
      const googleProfile = await fetchUserProfile('google', 'token', { fetchImpl: mockGoogleFetch });
      assert.equal(googleProfile.provider, 'google');
      assert.equal(googleProfile.providerUserId, 'google-sub-12345');
      assert.equal(googleProfile.email, 'google_user@gmail.com');
      assert.equal(googleProfile.emailVerified, true);
      assert.equal(googleProfile.name, 'Google Gamer');
      assert.equal(googleProfile.avatarUrl, 'https://lh3.googleusercontent.com/avatar.jpg');

      // 2. Discord
      const mockDiscordFetch = async () => ({
        ok: true,
        json: async () => ({
          id: '8035111022',
          email: 'discord_user@zenith.gg',
          verified: true,
          username: 'discorder',
          global_name: 'Zenith Champion',
          avatar: 'a_abcdef12345'
        })
      });
      const discordProfile = await fetchUserProfile('discord', 'token', { fetchImpl: mockDiscordFetch });
      assert.equal(discordProfile.provider, 'discord');
      assert.equal(discordProfile.providerUserId, '8035111022');
      assert.equal(discordProfile.name, 'Zenith Champion');
      assert.ok(discordProfile.avatarUrl.includes('cdn.discordapp.com'));

      // 3. Facebook
      const mockFacebookFetch = async () => ({
        ok: true,
        json: async () => ({
          id: 'fb-user-999',
          email: 'fb_user@facebook.com',
          name: 'Meta Player',
          picture: { data: { url: 'https://platform-lookaside.fbsbx.com/avatar.jpg' } }
        })
      });
      const fbProfile = await fetchUserProfile('facebook', 'token', { fetchImpl: mockFacebookFetch });
      assert.equal(fbProfile.provider, 'facebook');
      assert.equal(fbProfile.providerUserId, 'fb-user-999');
      assert.equal(fbProfile.name, 'Meta Player');
      assert.equal(fbProfile.avatarUrl, 'https://platform-lookaside.fbsbx.com/avatar.jpg');
    });
  });

  describe('3. Session Management & Cookie Helpers', () => {
    it('getSessionCookieOptions and getOAuthStateCookieOptions return expected security flags', () => {
      const devOptions = getSessionCookieOptions({ NODE_ENV: 'development' });
      assert.equal(devOptions.httpOnly, true);
      assert.equal(devOptions.secure, false);
      assert.equal(devOptions.sameSite, 'lax');
      assert.equal(devOptions.path, '/');
      assert.equal(devOptions.maxAge, 30 * 24 * 60 * 60);

      const prodOptions = getSessionCookieOptions({ NODE_ENV: 'production' });
      assert.equal(prodOptions.secure, true);

      const stateOptions = getOAuthStateCookieOptions({ NODE_ENV: 'production' });
      assert.equal(stateOptions.httpOnly, true);
      assert.equal(stateOptions.secure, true);
      assert.equal(stateOptions.sameSite, 'lax');
      assert.equal(stateOptions.maxAge, 600);
    });

    it('parseCookies and serializeCookie serialize and parse cookies accurately', () => {
      const serialized = serializeCookie('test_cookie', 'test_val', {
        maxAge: 3600,
        path: '/',
        sameSite: 'lax',
        httpOnly: true,
        secure: true
      });
      assert.ok(serialized.includes('test_cookie=test_val'));
      assert.ok(serialized.includes('Max-Age=3600'));
      assert.ok(serialized.includes('Path=/'));
      assert.ok(serialized.includes('SameSite=Lax'));
      assert.ok(serialized.includes('HttpOnly'));
      assert.ok(serialized.includes('Secure'));

      const parsed = parseCookies('foo=bar; test_cookie=test_val; baz=qux');
      assert.equal(parsed.foo, 'bar');
      assert.equal(parsed.test_cookie, 'test_val');
      assert.equal(parsed.baz, 'qux');
    });

    it('getCookieFromRequest extracts cookie across different request shapes', () => {
      // 1. NextRequest style
      const mockNextReq = {
        cookies: {
          get: (name) => (name === 'zenith_session' ? { value: 'token-abc' } : null)
        }
      };
      assert.equal(getCookieFromRequest(mockNextReq, 'zenith_session'), 'token-abc');

      // 2. Standard Web Request headers style
      const webReq = new Request('http://localhost:3000', {
        headers: { cookie: 'zenith_session=token-xyz; other=1' }
      });
      assert.equal(getCookieFromRequest(webReq, 'zenith_session'), 'token-xyz');

      // 3. Raw cookie string
      assert.equal(getCookieFromRequest('zenith_session=raw-token', 'zenith_session'), 'raw-token');
      assert.equal(getCookieFromRequest(null, 'zenith_session'), null);
    });

    it('getClientIp resolves IP address from request headers', () => {
      const reqWithForwarded = new Request('http://localhost:3000', {
        headers: { 'x-forwarded-for': '203.0.113.195, 70.41.3.18' }
      });
      assert.equal(getClientIp(reqWithForwarded), '203.0.113.195');

      const reqWithRealIp = new Request('http://localhost:3000', {
        headers: { 'x-real-ip': '198.51.100.1' }
      });
      assert.equal(getClientIp(reqWithRealIp), '198.51.100.1');

      const plainReq = new Request('http://localhost:3000');
      assert.equal(getClientIp(plainReq), null);
    });
  });

  describe('4. API Route Handlers Integration', () => {
    let originalFetch;

    beforeEach(() => {
      originalFetch = globalThis.fetch;
    });

    afterEach(() => {
      globalThis.fetch = originalFetch;
      delete globalThis.__zenithBlogDatabasePool;
    });

    describe('GET /api/auth/[provider]/login', () => {
      it('returns 400 for unsupported provider', async () => {
        const req = new Request('http://localhost:3000/api/auth/tiktok/login');
        const res = await loginRoute.GET(req, { params: { provider: 'tiktok' } });

        assert.equal(res.status, 400);
        const body = await res.json();
        assert.equal(body.success, false);
        assert.match(body.error, /Unsupported provider/);
      });

      it('redirects to Google OAuth authorization URL with signed state cookie and PKCE', async () => {
        const req = new Request('http://localhost:3000/api/auth/google/login?returnTo=/tools/watchlist');
        const res = await loginRoute.GET(req, { params: { provider: 'google' } });

        assert.equal(res.status, 302);
        const location = res.headers.get('location');
        assert.ok(location);
        const redirectUrl = new URL(location);
        assert.equal(redirectUrl.origin, 'https://accounts.google.com');

        const stateParam = redirectUrl.searchParams.get('state');
        assert.ok(stateParam);

        // Verify signed state token contents
        const verifiedState = verifySignedOAuthState(stateParam, { expectedProvider: 'google' });
        assert.ok(verifiedState);
        assert.equal(verifiedState.action, 'login');
        assert.equal(verifiedState.returnTo, '/tools/watchlist');
        assert.ok(verifiedState.codeVerifier);

        // Verify code_challenge is attached
        assert.ok(redirectUrl.searchParams.get('code_challenge'));
        assert.equal(redirectUrl.searchParams.get('code_challenge_method'), 'S256');

        // Verify state cookie is attached
        const cookies = res.cookies?.get ? res.cookies.get('zenith_oauth_state_google') : null;
        assert.ok(cookies || res.headers.get('set-cookie'));
      });

      it('redirects to Discord OAuth authorization URL with signed state cookie', async () => {
        const req = new Request('http://localhost:3000/api/auth/discord/login');
        const res = await loginRoute.GET(req, { params: { provider: 'discord' } });

        assert.equal(res.status, 302);
        const location = res.headers.get('location');
        const redirectUrl = new URL(location);
        assert.equal(redirectUrl.origin, 'https://discord.com');
      });

      it('redirects to Facebook OAuth authorization URL without PKCE', async () => {
        const req = new Request('http://localhost:3000/api/auth/facebook/login');
        const res = await loginRoute.GET(req, { params: { provider: 'facebook' } });

        assert.equal(res.status, 302);
        const location = res.headers.get('location');
        const redirectUrl = new URL(location);
        assert.equal(redirectUrl.origin, 'https://www.facebook.com');
        assert.equal(redirectUrl.searchParams.has('code_challenge'), false);
      });

      it('sanitizes open-redirect attempts in login request', async () => {
        const req = new Request('http://localhost:3000/api/auth/google/login?returnTo=https://evil.com/phish');
        const res = await loginRoute.GET(req, { params: { provider: 'google' } });

        const location = res.headers.get('location');
        const redirectUrl = new URL(location);
        const stateParam = redirectUrl.searchParams.get('state');
        const verifiedState = verifySignedOAuthState(stateParam);
        assert.equal(verifiedState.returnTo, '/');
      });
    });

    describe('GET /api/auth/[provider]/callback', () => {
      it('handles provider error (e.g. ?error=access_denied) and redirects to ?auth_canceled=1', async () => {
        const stateToken = createSignedOAuthState({
          provider: 'google',
          action: 'login',
          returnTo: '/tools/watchlist'
        });

        const req = new Request(`http://localhost:3000/api/auth/google/callback?error=access_denied&state=${encodeURIComponent(stateToken)}`, {
          headers: {
            cookie: `zenith_oauth_state_google=${stateToken}`
          }
        });

        const res = await callbackRoute.GET(req, { params: { provider: 'google' } });
        assert.equal(res.status, 302);

        const location = res.headers.get('location');
        const targetUrl = new URL(location, 'http://localhost:3000');
        assert.equal(targetUrl.pathname, '/tools/watchlist');
        assert.equal(targetUrl.searchParams.get('auth_canceled'), '1');
      });

      it('handles provider rejected error and redirects to ?auth_error=provider_rejected', async () => {
        const stateToken = createSignedOAuthState({
          provider: 'discord',
          action: 'login',
          returnTo: '/players'
        });

        const req = new Request(`http://localhost:3000/api/auth/discord/callback?error=server_error&state=${encodeURIComponent(stateToken)}`, {
          headers: {
            cookie: `zenith_oauth_state_discord=${stateToken}`
          }
        });

        const res = await callbackRoute.GET(req, { params: { provider: 'discord' } });
        assert.equal(res.status, 302);

        const location = res.headers.get('location');
        const targetUrl = new URL(location, 'http://localhost:3000');
        assert.equal(targetUrl.pathname, '/players');
        assert.equal(targetUrl.searchParams.get('auth_error'), 'provider_rejected');
      });

      it('rejects callback with invalid or mismatched state cookie', async () => {
        const validState = createSignedOAuthState({ provider: 'google' });

        // Query state does not match cookie
        const req = new Request(`http://localhost:3000/api/auth/google/callback?code=mock_code&state=${encodeURIComponent(validState)}`, {
          headers: {
            cookie: `zenith_oauth_state_google=different_state`
          }
        });

        const res = await callbackRoute.GET(req, { params: { provider: 'google' } });
        assert.equal(res.status, 302);
        const targetUrl = new URL(res.headers.get('location'), 'http://localhost:3000');
        assert.equal(targetUrl.searchParams.get('auth_error'), 'invalid_state');
      });

      it('rejects callback with missing code parameter', async () => {
        const stateToken = createSignedOAuthState({ provider: 'google', returnTo: '/tools' });

        const req = new Request(`http://localhost:3000/api/auth/google/callback?state=${encodeURIComponent(stateToken)}`, {
          headers: {
            cookie: `zenith_oauth_state_google=${stateToken}`
          }
        });

        const res = await callbackRoute.GET(req, { params: { provider: 'google' } });
        assert.equal(res.status, 302);
        const targetUrl = new URL(res.headers.get('location'), 'http://localhost:3000');
        assert.equal(targetUrl.pathname, '/tools');
        assert.equal(targetUrl.searchParams.get('auth_error'), 'missing_code');
      });

      it('handles token exchange failure gracefully without unhandled 500', async () => {
        const stateToken = createSignedOAuthState({ provider: 'google', returnTo: '/tools' });

        // Mock fetch that fails with 500
        globalThis.fetch = async () => ({
          ok: false,
          status: 500,
          text: async () => 'Internal Google Error'
        });

        const req = new Request(`http://localhost:3000/api/auth/google/callback?code=bad_code&state=${encodeURIComponent(stateToken)}`, {
          headers: {
            cookie: `zenith_oauth_state_google=${stateToken}`
          }
        });

        const res = await callbackRoute.GET(req, { params: { provider: 'google' } });
        assert.equal(res.status, 302);
        const targetUrl = new URL(res.headers.get('location'), 'http://localhost:3000');
        assert.equal(targetUrl.searchParams.get('auth_error'), 'provider_unavailable');
      });

      it('login flow: returning user creates session and redirects to returnTo', async () => {
        const stateToken = createSignedOAuthState({
          provider: 'google',
          action: 'login',
          returnTo: '/tools/watchlist',
          codeVerifier: 'mock-verifier'
        });

        // Mock successful OAuth token and profile fetch
        globalThis.fetch = async (url) => {
          if (String(url).includes('token')) {
            return {
              ok: true,
              json: async () => ({ access_token: 'google_token_123' })
            };
          }
          return {
            ok: true,
            json: async () => ({
              sub: 'google_uid_999',
              email: 'returning@zenith.gg',
              email_verified: true,
              name: 'Returning User'
            })
          };
        };

        const userId = '11111111-1111-1111-1111-111111111111';
        const { pool } = createMockDbPool([
          // 1. findOAuthAccount
          {
            match: 'FROM oauth_accounts WHERE provider = $1 AND provider_user_id = $2',
            rows: [{
              id: 'account-1',
              user_id: userId,
              provider: 'google',
              provider_user_id: 'google_uid_999'
            }]
          },
          // 2. findUserById
          {
            match: 'FROM users WHERE id = $1',
            rows: [{
              id: userId,
              name: 'Returning User',
              email: 'returning@zenith.gg',
              role: 'user',
              is_active: true,
              session_version: 1
            }]
          },
          // 3. createSession
          {
            match: 'INSERT INTO sessions',
            rows: [{
              id: 'sess-1',
              user_id: userId,
              session_token: 'new-token',
              expires_at: new Date(Date.now() + 10000)
            }]
          }
        ]);
        globalThis.__zenithBlogDatabasePool = pool;

        const req = new Request(`http://localhost:3000/api/auth/google/callback?code=good_code&state=${encodeURIComponent(stateToken)}`, {
          headers: {
            cookie: `zenith_oauth_state_google=${stateToken}`
          }
        });

        const res = await callbackRoute.GET(req, { params: { provider: 'google' } });
        assert.equal(res.status, 302);
        const targetUrl = new URL(res.headers.get('location'), 'http://localhost:3000');
        assert.equal(targetUrl.pathname, '/tools/watchlist');

        // Session cookie should be set
        const setCookieHeader = res.headers.get('set-cookie') || '';
        assert.ok(setCookieHeader.includes('zenith_session='));
      });

      it('login flow: auto-links when user exists with matching verified email', async () => {
        const stateToken = createSignedOAuthState({
          provider: 'discord',
          action: 'login',
          returnTo: '/tools',
          codeVerifier: 'mock-verifier'
        });

        globalThis.fetch = async (url) => {
          if (String(url).includes('token')) {
            return {
              ok: true,
              json: async () => ({ access_token: 'discord_token' })
            };
          }
          return {
            ok: true,
            json: async () => ({
              id: 'discord_uid_555',
              email: 'verified_match@zenith.gg',
              verified: true,
              global_name: 'Verified Match'
            })
          };
        };

        const existingUserId = '22222222-2222-2222-2222-222222222222';
        const { pool } = createMockDbPool([
          // findOAuthAccount -> not found
          {
            match: 'FROM oauth_accounts WHERE provider = $1 AND provider_user_id = $2',
            rows: []
          },
          // findUserByEmail -> found!
          {
            match: 'FROM users WHERE LOWER(email) = $1',
            rows: [{
              id: existingUserId,
              name: 'Verified Match',
              email: 'verified_match@zenith.gg',
              role: 'user',
              is_active: true,
              session_version: 1
            }]
          },
          // linkOAuthAccount check
          {
            match: 'SELECT id, user_id, provider, provider_user_id',
            rows: []
          },
          // linkOAuthAccount insert
          {
            match: 'INSERT INTO oauth_accounts',
            rows: [{
              id: 'account-linked',
              user_id: existingUserId,
              provider: 'discord',
              provider_user_id: 'discord_uid_555'
            }]
          },
          // createSession
          {
            match: 'INSERT INTO sessions',
            rows: [{
              id: 'sess-new',
              user_id: existingUserId,
              session_token: 'new-token'
            }]
          }
        ]);
        globalThis.__zenithBlogDatabasePool = pool;

        const req = new Request(`http://localhost:3000/api/auth/discord/callback?code=good_code&state=${encodeURIComponent(stateToken)}`, {
          headers: {
            cookie: `zenith_oauth_state_discord=${stateToken}`
          }
        });

        const res = await callbackRoute.GET(req, { params: { provider: 'discord' } });
        assert.equal(res.status, 302);
        const targetUrl = new URL(res.headers.get('location'), 'http://localhost:3000');
        assert.equal(targetUrl.pathname, '/tools');
        assert.equal(targetUrl.searchParams.get('auth'), 'linked');
      });

      it('login flow: creates new user with role user when neither account nor email exists', async () => {
        const stateToken = createSignedOAuthState({
          provider: 'facebook',
          action: 'login',
          returnTo: '/tools/squad-builder'
        });

        globalThis.fetch = async (url) => {
          if (String(url).includes('oauth/access_token')) {
            return {
              ok: true,
              json: async () => ({ access_token: 'fb_token' })
            };
          }
          return {
            ok: true,
            json: async () => ({
              id: 'fb_uid_777',
              email: 'newbie@zenith.gg',
              name: 'New Player'
            })
          };
        };

        const newUserId = '33333333-3333-3333-3333-333333333333';
        const { pool } = createMockDbPool([
          // findOAuthAccount -> not found
          { match: 'FROM oauth_accounts WHERE provider = $1', rows: [] },
          // findUserByEmail -> not found
          { match: 'FROM users WHERE LOWER(email) = $1', rows: [] },
          // createOAuthUserWithAccount user insert
          {
            match: 'INSERT INTO users (name, display_name, email, role, avatar_url, is_active)',
            rows: [{
              id: newUserId,
              name: 'New Player',
              display_name: 'New Player',
              email: 'newbie@zenith.gg',
              role: 'user',
              is_active: true,
              session_version: 1
            }]
          },
          // createOAuthUserWithAccount account insert
          {
            match: 'INSERT INTO oauth_accounts (user_id, provider, provider_user_id',
            rows: [{
              id: 'new-account-id',
              user_id: newUserId,
              provider: 'facebook',
              provider_user_id: 'fb_uid_777'
            }]
          },
          // createSession
          {
            match: 'INSERT INTO sessions',
            rows: [{
              id: 'sess-newbie',
              user_id: newUserId,
              session_token: 'new-token'
            }]
          }
        ]);
        globalThis.__zenithBlogDatabasePool = pool;

        const req = new Request(`http://localhost:3000/api/auth/facebook/callback?code=good_code&state=${encodeURIComponent(stateToken)}`, {
          headers: {
            cookie: `zenith_oauth_state_facebook=${stateToken}`
          }
        });

        const res = await callbackRoute.GET(req, { params: { provider: 'facebook' } });
        assert.equal(res.status, 302);
        const targetUrl = new URL(res.headers.get('location'), 'http://localhost:3000');
        assert.equal(targetUrl.pathname, '/tools/squad-builder');
        assert.equal(targetUrl.searchParams.get('auth'), 'welcome');
      });

      it('link flow: rejects unauthenticated user trying to link', async () => {
        const stateToken = createSignedOAuthState({
          provider: 'discord',
          action: 'link',
          returnTo: '/tools'
        });

        const { pool } = createMockDbPool([]);
        globalThis.__zenithBlogDatabasePool = pool;

        // No session cookie provided
        const req = new Request(`http://localhost:3000/api/auth/discord/callback?code=good_code&state=${encodeURIComponent(stateToken)}`, {
          headers: {
            cookie: `zenith_oauth_state_discord=${stateToken}`
          }
        });

        globalThis.fetch = async () => ({
          ok: true,
          json: async () => ({ access_token: 'tok', id: '123' })
        });

        const res = await callbackRoute.GET(req, { params: { provider: 'discord' } });
        assert.equal(res.status, 302);
        const targetUrl = new URL(res.headers.get('location'), 'http://localhost:3000');
        assert.equal(targetUrl.searchParams.get('auth_error'), 'unauthenticated');
      });

      it('link flow: detects account collision if provider identity is already linked to another user', async () => {
        const currentUserId = '11111111-1111-1111-1111-111111111111';
        const otherUserId = '99999999-9999-9999-9999-999999999999';

        const stateToken = createSignedOAuthState({
          provider: 'google',
          action: 'link',
          userId: currentUserId,
          returnTo: '/tools'
        });

        globalThis.fetch = async (url) => {
          if (String(url).includes('token')) {
            return { ok: true, json: async () => ({ access_token: 'google_token' }) };
          }
          return {
            ok: true,
            json: async () => ({ sub: 'already_linked_uid', name: 'Other Guy' })
          };
        };

        const { pool } = createMockDbPool([
          // findSession for current session cookie
          {
            match: 'FROM sessions s INNER JOIN users u ON u.id = s.user_id',
            rows: [{
              session_id: 's1',
              session_user_id: currentUserId,
              session_token: 'active_session_token',
              expires_at: new Date(Date.now() + 100000),
              user_id: currentUserId,
              name: 'Current User',
              is_active: true,
              session_version: 1
            }]
          },
          // getLinkedAccounts for current session
          {
            match: 'FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at',
            rows: [{ provider: 'discord', provider_user_id: 'disc_1' }]
          },
          // findOAuthAccount for the provider account being linked -> belongs to otherUserId!
          {
            match: 'FROM oauth_accounts WHERE provider = $1 AND provider_user_id = $2',
            rows: [{
              id: 'other-acc',
              user_id: otherUserId,
              provider: 'google',
              provider_user_id: 'already_linked_uid'
            }]
          }
        ]);
        globalThis.__zenithBlogDatabasePool = pool;

        const req = new Request(`http://localhost:3000/api/auth/google/callback?code=good_code&state=${encodeURIComponent(stateToken)}`, {
          headers: {
            cookie: `zenith_oauth_state_google=${stateToken}; zenith_session=active_session_token`
          }
        });

        const res = await callbackRoute.GET(req, { params: { provider: 'google' } });
        assert.equal(res.status, 302);
        const targetUrl = new URL(res.headers.get('location'), 'http://localhost:3000');
        assert.equal(targetUrl.searchParams.get('auth_error'), 'provider_already_linked');
      });

      it('link flow: links new provider to current user when no collision exists', async () => {
        const currentUserId = '11111111-1111-1111-1111-111111111111';

        const stateToken = createSignedOAuthState({
          provider: 'discord',
          action: 'link',
          userId: currentUserId,
          returnTo: '/tools/watchlist'
        });

        globalThis.fetch = async (url) => {
          if (String(url).includes('token')) {
            return { ok: true, json: async () => ({ access_token: 'discord_token' }) };
          }
          return {
            ok: true,
            json: async () => ({ id: 'new_discord_uid', global_name: 'Discord Gamer' })
          };
        };

        const { pool } = createMockDbPool([
          // findSession
          {
            match: 'FROM sessions s INNER JOIN users u ON u.id = s.user_id',
            rows: [{
              session_id: 's1',
              session_user_id: currentUserId,
              session_token: 'active_session_token',
              expires_at: new Date(Date.now() + 100000),
              user_id: currentUserId,
              name: 'Current User',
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
          // linkOAuthAccount check
          {
            match: 'SELECT id, user_id, provider, provider_user_id FROM oauth_accounts WHERE provider = $1',
            rows: []
          },
          // linkOAuthAccount insert
          {
            match: 'INSERT INTO oauth_accounts (user_id, provider, provider_user_id',
            rows: [{
              id: 'new-acc',
              user_id: currentUserId,
              provider: 'discord',
              provider_user_id: 'new_discord_uid'
            }]
          }
        ]);
        globalThis.__zenithBlogDatabasePool = pool;

        const req = new Request(`http://localhost:3000/api/auth/discord/callback?code=good_code&state=${encodeURIComponent(stateToken)}`, {
          headers: {
            cookie: `zenith_oauth_state_discord=${stateToken}; zenith_session=active_session_token`
          }
        });

        const res = await callbackRoute.GET(req, { params: { provider: 'discord' } });
        assert.equal(res.status, 302);
        const targetUrl = new URL(res.headers.get('location'), 'http://localhost:3000');
        assert.equal(targetUrl.pathname, '/tools/watchlist');
        assert.equal(targetUrl.searchParams.get('auth_success'), 'provider_linked');
      });
    });

    describe('GET /api/auth/me', () => {
      it('returns authenticated: false when unauthenticated', async () => {
        const { pool } = createMockDbPool([]);
        globalThis.__zenithBlogDatabasePool = pool;

        const req = new Request('http://localhost:3000/api/auth/me');
        const res = await meRoute.GET(req);

        assert.equal(res.status, 200);
        const body = await res.json();
        assert.deepEqual(body, {
          authenticated: false,
          user: null
        });
      });

      it('returns authenticated: true and sanitized user with providers when valid session exists', async () => {
        const userId = '11111111-1111-1111-1111-111111111111';
        const { pool } = createMockDbPool([
          // findSession
          {
            match: 'FROM sessions s INNER JOIN users u ON u.id = s.user_id',
            rows: [{
              session_id: 's1',
              session_user_id: userId,
              session_token: 'valid_tok',
              expires_at: new Date(Date.now() + 100000),
              user_id: userId,
              name: 'Alex Player',
              display_name: 'Alex',
              email: 'alex@zenith.gg',
              password_hash: 'secret_hash_must_not_leak',
              role: 'user',
              is_active: true,
              session_version: 1,
              avatar_url: 'https://cdn.example.com/avatar.png'
            }]
          },
          // getLinkedAccounts
          {
            match: 'FROM oauth_accounts WHERE user_id = $1',
            rows: [
              { provider: 'google', provider_user_id: 'g1', display_name: 'Alex Google', avatar_url: null, created_at: new Date() },
              { provider: 'discord', provider_user_id: 'd1', display_name: 'Alex#1234', avatar_url: null, created_at: new Date() }
            ]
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
        const body = await res.json();

        assert.equal(body.authenticated, true);
        assert.ok(body.user);
        assert.equal(body.user.id, userId);
        assert.equal(body.user.name, 'Alex Player');
        assert.equal(body.user.email, 'alex@zenith.gg');
        assert.deepEqual(body.user.providers, ['google', 'discord']);
        assert.equal(body.user.password_hash, undefined, 'Must not leak password_hash');
        assert.equal(body.user.passwordHash, undefined, 'Must not leak passwordHash');
      });
    });

    describe('POST /api/auth/logout', () => {
      it('clears session cookie and deletes session from DB', async () => {
        let deletedToken = null;
        const { pool } = createMockDbPool([
          {
            match: 'DELETE FROM sessions WHERE session_token = $1',
            rows: [],
            rowCount: 1
          }
        ]);
        globalThis.__zenithBlogDatabasePool = pool;

        const req = new Request('http://localhost:3000/api/auth/logout', {
          method: 'POST',
          headers: {
            cookie: 'zenith_session=session_to_delete'
          }
        });

        const res = await logoutRoute.POST(req);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.success, true);

        // Verify Set-Cookie clears zenith_session
        const setCookieHeader = res.headers.get('set-cookie') || '';
        assert.ok(setCookieHeader.includes('zenith_session='));
        assert.ok(setCookieHeader.includes('Max-Age=0') || setCookieHeader.includes('Expires=Thu, 01 Jan 1970'));
      });

      it('GET /api/auth/logout redirects to sanitized returnTo', async () => {
        const { pool } = createMockDbPool([
          { match: 'DELETE FROM sessions', rows: [] }
        ]);
        globalThis.__zenithBlogDatabasePool = pool;

        const req = new Request('http://localhost:3000/api/auth/logout?returnTo=/players', {
          method: 'GET',
          headers: {
            cookie: 'zenith_session=token'
          }
        });

        const res = await logoutRoute.GET(req);
        assert.equal(res.status, 302);
        const location = res.headers.get('location');
        assert.equal(new URL(location, 'http://localhost:3000').pathname, '/players');
      });
    });

    describe('POST /api/auth/unlink', () => {
      it('returns 401 when unauthenticated', async () => {
        const { pool } = createMockDbPool([]);
        globalThis.__zenithBlogDatabasePool = pool;

        const req = new Request('http://localhost:3000/api/auth/unlink', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: 'google' })
        });

        const res = await unlinkRoute.POST(req);
        assert.equal(res.status, 401);
        const body = await res.json();
        assert.equal(body.success, false);
      });

      it('returns 400 for invalid provider', async () => {
        const userId = '11111111-1111-1111-1111-111111111111';
        const { pool } = createMockDbPool([
          {
            match: 'FROM sessions s INNER JOIN users u',
            rows: [{
              session_id: 's1', session_user_id: userId, session_token: 'tok',
              expires_at: new Date(Date.now() + 10000), user_id: userId, is_active: true, session_version: 1
            }]
          },
          { match: 'FROM oauth_accounts WHERE user_id = $1', rows: [] }
        ]);
        globalThis.__zenithBlogDatabasePool = pool;

        const req = new Request('http://localhost:3000/api/auth/unlink', {
          method: 'POST',
          headers: {
            cookie: 'zenith_session=tok',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ provider: 'invalid_provider' })
        });

        const res = await unlinkRoute.POST(req);
        assert.equal(res.status, 400);
      });

      it('prevents sole-provider unlink: returns 400 when user has only 1 provider and no password', async () => {
        const userId = '11111111-1111-1111-1111-111111111111';
        const { pool } = createMockDbPool([
          // findSession
          {
            match: 'FROM sessions s INNER JOIN users u',
            rows: [{
              session_id: 's1', session_user_id: userId, session_token: 'tok',
              expires_at: new Date(Date.now() + 10000), user_id: userId,
              password_hash: null, is_active: true, session_version: 1
            }]
          },
          // getLinkedAccounts -> only google
          {
            match: 'FROM oauth_accounts WHERE user_id = $1 ORDER BY created_at',
            rows: [{ provider: 'google', provider_user_id: 'g1' }]
          }
        ]);
        globalThis.__zenithBlogDatabasePool = pool;

        const req = new Request('http://localhost:3000/api/auth/unlink', {
          method: 'POST',
          headers: {
            cookie: 'zenith_session=tok',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ provider: 'google' })
        });

        const res = await unlinkRoute.POST(req);
        assert.equal(res.status, 400);
        const body = await res.json();
        assert.equal(body.success, false);
        assert.equal(body.error, 'Cannot unlink sole provider');
      });

      it('allows unlinking when user has multiple distinct providers remaining', async () => {
        const userId = '11111111-1111-1111-1111-111111111111';
        let linkedAccountsCalls = 0;

        const { pool } = createMockDbPool([
          // findSession
          {
            match: 'FROM sessions s INNER JOIN users u',
            rows: [{
              session_id: 's1', session_user_id: userId, session_token: 'tok',
              expires_at: new Date(Date.now() + 10000), user_id: userId,
              password_hash: null, is_active: true, session_version: 1
            }]
          },
          // getLinkedAccounts before and after unlink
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
          // unlink check password
          {
            match: 'SELECT id, password_hash FROM users WHERE id = $1',
            rows: [{ id: userId, password_hash: null }]
          },
          // unlink count remaining
          {
            match: 'SELECT COUNT(DISTINCT provider)::int AS remaining_providers FROM oauth_accounts',
            rows: [{ remaining_providers: 1 }]
          },
          // unlink delete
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
            cookie: 'zenith_session=tok',
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ provider: 'google' })
        });

        const res = await unlinkRoute.POST(req);
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.equal(body.success, true);
        assert.deepEqual(body.remainingProviders, ['discord']);
      });
    });
  });
});
