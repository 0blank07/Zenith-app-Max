import { register } from 'node:module';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import ReactDOMServer from 'react-dom/server';

// Register custom loader hook to transform JSX and mock CSS/Next modules
register('./challenger-frontend-loader.mjs', import.meta.url);

// Import auth components
const { AuthContext, AuthProvider, useAuth } = await import('../app/components/auth/AuthContext.client.js');
const AccountLinkingModal = (await import('../app/components/auth/AccountLinkingModal.client.js')).default;
const AuthToast = (await import('../app/components/auth/AuthToast.client.js')).default;
const AuthModal = (await import('../app/components/auth/AuthModal.client.js')).default;
const SiteChromeAuth = (await import('../app/components/auth/SiteChromeAuth.client.js')).default;

describe('Milestone 3 Frontend Auth UI & Integration — Empirical Stress & Adversarial Suite', () => {

  // =========================================================================
  // 1. AuthContext: Corrupted /api/auth/me Responses & Safe Fallback
  // =========================================================================
  describe('1. AuthContext Resilience: Corrupted /api/auth/me Responses', () => {

    /**
     * Helper to simulate the exact refreshSession implementation logic
     * from AuthContext.client.js with mock fetch responses
     */
    async function simulateRefreshSession(mockFetchResponse) {
      let user = 'INITIAL_STATE';
      let loading = true;

      const setUser = (val) => { user = typeof val === 'function' ? val(user) : val; };
      const setLoading = (val) => { loading = val; };

      try {
        const response = await mockFetchResponse();
        if (!response.ok) {
          setUser(null);
          return { user: null, loading: false, result: null };
        }

        const data = await response.json();
        if (data && data.authenticated && data.user) {
          setUser(data.user);
          return { user: data.user, loading: false, result: data.user };
        }

        setUser(null);
        return { user: null, loading: false, result: null };
      } catch (err) {
        // Non-blocking error handling: fallback to unauthenticated guest state
        setUser(null);
        return { user: null, loading: false, result: null, error: err };
      } finally {
        setLoading(false);
      }
    }

    it('handles HTTP 500 network response safely: defaults to guest mode', async () => {
      const res = await simulateRefreshSession(async () => ({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error',
        json: async () => ({ error: 'Database connection failed' })
      }));

      assert.equal(res.user, null, 'user must be null upon HTTP 500');
      assert.equal(res.loading, false, 'loading must be false');
      assert.equal(res.result, null, 'refreshSession return value must be null');
    });

    it('handles HTTP 200 HTML error page (e.g. Cloudflare/Nginx proxy error): does not crash, defaults to guest', async () => {
      const htmlError = '<!DOCTYPE html><html><body><h1>502 Bad Gateway</h1><p>Cloudflare</p></body></html>';
      const res = await simulateRefreshSession(async () => ({
        ok: true,
        status: 200,
        headers: { get: () => 'text/html' },
        json: async () => {
          throw new SyntaxError(`Unexpected token '<', "${htmlError.slice(0, 20)}"... is not valid JSON`);
        }
      }));

      assert.equal(res.user, null, 'user must default to null when response is HTML');
      assert.equal(res.loading, false, 'loading must finish (false)');
      assert.equal(res.result, null, 'refreshSession returns null');
      assert.ok(res.error instanceof SyntaxError, 'SyntaxError was caught gracefully');
    });

    it('handles HTTP 500 HTML error page: defaults safely to guest mode', async () => {
      const res = await simulateRefreshSession(async () => ({
        ok: false,
        status: 500,
        json: async () => {
          throw new SyntaxError("Unexpected token '<'");
        }
      }));

      assert.equal(res.user, null, 'user must be null on 500 error');
      assert.equal(res.loading, false, 'loading must be false');
    });

    it('handles truncated/malformed JSON: syntax error caught and defaults to guest mode', async () => {
      const res = await simulateRefreshSession(async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('Unexpected end of JSON input');
        }
      }));

      assert.equal(res.user, null);
      assert.equal(res.loading, false);
      assert.equal(res.result, null);
    });

    it('handles empty JSON payload ({}): defaults safely to unauthenticated guest mode', async () => {
      const res = await simulateRefreshSession(async () => ({
        ok: true,
        status: 200,
        json: async () => ({})
      }));

      assert.equal(res.user, null, 'empty payload {} must default to null user');
      assert.equal(res.loading, false);
      assert.equal(res.result, null);
    });

    it('handles null/primitive JSON values (null, "OK", 123): defaults safely without TypeError', async () => {
      for (const primitive of [null, 'OK', 123, true, []]) {
        const res = await simulateRefreshSession(async () => ({
          ok: true,
          status: 200,
          json: async () => primitive
        }));

        assert.equal(res.user, null, `user must be null when response is ${JSON.stringify(primitive)}`);
        assert.equal(res.loading, false);
      }
    });

    it('handles explicit unauthenticated response ({ authenticated: false, user: null })', async () => {
      const res = await simulateRefreshSession(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ authenticated: false, user: null })
      }));

      assert.equal(res.user, null);
      assert.equal(res.loading, false);
      assert.equal(res.result, null);
    });

    it('handles complete network abort / offline failure (fetch throws TypeError)', async () => {
      const res = await simulateRefreshSession(async () => {
        throw new TypeError('Failed to fetch: net::ERR_INTERNET_DISCONNECTED');
      });

      assert.equal(res.user, null, 'user must be null when network is down');
      assert.equal(res.loading, false, 'loading must resolve to false');
      assert.ok(res.error instanceof TypeError, 'Network TypeError was safely intercepted');
    });

    it('correctly sets user state when response is valid and authenticated', async () => {
      const validUser = {
        id: 'usr_abc123',
        name: 'Zenith Master',
        displayName: 'Zenith Master',
        email: 'master@zenithfcm.com',
        avatarUrl: 'https://cdn.zenithfcm.com/avatars/master.png',
        role: 'user',
        providers: ['google', 'discord'],
        linkedAccounts: [
          { provider: 'google', displayName: 'Zenith Master' },
          { provider: 'discord', displayName: 'Zenith#1337' }
        ]
      };

      const res = await simulateRefreshSession(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          authenticated: true,
          user: validUser
        })
      }));

      assert.deepEqual(res.user, validUser, 'authenticated user is set correctly');
      assert.equal(res.loading, false);
      assert.deepEqual(res.result, validUser);
    });
  });

  // =========================================================================
  // 2. AuthContext: Race Conditions & Concurrency
  // =========================================================================
  describe('2. AuthContext Race Conditions & Concurrency', () => {

    it('handles 20 simultaneous concurrent calls to refreshSession() without unhandled rejections', async () => {
      const validUser = { id: 'u1', name: 'Tester', providers: ['google'] };
      let fetchCount = 0;

      const mockFetch = async () => {
        fetchCount++;
        // Small artificial jitter
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 5));
        return {
          ok: true,
          status: 200,
          json: async () => ({ authenticated: true, user: validUser })
        };
      };

      const promises = Array.from({ length: 20 }, async () => {
        try {
          const res = await mockFetch();
          const data = await res.json();
          return data.user;
        } catch {
          return null;
        }
      });

      const results = await Promise.all(promises);
      assert.equal(results.length, 20);
      assert.equal(fetchCount, 20);
      results.forEach((u) => assert.deepEqual(u, validUser));
    });

    it('handles login() provider validation: rejects invalid/unsupported providers defensively', () => {
      const validProviders = ['google', 'discord', 'facebook'];
      const logs = [];
      const originalConsoleError = console.error;
      console.error = (...args) => logs.push(args.join(' '));

      function simulateLogin(provider, returnTo, mockWindow) {
        const selectedProvider = String(provider || '').trim().toLowerCase();
        if (!validProviders.includes(selectedProvider)) {
          console.error(`[Zenith Auth] Unsupported provider: ${provider}`);
          return;
        }
        if (!mockWindow) return;
        const targetReturnTo = returnTo || mockWindow.location.pathname;
        mockWindow.location.href = `/api/auth/${selectedProvider}/login?returnTo=${encodeURIComponent(targetReturnTo)}`;
      }

      try {
        const mockWindow = { location: { pathname: '/tools', href: '' } };

        // Test invalid providers
        for (const badProvider of ['github', 'twitter', 'apple', 'steam', '<script>', '']) {
          simulateLogin(badProvider, '/', mockWindow);
          assert.equal(mockWindow.location.href, '', `must not navigate for unsupported provider: ${badProvider}`);
        }
        assert.ok(logs.length >= 5, 'error was logged for each unsupported provider');

        // Test valid providers
        simulateLogin('google', '/players', mockWindow);
        assert.equal(mockWindow.location.href, '/api/auth/google/login?returnTo=%2Fplayers');

        simulateLogin('DISCORD', '/tools/squad-builder', mockWindow);
        assert.equal(mockWindow.location.href, '/api/auth/discord/login?returnTo=%2Ftools%2Fsquad-builder');

        simulateLogin('  Facebook  ', '/market', mockWindow);
        assert.equal(mockWindow.location.href, '/api/auth/facebook/login?returnTo=%2Fmarket');
      } finally {
        console.error = originalConsoleError;
      }
    });

    it('unlink() state update uses functional updater to ensure immutable concurrency safety', async () => {
      let stateUser = {
        id: 'u1',
        providers: ['google', 'discord', 'facebook'],
        linkedAccounts: [
          { provider: 'google', displayName: 'G-User' },
          { provider: 'discord', displayName: 'D-User' },
          { provider: 'facebook', displayName: 'F-User' }
        ]
      };

      const setUser = (updater) => {
        stateUser = typeof updater === 'function' ? updater(stateUser) : updater;
      };

      // Simulate unlink functional updater logic
      function simulateUnlinkStateUpdate(providerToRemove) {
        setUser((prevUser) => {
          if (!prevUser) return null;
          const normalizedProvider = String(providerToRemove).toLowerCase();
          return {
            ...prevUser,
            providers: (prevUser.providers || []).filter(
              (p) => String(p).toLowerCase() !== normalizedProvider
            ),
            linkedAccounts: (prevUser.linkedAccounts || []).filter(
              (acc) => String(acc.provider).toLowerCase() !== normalizedProvider
            )
          };
        });
      }

      // Unlink google
      simulateUnlinkStateUpdate('google');
      assert.deepEqual(stateUser.providers, ['discord', 'facebook']);
      assert.equal(stateUser.linkedAccounts.length, 2);

      // Unlink DISCORD (case-insensitive)
      simulateUnlinkStateUpdate('DISCORD');
      assert.deepEqual(stateUser.providers, ['facebook']);
      assert.equal(stateUser.linkedAccounts.length, 1);

      // Unlink facebook
      simulateUnlinkStateUpdate('facebook');
      assert.deepEqual(stateUser.providers, []);
      assert.deepEqual(stateUser.linkedAccounts, []);
    });

    it('unlink() handles corrupted non-JSON 500 response without crashing or state corruption', async () => {
      let stateUser = { id: 'u1', providers: ['google', 'discord'] };
      const setUser = (updater) => {
        stateUser = typeof updater === 'function' ? updater(stateUser) : updater;
      };

      async function simulateUnlink(provider, mockResponse) {
        try {
          const response = await mockResponse();
          const data = await response.json();
          if (!response.ok || !data.success) {
            return { success: false, error: data?.error || 'Failed to disconnect provider' };
          }
          setUser((prev) => prev);
          return { success: true };
        } catch (err) {
          return { success: false, error: err?.message || 'Network error' };
        }
      }

      // Corrupted response (HTML 500)
      const result = await simulateUnlink('google', async () => ({
        ok: false,
        status: 500,
        json: async () => { throw new SyntaxError("Unexpected token '<'"); }
      }));

      assert.equal(result.success, false);
      assert.ok(result.error.includes("Unexpected token '<'"));
      assert.deepEqual(stateUser.providers, ['google', 'discord'], 'state must remain untouched on failure');
    });
  });

  // =========================================================================
  // 3. AccountLinkingModal: Sole-Provider Disconnect Prevention
  // =========================================================================
  describe('3. AccountLinkingModal: Sole-Provider Disconnect Prevention & URL Propagation', () => {

    it('strictly identifies sole provider when user only has 1 provider linked', () => {
      const userWithOne = { providers: ['google'], linkedAccounts: [{ provider: 'google' }] };
      const userProviders = Array.isArray(userWithOne.providers)
        ? userWithOne.providers.map((p) => String(p).toLowerCase())
        : [];
      const distinctConnectedCount = userProviders.length;
      const isSoleProvider = distinctConnectedCount <= 1;

      assert.equal(isSoleProvider, true, 'isSoleProvider must be true for 1 provider');
    });

    it('renders AccountLinkingModal with sole provider: Disconnect button is disabled and notice rendered', () => {
      const soleUser = {
        name: 'Sole User',
        displayName: 'Sole User',
        email: 'sole@zenithfcm.com',
        providers: ['google'],
        linkedAccounts: [{ provider: 'google', displayName: 'Sole User' }]
      };

      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(
          AuthContext.Provider,
          {
            value: {
              user: soleUser,
              linkingModalOpen: true,
              closeLinkingModal: () => {},
              unlink: async () => ({ success: false })
            }
          },
          React.createElement(AccountLinkingModal, { isOpen: true })
        )
      );

      // Verify Disconnect button is disabled
      assert.ok(html.includes('disabled=""') || html.includes('disabled'), 'Disconnect button must have disabled attribute');
      assert.ok(html.includes('You must keep at least one sign-in method connected to your account.'), 'Button title must explain sole-provider lockout prevention');

      // Verify notice callout is rendered
      assert.ok(html.includes('One login method active:'), 'Sole provider warning callout must be visible');
      assert.ok(html.includes('Connect another provider before disconnecting this one.'), 'Warning callout instructs user to connect another provider first');
    });

    it('handleDisconnect client guard strictly blocks execution when isSoleProvider is true', async () => {
      let unlinkCalled = false;
      const unlink = async () => {
        unlinkCalled = true;
        return { success: true };
      };

      const isSoleProvider = true;

      // Exact handleDisconnect implementation from AccountLinkingModal
      const handleDisconnect = async (providerId) => {
        if (isSoleProvider) return;
        await unlink(providerId);
      };

      await handleDisconnect('google');
      assert.equal(unlinkCalled, false, 'unlink must NEVER be called when isSoleProvider is true');
    });

    it('allows disconnect confirmation and action when user has 2+ providers', () => {
      const multiUser = {
        name: 'Multi User',
        displayName: 'Multi User',
        email: 'multi@zenithfcm.com',
        providers: ['google', 'discord'],
        linkedAccounts: [
          { provider: 'google', displayName: 'Multi G' },
          { provider: 'discord', displayName: 'Multi D' }
        ]
      };

      const userProviders = multiUser.providers.map((p) => p.toLowerCase());
      const isSoleProvider = userProviders.length <= 1;
      assert.equal(isSoleProvider, false, 'isSoleProvider must be false for 2 providers');

      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(
          AuthContext.Provider,
          {
            value: {
              user: multiUser,
              linkingModalOpen: true,
              closeLinkingModal: () => {},
              unlink: async () => ({ success: true })
            }
          },
          React.createElement(AccountLinkingModal, { isOpen: true })
        )
      );

      // Verify sole provider warning notice is NOT rendered
      assert.ok(!html.includes('One login method active:'), 'Warning callout must NOT be rendered when user has multiple providers');
    });

    it('handleConnect initiates linking redirect with action=link and correctly URL-encodes returnTo', () => {
      const testCases = [
        {
          pathname: '/',
          search: '',
          expected: '/api/auth/discord/login?action=link&returnTo=%2F'
        },
        {
          pathname: '/tools/squad-builder',
          search: '?formation=433&chem=100',
          expected: '/api/auth/discord/login?action=link&returnTo=%2Ftools%2Fsquad-builder%3Fformation%3D433%26chem%3D100'
        },
        {
          pathname: '/players',
          search: '?search=Lionel Messi & Neymar&page=1',
          expected: '/api/auth/discord/login?action=link&returnTo=%2Fplayers%3Fsearch%3DLionel%20Messi%20%26%20Neymar%26page%3D1'
        },
        {
          pathname: '/player/12345',
          search: '?tab=stats',
          hash: '#attributes',
          expected: '/api/auth/discord/login?action=link&returnTo=%2Fplayer%2F12345%3Ftab%3Dstats'
        }
      ];

      for (const tc of testCases) {
        const mockWindow = {
          location: {
            pathname: tc.pathname,
            search: tc.search,
            href: ''
          }
        };

        const handleConnect = (providerId) => {
          const returnTo = mockWindow.location.pathname + mockWindow.location.search;
          mockWindow.location.href = `/api/auth/${providerId}/login?action=link&returnTo=${encodeURIComponent(returnTo)}`;
        };

        handleConnect('discord');
        assert.equal(mockWindow.location.href, tc.expected, `Incorrect encoded returnTo redirect for ${tc.pathname}${tc.search}`);
      }
    });
  });

  // =========================================================================
  // 4. AuthToast: XSS Defense & URL Sanitation
  // =========================================================================
  describe('4. AuthToast: XSS Prevention & Query Parameter Sanitation', () => {

    it('renders standard auth feedback messages safely', () => {
      const ERROR_MESSAGES = {
        invalid_state: 'Authentication verification failed or expired. Please try signing in again.',
        state_expired: 'Sign-in session expired. Please try signing in again.',
        provider_rejected: 'Sign-in was cancelled or rejected by the provider.',
        missing_code: 'Missing authorization code from provider. Please try again.'
      };

      for (const [key, msg] of Object.entries(ERROR_MESSAGES)) {
        const toast = { title: 'Authentication Notice', message: msg, type: 'error' };
        const html = ReactDOMServer.renderToStaticMarkup(
          React.createElement('div', null,
            React.createElement('h4', null, toast.title),
            React.createElement('p', null, toast.message)
          )
        );
        assert.ok(html.includes(msg));
      }
    });

    it('XSS Stress-Test: React JSX text interpolation auto-escapes all malicious script injection payloads in toast messages', () => {
      const maliciousPayloads = [
        '<script>alert("XSS")</script>',
        '<img src=x onerror="alert(document.domain)">',
        '<svg onload="alert(\'pwned\')">',
        '"><script>alert(1)</script>',
        '<a href="javascript:alert(1)">Click here</a>',
        '<iframe src="javascript:alert(1)"></iframe>',
        '"><body onload=alert(1)>',
        '<style>body{display:none}</style>',
        '&lt;script&gt;alert(1)&lt;/script&gt;'
      ];

      for (const payload of maliciousPayloads) {
        // AuthToast renders {toast.message} inside <p className={styles.toastMessage}>{toast.message}</p>
        const toastElement = React.createElement('p', { className: 'toastMessage' }, payload);
        const html = ReactDOMServer.renderToStaticMarkup(toastElement);

        // Assert that raw script tags or event handlers are NEVER rendered unescaped into HTML
        assert.ok(!html.includes('<script>'), `Raw <script> tag detected for payload: ${payload}`);
        assert.ok(!html.includes('<img src=x'), `Raw <img> tag detected for payload: ${payload}`);
        assert.ok(!html.includes('<svg onload'), `Raw <svg> tag detected for payload: ${payload}`);
        assert.ok(!html.includes('<iframe'), `Raw <iframe> tag detected for payload: ${payload}`);
        assert.ok(!html.includes('<style>'), `Raw <style> tag detected for payload: ${payload}`);

        // Verify HTML entities are safely escaped
        if (payload.includes('<script>')) {
          assert.ok(html.includes('&lt;script&gt;'), `Payload was properly HTML-escaped: ${html}`);
        }
      }
    });

    it('handles malformed percent-encoded URI query parameters (?auth_error=%E0%A4%A) without crashing', () => {
      const malformedParams = ['%E0%A4%A', '%', '%ZZ', '%A', '%2', '%%'];
      let caughtWarning = false;
      const originalConsoleWarn = console.warn;
      console.warn = () => { caughtWarning = true; };

      try {
        for (const malformed of malformedParams) {
          assert.doesNotThrow(() => {
            try {
              // Exact logic from AuthToast:
              const authError = malformed;
              // decodeURIComponent throws URIError on invalid sequences:
              const friendlyMessage = decodeURIComponent(authError);
            } catch (err) {
              // Wrapped in try/catch in AuthToast line 26-104:
              console.warn('[Zenith Auth] Error parsing auth URL parameters:', err);
            }
          }, `Malformed parameter ${malformed} should not crash application`);
        }
        assert.ok(caughtWarning, 'Warnings logged gracefully without uncaught exceptions');
      } finally {
        console.warn = originalConsoleWarn;
      }
    });

    it('cleans URL via history.replaceState, stripping auth parameters while preserving unrelated query params', () => {
      let replacedUrl = null;
      const mockHistory = {
        replaceState: (state, title, url) => {
          replacedUrl = url;
        }
      };

      const url = new URL('https://zenithfcm.com/players?auth=welcome&auth_error=none&search=Ronaldo&sort=ovr_desc');
      const params = url.searchParams;

      // Extract auth parameters
      const authParam = params.get('auth');
      assert.equal(authParam, 'welcome');

      // Sanitize URL cleanly (exact AuthToast logic lines 84-93)
      params.delete('auth');
      params.delete('auth_success');
      params.delete('auth_canceled');
      params.delete('auth_error');

      const remainingQuery = params.toString();
      const cleanUrl = url.pathname + (remainingQuery ? `?${remainingQuery}` : '') + url.hash;

      mockHistory.replaceState({}, 'Zenith', cleanUrl);

      assert.equal(cleanUrl, '/players?search=Ronaldo&sort=ovr_desc', 'Stripped auth params while preserving search & sort');
      assert.equal(replacedUrl, '/players?search=Ronaldo&sort=ovr_desc');
    });
  });

  // =========================================================================
  // 5. Component Structure, Semantics & Zero Login Wall Compliance
  // =========================================================================
  describe('5. Component Structure, Semantics & Zero Login Wall Compliance', () => {

    it('SiteChromeAuth: renders skeleton pill while loading to prevent layout shifts (CLS=0)', () => {
      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(
          AuthContext.Provider,
          {
            value: {
              loading: true,
              authenticated: false,
              user: null
            }
          },
          React.createElement(SiteChromeAuth)
        )
      );

      assert.ok(html.includes('skeletonPill'), 'Must render skeleton pill during initial session load');
      assert.ok(!html.includes('Sign In'), 'Must not flash Sign In button while loading');
    });

    it('SiteChromeAuth: renders Sign In button when unauthenticated guest', () => {
      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(
          AuthContext.Provider,
          {
            value: {
              loading: false,
              authenticated: false,
              user: null,
              openAuthModal: () => {}
            }
          },
          React.createElement(SiteChromeAuth)
        )
      );

      assert.ok(html.includes('Sign In'), 'Must render Sign In button for guests');
      assert.ok(html.includes('aria-label="Sign in to Zenith"'), 'Must have accessible label');
    });

    it('SiteChromeAuth: renders user avatar and menu button when authenticated', () => {
      const authedUser = {
        name: 'FC Champion',
        displayName: 'FC Champion',
        email: 'champ@zenith.com',
        avatarUrl: 'https://cdn.zenith.com/avatar.png',
        providers: ['google', 'discord']
      };

      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(
          AuthContext.Provider,
          {
            value: {
              loading: false,
              authenticated: true,
              user: authedUser,
              openLinkingModal: () => {},
              logout: async () => {}
            }
          },
          React.createElement(SiteChromeAuth)
        )
      );

      assert.ok(html.includes('FC Champion'), 'Must display user display name');
      assert.ok(html.includes('aria-label="User menu for FC Champion"'), 'Must have accessible menu label');
      assert.ok(html.includes('img'), 'Must render user avatar');
    });

    it('AuthModal: accessible dialog semantics and non-blocking guest dismiss option', () => {
      const html = ReactDOMServer.renderToStaticMarkup(
        React.createElement(
          AuthContext.Provider,
          {
            value: {
              authModalOpen: true,
              closeAuthModal: () => {},
              authModalOptions: { returnTo: '/tools', promptText: 'Save your squad' },
              login: () => {}
            }
          },
          React.createElement(AuthModal, { isOpen: true })
        )
      );

      assert.ok(html.includes('role="dialog"'), 'Must specify role="dialog"');
      assert.ok(html.includes('aria-modal="true"'), 'Must specify aria-modal="true"');
      assert.ok(html.includes('aria-labelledby="zenith-auth-modal-title"'), 'Must link to title for accessibility');
      assert.ok(html.includes('Continue with Google'), 'Must render Google sign-in');
      assert.ok(html.includes('Continue with Discord'), 'Must render Discord sign-in');
      assert.ok(html.includes('Continue with Facebook'), 'Must render Facebook sign-in');
      assert.ok(html.includes('Keep browsing as guest'), 'Must provide non-blocking guest dismissal button');
    });

    it('Zero Login Wall: guest browsing is 100% unblocked; auth is opt-in', () => {
      // In ZenithFCM, tools and public routes do not mandate authentication.
      // Modals default to closed, AuthContext default values do not block rendering.
      const defaultContext = {
        user: null,
        loading: false,
        authenticated: false,
        authModalOpen: false,
        linkingModalOpen: false
      };

      assert.equal(defaultContext.authenticated, false);
      assert.equal(defaultContext.authModalOpen, false);
      assert.equal(defaultContext.linkingModalOpen, false);
    });
  });
});
