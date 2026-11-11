import { register } from 'node:module';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Register test loader to resolve Next.js subpath imports in Node ESM
register('./auth-test-loader.mjs', import.meta.url);

const { middleware } = await import('../middleware.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

describe('Adversarial Challenge: Zero Login Wall & Guest Browsing Preservation (challenger_m3_2)', () => {

  describe('1. Static Code Analysis: No Forced Redirects or Popups in Page Routes', () => {
    const routeFiles = [
      { route: '/', file: 'app/page.js' },
      { route: '/players', file: 'app/players/page.js' },
      { route: '/player/[slug]', file: 'app/player/[slug]/page.js' },
      { route: '/tools', file: 'app/tools/page.js' },
      { route: '/tools/[slug]', file: 'app/tools/[slug]/page.js' },
      { route: '/blogs', file: 'app/blogs/page.js' }
    ];

    for (const { route, file } of routeFiles) {
      it(`route ${route} (${file}) contains no auth gates, forced login redirects, or blocking modals`, () => {
        const filePath = path.join(rootDir, file);
        assert.ok(fs.existsSync(filePath), `File ${filePath} must exist`);
        const content = fs.readFileSync(filePath, 'utf8');

        // Verify there is no call to requireAuth, enforceLogin, or redirect('/login')
        assert.ok(!content.includes('requireAuth'), `Route ${route} must not use requireAuth`);
        assert.ok(!content.includes('enforceLogin'), `Route ${route} must not use enforceLogin`);
        assert.ok(!content.includes("redirect('/login'"), `Route ${route} must not redirect to /login`);
        assert.ok(!content.includes('redirect("/login"'), `Route ${route} must not redirect to /login`);
        assert.ok(!content.includes("redirect('/api/auth"), `Route ${route} must not redirect to /api/auth`);
        assert.ok(!content.includes('redirect("/api/auth'), `Route ${route} must not redirect to /api/auth`);

        // Verify there is no forced popup trigger
        assert.ok(!content.includes('openAuthModal'), `Route ${route} must not auto-trigger openAuthModal`);
        assert.ok(!content.includes('authModalOpen: true'), `Route ${route} must not set authModalOpen: true`);
      });
    }
  });

  describe('2. Guest Tools Local Storage Independence (No Auth Required)', () => {
    it('Squad Builder uses localStorage and does not guard behind auth', () => {
      const toolsInteractionsPath = path.join(rootDir, 'app/components/ToolsInteractions.client.js');
      const content = fs.readFileSync(toolsInteractionsPath, 'utf8');

      // Verify localStorage persistence keys exist
      assert.ok(content.includes('toolsSquadState') || content.includes('SQUAD_SAVE_KEY'), 'Squad Builder must persist via localStorage');
      assert.ok(content.includes('window.localStorage.getItem'), 'Squad Builder must read localStorage');
      assert.ok(content.includes('window.localStorage.setItem'), 'Squad Builder must write localStorage');

      // Verify no auth check blocks saving or loading squads
      assert.ok(!content.includes('if (!authenticated) { openAuthModal'), 'Squad saving must not be gated by auth');
      assert.ok(!content.includes('useAuth'), 'ToolsInteractions must operate independently of useAuth');
    });

    it('Watchlist tool uses localStorage and operates unauthenticated', () => {
      const watchlistPath = path.join(rootDir, 'app/components/WatchlistInteractions.client.js');
      const content = fs.readFileSync(watchlistPath, 'utf8');

      assert.ok(content.includes('window.localStorage.getItem'), 'Watchlist must read localStorage');
      assert.ok(content.includes('window.localStorage.setItem'), 'Watchlist must write localStorage');
      assert.ok(!content.includes('useAuth'), 'Watchlist must operate independently of useAuth');
      assert.ok(!content.includes('openAuthModal'), 'Watchlist must not force openAuthModal');
    });

    it('Player Detail Watchlist button persists locally for guests', () => {
      const detailPath = path.join(rootDir, 'app/components/PlayerDetailInteractions.client.js');
      const content = fs.readFileSync(detailPath, 'utf8');

      assert.ok(content.includes("window.localStorage.getItem('watchlist')"), 'Player detail must read watchlist from localStorage');
      assert.ok(content.includes("window.localStorage.setItem('watchlist'"), 'Player detail must write watchlist to localStorage');
      assert.ok(!content.includes('useAuth'), 'Player detail must operate independently of useAuth');
    });

    it('Compare Players tool operates unauthenticated without auth restrictions', () => {
      const comparePath = path.join(rootDir, 'app/components/ComparePlayersTool.client.js');
      const content = fs.readFileSync(comparePath, 'utf8');

      assert.ok(!content.includes('useAuth'), 'Compare tool must not import useAuth');
      assert.ok(!content.includes('openAuthModal'), 'Compare tool must not force openAuthModal');
    });
  });

  describe('3. Sign-in Opt-in & Non-intrusive Modal Architecture', () => {
    it('AuthContext initializes with authModalOpen: false and guest defaults', () => {
      const contextPath = path.join(rootDir, 'app/components/auth/AuthContext.client.js');
      const content = fs.readFileSync(contextPath, 'utf8');

      // Check default context values
      assert.ok(content.includes('authModalOpen: false'), 'Default context must have authModalOpen: false');
      assert.ok(content.includes('authenticated: false'), 'Default context must have authenticated: false');
      assert.ok(content.includes('user: null'), 'Default context must have user: null');
      assert.ok(content.includes('const [authModalOpen, setAuthModalOpen] = useState(false);'), 'State must initialize to false');

      // Verify openAuthModal is only called explicitly (not on mount / timer)
      assert.ok(!content.includes('useEffect(() => { openAuthModal'), 'openAuthModal must not be called inside an auto-mount useEffect');
    });

    it('AuthContext falls back gracefully to guest mode on /api/auth/me errors', () => {
      const contextPath = path.join(rootDir, 'app/components/auth/AuthContext.client.js');
      const content = fs.readFileSync(contextPath, 'utf8');

      // Extract refreshSession implementation
      const refreshSessionIndex = content.indexOf('const refreshSession =');
      const refreshSessionBlock = content.slice(refreshSessionIndex, content.indexOf('}, []);', refreshSessionIndex));

      // Verify refreshSession sets user to null on failure and does not open modal
      assert.ok(refreshSessionBlock.includes('setUser(null);'), 'Must set user to null on failure');
      assert.ok(refreshSessionBlock.includes('setLoading(false);'), 'Must finish loading on failure');
      assert.ok(!refreshSessionBlock.includes('setAuthModalOpen'), 'refreshSession must NEVER auto-open the auth modal');
    });

    it('SiteChromeAuth renders clean Sign In button for guests with CLS=0 skeleton', () => {
      const chromeAuthPath = path.join(rootDir, 'app/components/auth/SiteChromeAuth.client.js');
      const content = fs.readFileSync(chromeAuthPath, 'utf8');

      // Verify guest state renders Sign In button
      assert.ok(content.includes('if (!authenticated || !user)'), 'Must check unauthenticated state');
      assert.ok(content.includes('className={styles.signInBtn}'), 'Must have signInBtn styling');
      assert.ok(content.includes('onClick={() => openAuthModal()}'), 'Must require explicit user click to open modal');
      assert.ok(content.includes('skeletonPill'), 'Must render skeleton during loading to eliminate CLS');
    });

    it('AuthModal is hidden when closed and provides explicit guest dismiss button when open', () => {
      const modalPath = path.join(rootDir, 'app/components/auth/AuthModal.client.js');
      const content = fs.readFileSync(modalPath, 'utf8');

      assert.ok(content.includes('if (!isOpen) return null;'), 'Modal must render null when closed');
      assert.ok(content.includes('Keep browsing as guest'), 'Modal must provide explicit "Keep browsing as guest" option');
      assert.ok(content.includes("event.key === 'Escape'"), 'Modal must close on Escape key');
      assert.ok(content.includes('handleBackdropClick'), 'Modal must close on backdrop click');
    });

    it('SiteChrome embeds AuthProvider and modals cleanly at layout root', () => {
      const siteChromePath = path.join(rootDir, 'app/components/SiteChrome.js');
      const content = fs.readFileSync(siteChromePath, 'utf8');

      assert.ok(content.includes('<AuthProvider>'), 'SiteChrome must wrap tree in AuthProvider');
      assert.ok(content.includes('<SiteChromeAuth />'), 'SiteChrome must include header auth controls');
      assert.ok(content.includes('<AuthModal />'), 'SiteChrome must include AuthModal');
      assert.ok(content.includes('<AccountLinkingModal />'), 'SiteChrome must include AccountLinkingModal');
      assert.ok(content.includes('<AuthToast />'), 'SiteChrome must include AuthToast');
    });
  });

  describe('4. Middleware Adversarial Immunity: Public Routes Completely Open', () => {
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

    const publicTestPaths = [
      '/',
      '/players',
      '/player/erling-haaland-1234567',
      '/market',
      '/tools',
      '/tools/squad-builder',
      '/tools/player-compare',
      '/tools/watchlist',
      '/blogs',
      '/blogs/news/season-reset-guide',
      '/fc-mobile-redeem-codes',
      '/top-10/st',
      '/streaming',
      '/partners'
    ];

    for (const testPath of publicTestPaths) {
      it(`middleware grants unhindered passage to guest for "${testPath}" without session cookie`, async () => {
        const nextUrl = new URL(testPath, 'http://localhost:3000');
        const req = {
          nextUrl,
          method: 'GET',
          cookies: { get: () => undefined }, // Absolutely zero cookies
          headers: new Headers(),
          url: nextUrl.toString()
        };

        const res = await middleware(req);
        // NextResponse.next() returns a response object with 200 or undefined/no redirect
        if (res) {
          assert.notEqual(res.status, 302, `Path ${testPath} must never 302 redirect guests`);
          assert.notEqual(res.status, 307, `Path ${testPath} must never 307 redirect guests`);
          assert.notEqual(res.status, 401, `Path ${testPath} must never 401 unauthenticated guests`);
          assert.notEqual(res.status, 403, `Path ${testPath} must never 403 unauthenticated guests`);
        }
      });
    }

    it('middleware selectively protects only /admin routes', async () => {
      const adminUrl = new URL('/admin/blogs', 'http://localhost:3000');
      const req = {
        nextUrl: adminUrl,
        method: 'GET',
        cookies: { get: () => undefined },
        headers: new Headers(),
        url: adminUrl.toString()
      };

      const res = await middleware(req);
      assert.ok(res, 'Admin route must intercept');
      assert.ok([302, 307].includes(res.status), 'Admin route must redirect unauthorized access');
      const loc = res.headers.get('location');
      assert.ok(loc.includes('/admin'), 'Redirect must point to admin login');
    });
  });

  describe('5. AuthToast Notification Non-Interference', () => {
    it('AuthToast automatically cleans URL query parameters without page refresh', () => {
      const toastPath = path.join(rootDir, 'app/components/auth/AuthToast.client.js');
      const content = fs.readFileSync(toastPath, 'utf8');

      assert.ok(content.includes('window.history.replaceState'), 'AuthToast must clean query params via replaceState');
      assert.ok(content.includes('auth_canceled'), 'AuthToast must recognize auth_canceled parameter');
      assert.ok(content.includes('You can continue browsing freely as a guest'), 'Canceled sign-in must reassure user they can browse as guest');
    });
  });
});
