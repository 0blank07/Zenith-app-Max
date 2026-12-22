# FC Mobile Pack Opener, Extra Time & Draft Simulator Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build ZenithFCM's FC Mobile Pack Opener, Extra Time Player Picks (`Top 50` / `Top 100`), Cross-Event Exchange, My Collection, Luck Statistics, Shareable Pull Showcase, and Admin CMS Event Creator (`/admin/pack-opener`) as a modular, server-authoritative Next.js 14 App Router feature.

**Architecture:** Isolate all probability, pity, OVR-decay weighting, walkout tie-breaking, Extra Time sampling, voucher economy, and Exchange validation in pure ES modules under `src/lib/pack-opener/` shared identically by unit tests, guest mode, and Postgres-backed API routes. Mount the public UI on a dedicated static segment `app/tools/pack-opener/page.js` (so Next.js routes it before `app/tools/[slug]/page.js` without bloating the 3,750-line `ToolsInteractions.client.js`), persist authenticated users in PostgreSQL (`scripts/db/018_pack_opener_schema.sql`) with unified per-user row locking and SHA-256 request-hash idempotency, and guard CMS APIs with explicit API-safe `401/403` RBAC (`editor`+`admin` publish; `admin` pause/resume).

**Tech Stack:** Next.js 14 (App Router), React 18, JavaScript ES Modules (`.js`/`.mjs`), PostgreSQL (`pg` via existing `getBlogPool`/`withBlogTransaction` and `getPlayerSlugResolverPool`), `node:crypto`, `html2canvas` (existing dependency), `node:test` + `node:assert/strict`, Playwright (existing devDependency).

**Spec:** `C:\Users\BLANK\.gemini\antigravity\brain\0bbdc4b4-07e6-46ce-86f8-d13187cc1354\pack-opener-prd.md` (PRD v3.1 — Approved Final Specification)

## Global Constraints

- Code style: 2-space indentation, semicolons, ES modules (`.js`/`.mjs`); components `PascalCase` (client modules `.client.js`), utilities `camelCase`. Zero new npm dependencies required.
- Never touch `/legacy`, `scripts/prepare-legacy.mjs`, `src/data/top-players.json`, or `src/lib/legacy-body.html`.
- Never run `db:migrate:blog`, `db:migrate:remote`, or any SQL migration against production without explicit owner approval.
- Voucher economy constants: `WELCOME_VOUCHERS = 250` (once ever, including guest→registered), `DAILY_VOUCHER_GRANT = 70` (first visit per UTC day, no missed-day accumulation, no Thursday wipe, carry-over forever), `MAX_VOUCHERS = 650`, `MAX_INVENTORY_ITEMS = 250`, reset at `00:00 UTC`.
- Draft pity defaults: `prob_a = 0.015`, `prob_b = 0.18`, `prob_c = 0.805` (`1,000,000` ppm sum), `guarantee_a = 70`, `guarantee_b = 10`, policy `floor_B_raw_pA` + `defer_B`.
- Single source of truth: store integer `weight_ppm > 0` only (no editable `display_odds_pct` column). Both base % and pity-adjusted effective % are computed from `weight_ppm`.
- Extra Time picks: `top50` (`240` vouchers, Top `50` highest-OVR `rank = 0`, `4-choose-1`, `1/day`), `top100` (`120` vouchers, Top `100` highest-OVR `rank = 0`, `4-choose-1`, `2/day`), weighted without replacement, zero duplicates inside the 4 choices, zero Draft pity impact.
- Walkout transition plays once for the single highest-OVR card only; tie-breaker: `Forward (ST/CF/LW/RW/LF/RF) > Defender (CB/LB/RB/LWB/RWB) > Midfielder (CAM/CM/CDM/LM/RM) > Goalkeeper (GK) > lowest base_odds_ppm > Pool A>B>C > player_id ASC`.
- Neutral source badges: `FC Mobile Event`, `Community Draft`, `ZenithFCM Simulation` (never `EA-Verified`). Prominent fan-made non-affiliation disclaimer on every screen/odds panel.
- SEO: keep SSR intro, catalog names, and helpful FAQ accordion; do NOT target deprecated Google `FAQPage` rich results (deprecated May 7, 2026); keep canonical `/tools/pack-opener`, `resolvePageSeo`, `PageSeoH1`, `PageSeoCustomJsonLd`, and `BreadcrumbList` JSON-LD.
- Audio files copied from `C:\Users\BLANK\Downloads\draft-opener-sounds` into `public/assets/audio/pack-opener/`: `pack-white-flash.m4a`, `cardpool-book-rare.m4a`, `normal-card-reveal.m4a`, `menu-click.m4a`.
- Admin RBAC: NEVER call `requireBlogSessionUser()` inside JSON API routes (it calls Next.js `redirect()`, returning `500` in catch blocks); use API-safe `getBlogSessionUser()` + `canAccessBlogAdmin(user)` / `isBlogAdmin(user)` returning `401`/`403` JSON.
- Every mutating user API (`open`, `exchange`, `extra-time/open`, `extra-time/claim`, `inventory` delete/batch-delete/restore, `guest-import`) must acquire `SELECT * FROM pack_user_wallets WHERE user_id = $1 FOR UPDATE` first inside a single transaction, and verify `SHA-256` `request_hash` on `Idempotency-Key` replay (`409 IDEMPOTENCY_KEY_REUSED` on mismatch).
- Do not add a top sticky/tall ad overlay in `/tools/pack-opener`; maintain `CLS < 0.1`.

## Review Focus

1. **Short Extra Time pool (< 4 unique valid cards):** Weighted-without-replacement sampling must throw a typed error instead of looping infinitely or emitting duplicate `player_id`s when a test/dev DB has fewer than 4 distinct `rank = 0` cards. *(Pinned in Task 2.)*
2. **Tampered/expired guest receipt cookie or double welcome bonus attempt:** Unsigned client voucher balances must never be trusted on `guest-import`, and corrupted cookies must fail closed without crashing `/api/pack-opener/state` or granting a second `250` welcome bonus. *(Pinned in Task 4 & Task 6.)*
3. **Concurrent `restore` vs `open` or mixed foreign IDs in `batch-delete`/`exchange`:** Wallet `FOR UPDATE` serialization must keep active inventory `<= 250`, and any foreign/missing item ID must roll back the entire transaction atomically (`400`/`404`). *(Pinned in Task 5 & Task 6.)*
4. **Live revision edit with smaller `guarantee_a` or emergency admin pause while a pending pick exists:** `preserve_clamped` must clamp `pity_a_left` to `new_guarantee_a`; pausing blocks new `open` / Exchange target (`409 DRAFT_PAUSED`) without preventing a user from claiming an already-paid `pack_pending_picks` row or using owned cards as fodder. *(Pinned in Task 5 & Task 7.)*
5. **Mobile autoplay block, rapid clicks, and `Skip` during reveal:** `audio.js` must catch autoplay rejections silently, halt active playback immediately on `Skip`, throttle `menu-click.m4a` (`>= 60ms`), and never leave buttons stuck disabled after a failed request. *(Pinned in Task 8 & Task 10.)*

---

## File Structure

### Pure Shared Domain Engine (`src/lib/pack-opener/`)
- `src/lib/pack-opener/constants.mjs`: Economy, pity, pool, source-badge, position-group, Extra Time config constants & helper formatters (`getSourceLabel`, `getPositionGroupPriority`, `getSourceBadgeMeta`).
- `src/lib/pack-opener/odds.mjs`: OVR-exponential `weight_ppm` generator (`computeOvrWeightsPpm`), single-source-of-truth per-player/per-OVR odds calculator (`computePoolOddsBreakdown`), 2D coupled Markov steady-state solver (`solveEffectivePoolRates`).
- `src/lib/pack-opener/engine.mjs`: `resolvePackOpening`, `selectWalkoutCard`, `sampleExtraTimeChoices`, `scoreBest10xOpening`, `detectCmsDuplicateCards`.
- `src/lib/pack-opener/wallet.mjs`: `getUtcDateString`, `getNextUtcResetIso`, `applyDailyGrant`, `applyExtraTimeDailyReset`, `computeInitialRegisteredWallet`.
- `src/lib/pack-opener/exchange.mjs`: `EXCHANGE_RECIPES`, `isFodderEligible`, `validateExchangeSelection`, `autoSelectLowestFodder`.

### Server Infrastructure (`src/lib/server/pack-opener/`)
- `scripts/db/018_pack_opener_schema.sql`: Idempotent PostgreSQL DDL (tables, CHECK constraints, unique constraints, partial indexes, triggers).
- `src/lib/server/pack-opener/rbac.mjs`: API-safe `requirePackAdminApi`, `requirePackEditorApi` returning `{ user }` or `{ response }` (`401`/`403`).
- `src/lib/server/pack-opener/guest-token.mjs`: HMAC-SHA256 signed `HttpOnly` guest state/receipt cookie (`signGuestReceipt`, `verifyGuestReceipt`, `getGuestReceiptCookieOptions`, reusing `AUTH_SECRET` / `AUTH_SESSION_SECRET` env pattern).
- `src/lib/server/pack-opener/idempotency.mjs`: Canonical JSON SHA-256 `computeRequestHash`, `readIdempotencyRecord`, `storeIdempotencyRecord`.
- `src/lib/server/pack-opener/card-snapshot.mjs`: Normalizes `player_stats` rows into immutable `card_snapshot_json` using `normalizePlayerStableRecord`.
- `src/lib/server/pack-opener/source-events.mjs`: Queries distinct `player_stats.event` with `rank = 0` counts, deduped cards per event, and series-based auto-exclusion for `Draft A/B/C/D`.
- `src/lib/server/pack-opener/repository.mjs`: All DB reads/writes, unified `withLockedWalletTransaction`, draft CRUD/publish/pause/resume, Extra Time revision refresh, `openDraftPacks`, `openExtraTimePick`, `claimExtraTimePick`, `executeExchange`, `softDeleteInventoryItems`, `restoreInventoryItem`, `importGuestCollection`, `getPackOpenerState`, `getPackPullHistory`.

### API Routes (`app/api/pack-opener/` & `app/api/admin/pack-opener/`)
- Public: `events/route.js`, `events/[slug]/route.js`, `extra-time/route.js`, `guest-session/route.js`
- Authenticated user: `state/route.js`, `history/route.js`, `open/route.js`, `exchange/route.js`, `extra-time/open/route.js`, `extra-time/claim/route.js`, `inventory/[id]/route.js`, `inventory/[id]/restore/route.js`, `inventory/batch-delete/route.js`, `guest-import/route.js`
- Admin/Editor: `source-events/route.js`, `source-events/players/route.js`, `events/route.js`, `events/[id]/route.js`, `events/[id]/publish/route.js`, `events/[id]/pause/route.js`, `extra-time/refresh/route.js`

### Audio & Client Helpers (`public/assets/audio/pack-opener/` & `app/components/pack-opener/`)
- `public/assets/audio/pack-opener/{pack-white-flash,cardpool-book-rare,normal-card-reveal,menu-click}.m4a`
- `app/components/pack-opener/audio.js`: Lazy unlock, mute persistence, `>= 60ms` menu click throttle, `stopAll()`.
- `app/components/pack-opener/guest-store.js`: Local guest state adapter implementing the same state shape as `/api/pack-opener/state`, calling `/api/pack-opener/guest-session` to keep welcome receipt synced.
- `app/components/pack-opener/api-client.js`: Typed fetch wrappers attaching `Idempotency-Key` (`crypto.randomUUID()`) and normalizing errors.

### Public & Admin UI
- Public route: `app/tools/pack-opener/page.js` (SSR shell, metadata, `BreadcrumbList`, SEO intro & FAQ) + `app/tools/page.js` link update.
- Public components (`app/components/pack-opener/`):
  - `PackOpenerApp.client.js`, `PackOpener.module.css`
  - `PackOpenerHud.client.js` (Vouchers + exact next `+70 UTC` countdown, Collection pill, toggles, `(i)` popovers)
  - `DraftsTab.client.js` (`Latest`/`Upcoming`/`Old`, start/end dates, pool counts, paused banner, hero carousel, `Rewards & Odds` dual-odds panel)
  - `ExtraTimeTab.client.js` (`Top 50` / `Top 100` cards, daily limits, resumable 4-choose-1 white-flash pick modal)
  - `PackRevealModal.client.js` (Pool C normal / Pool B enhanced / Pool A premium walkout, `Skip`, sorted summary)
  - `ExchangePanel.client.js` (`Pool B`, `Pool A`, `Max OVR` split `2A`+`5B` slots, confirmation modal, auto-fill lowest OVR)
  - `CollectionTab.client.js` (Recently acquired, source badges, filters/search/sort, multi-select duplicate management, Undo toast)
  - `LuckStatsTab.client.js` (all 7 new metrics, Best 10x showcase, paginated history)
  - `CardActionLinks.js` (View Player, Compare, Watchlist, Squad Builder) & `SharePullModal.client.js` (`html2canvas` PNG + Discord/Telegram/WhatsApp/X)
- Admin UI (`app/admin/pack-opener/` + `app/components/admin/pack-opener/`):
  - `app/admin/pack-opener/page.js`, `new/page.js`, `[id]/page.js`
  - `PackOpenerAdminList.client.js`, `CreateEventWizard.client.js` (Field 1 Name, Field 2 Event search, Field 3 `Draft A/B/C/D`, auto-load `rank=0`, duplicate-card warning, complete preview & odds, `Publish Revision vN`)
  - Modify `app/components/admin/AdminSidebar.js` to add `Pack Opener` nav entry.

### Tests
- `tests/pack-opener-odds.test.mjs`, `tests/pack-opener-engine.test.mjs`, `tests/pack-opener-wallet-exchange.test.mjs`
- `tests/pack-opener-schema.test.mjs`, `tests/pack-opener-guest-token.test.mjs`, `tests/pack-opener-integration.test.mjs`
- `tests/pack-opener-audio.test.mjs`
- `tests/e2e/pack-opener.test.mjs`

---

## Stage 1: Core Pure Engine

### Task 1: Constants, Walkout Priority, OVR-Exponential Weights & 2D Markov Solver

**Files:**
- Create: `src/lib/pack-opener/constants.mjs`
- Create: `src/lib/pack-opener/odds.mjs`
- Test: `tests/pack-opener-odds.test.mjs`

**Interfaces:**
- Produces from `constants.mjs`:
  - `PPM_SCALE = 1_000_000`
  - `WELCOME_VOUCHERS = 250`, `DAILY_VOUCHER_GRANT = 70`, `MAX_VOUCHERS = 650`, `MAX_INVENTORY_ITEMS = 250`
  - `DEFAULT_PROBS_PPM = { A: 15_000, B: 180_000, C: 805_000 }`, `DEFAULT_GUARANTEE_A = 70`, `DEFAULT_GUARANTEE_B = 10`
  - `EXTRA_TIME_CONFIG = { top50: { poolType: 'top50', poolSize: 50, costVouchers: 240, dailyLimit: 1, pickCount: 4, defaultDecay: 0.5 }, top100: { poolType: 'top100', poolSize: 100, costVouchers: 120, dailyLimit: 2, pickCount: 4, defaultDecay: 0.5 } }`
  - `POSITION_GROUP_PRIORITY`: `getPositionGroup(position)` -> `'forward' | 'defender' | 'midfielder' | 'goalkeeper'`, `getPositionGroupPriority(position)` -> `4 | 3 | 2 | 1`
  - `getSourceBadgeMeta(source)` -> `{ key, label }` (`FC Mobile Event` / `Community Draft` / `ZenithFCM Simulation`)
  - `formatCardSourceLabel({ acquiredVia, eventName, draftLetter })` -> string (e.g. `'Shapeshifters Draft A'`, `'Extra Time Top 50'`, `'Exchange · Max OVR'`)
- Produces from `odds.mjs`:
  - `computeOvrWeightsPpm(cards, decay)` -> array of `{ playerId, ovr, weightPpm }` summing to `PPM_SCALE` (largest-remainder rounding so sum is exact `1_000_000`; higher OVR strictly gets smaller `weightPpm` whenever `0 < decay < 1`)
  - `solveEffectivePoolRates({ probAPpm, probBPpm, guaranteeA, guaranteeB })` -> `{ poolAPpm, poolBPpm, poolCPpm, poolAPct, poolBPct, poolCPct }` using `floor_B_raw_pA` + `defer_B` 2D Markov power iteration
  - `computePoolOddsBreakdown({ probAPpm, probBPpm, probCPpm, guaranteeA, guaranteeB, players })` -> per-pool totals, per-OVR rollups, and per-player `{ playerId, baseOddsPpm, effectiveOddsPpm, baseOddsPct, effectiveOddsPct, oneInBase, oneInEffective }`

- [ ] **Step 1: Write failing tests in `tests/pack-opener-odds.test.mjs`**
  Assert:
  1. `getPositionGroupPriority`: `'ST'`, `'LW'`, `'RW'`, `'CF'`, `'LF'`, `'RF'` → `4`; `'CB'`, `'LB'`, `'RB'`, `'LWB'`, `'RWB'` → `3`; `'CAM'`, `'CM'`, `'CDM'`, `'LM'`, `'RM'` → `2`; `'GK'` → `1`; unknown `'XX'` → `2`.
  2. `getSourceBadgeMeta('fc_mobile_event').label === 'FC Mobile Event'`, `'community'` → `'Community Draft'`, `'zenith_sim'` → `'ZenithFCM Simulation'`. Never returns `'EA-Verified'`.
  3. `computeOvrWeightsPpm([{playerId:'a',ovr:122},{playerId:'b',ovr:123},{playerId:'c',ovr:124}], 0.5)` returns sum === `1_000_000` and strictly `w(124) < w(123) < w(122)`.
  4. `solveEffectivePoolRates({ probAPpm: 15_000, probBPpm: 180_000, guaranteeA: 70, guaranteeB: 10 })` matches PRD v3.1 within `±0.005%`: `poolAPct ≈ 2.298`, `poolBPct ≈ 20.741`, `poolCPct ≈ 76.961`.
  5. Capricorn `124 OVR` (`weightPpm` = `0.05/1.5` of Pool A) inside `computePoolOddsBreakdown` produces `baseOddsPct ≈ 0.0500`, `oneInBase === 2000`, `effectiveOddsPct ≈ 0.0766`, `oneInEffective ≈ 1305`.
  6. `computePoolOddsBreakdown` throws if `probAPpm + probBPpm + probCPpm !== 1_000_000` or any pool is empty.

- [ ] **Step 2: Run test to verify failure**
  Run: `node --test tests/pack-opener-odds.test.mjs`
  Expected: FAIL (`ERR_MODULE_NOT_FOUND`).

- [ ] **Step 3: Implement `src/lib/pack-opener/constants.mjs` and `src/lib/pack-opener/odds.mjs`**
  Use integer largest-remainder rounding for `computeOvrWeightsPpm` so every pool's weights sum cleanly to `1_000_000`, and power iteration (`Float64Array`, 5000 steps or convergence `< 1e-12`) in `solveEffectivePoolRates` matching the verified `floor_B_raw_pA` + `defer_B` transitions from PRD v3.1.

- [ ] **Step 4: Run test to verify pass**
  Run: `node --test tests/pack-opener-odds.test.mjs`
  Expected: PASS (all assertions green).

- [ ] **Step 5: Commit**
  ```bash
  git add src/lib/pack-opener/constants.mjs src/lib/pack-opener/odds.mjs tests/pack-opener-odds.test.mjs
  git commit -m "feat(pack-opener): add constants, ovr weights, and 2d markov odds solver"
  ```

---

### Task 2: Draft RNG/Pity Engine, Walkout Selector, Extra Time 4-Pick & Best-10x Scorer

**Files:**
- Create: `src/lib/pack-opener/engine.mjs`
- Test: `tests/pack-opener-engine.test.mjs`

**Interfaces:**
- Consumes: `PPM_SCALE`, `getPositionGroupPriority` from `./constants.mjs`
- Produces:
  - `createCryptoRandFloat()` -> `() => number` in `[0, 1)` using `crypto.randomInt(0, 0x1_0000_0000) / 0x1_0000_0000`
  - `resolvePackOpening({ revision, pity, count, randFloat })` -> `{ pulls, nextPity, walkoutIndex }` where `pulls[i] = { slot, pool, triggerReason, playerId, ovr, position, isTradable, bonusCoins, baseOddsPpm, effectiveOddsPpm }`, `count` in `{1, 10}`, throws `Error` if invalid `count` or empty pool. Clamps input `pity.a = Math.min(Math.max(1, pity.a), revision.guaranteeA)` (same for `b`).
  - `selectWalkoutCard(pulls)` -> `{ index, card }` choosing highest `ovr`, then `getPositionGroupPriority(position)`, then lowest `baseOddsPpm`, then pool `A > B > C`, then `playerId` ascending.
  - `sampleExtraTimeChoices({ candidates, pickCount = 4, randFloat })` -> array of `pickCount` unique candidate objects drawn **without replacement** using `weightPpm`. Throws typed error (`code: 'INSUFFICIENT_CANDIDATES'`) if deduped `candidates.length < pickCount`.
  - `scoreBest10xOpening(pulls)` -> deterministic BigInt-safe numeric score encoding `poolACount`, `sumTop3Ovr`, `totalOvr` (higher is strictly better); `compare10xOpenings(candidate, current)` -> boolean.
  - `detectCmsDuplicateCards({ poolAssignments, earlierSeriesPlayerIds })` -> `{ inPoolDuplicates, crossPoolDuplicates, earlierDraftDuplicates, hasBlockingError }`.

- [ ] **Step 1: Write failing tests in `tests/pack-opener-engine.test.mjs`**
  Assert:
  1. **1x × 10 triggers Pool B or higher without requiring `10x`:** seeded RNG returning `0.99` (always Pool C) for 10 consecutive `count: 1` calls awards Pool B on call #10 and resets `pity.b` to `10` while `pity.a` hits `60`.
  2. **10x × 7 hits Pool A guarantee:** 7 `count: 10` calls with Pool C RNG awards Pool A on slot #70 (`triggerReason === 'pity_a'`).
  3. **Mid-batch Pool B reset (`B:9, A:69`):** `count: 10` hitting natural Pool B on slot 6 finishes with `nextPity.b === 6` and `nextPity.a === 59`.
  4. **Independent 1x Pool B reset (`B:4, A:57`):** Pool C pull → `(B:3, A:56)`; Pool B pull → `(B:10, A:55)`.
  5. **Simultaneous `A:1, B:1` (`defer_B`):** Pool A awarded, `nextPity.a === 70`, `nextPity.b === 1`; next pull immediately hits `B` (or `A` on `floor_B_raw_pA`).
  6. **`floor_B_raw_pA` upgrade:** at `A:50, B:1`, RNG returning `0.005` (< `0.015`) awards Pool A (`triggerReason === 'rng_on_b_floor'`), resets `A` to `70`, keeps `B` at `1`.
  7. **Walkout tie-breaker:** same OVR `124`: `FW` beats `DEF`, `DEF` beats `MID`, `MID` beats `GK`; same position group → lower `baseOddsPpm` wins.
  8. **Extra Time sampling (zero duplicates + Review Focus #1):** 1,000 iterations of `sampleExtraTimeChoices` over 50 cards yield 4 unique `playerId`s every single time; passing 3 unique cards (or 5 rows of only 3 unique `playerId`s) throws `err.code === 'INSUFFICIENT_CANDIDATES'`.
  9. **Monte Carlo sanity (`100,000` pulls):** empirical Pool A/B/C rates lie within `±0.25%` of `2.298% / 20.741% / 76.961%`.
  10. **`scoreBest10xOpening`:** batch with `2` Pool A beats batch with `1` Pool A even if total OVR is lower; ties break by `sumTop3Ovr`, then `totalOvr`.
  11. **`detectCmsDuplicateCards`:** flags same `playerId` twice in Pool A (`hasBlockingError: true`), same `playerId` in Pool A + Pool B (`hasBlockingError: true`), and `playerId` present in `Draft A` (`earlierDraftDuplicates` non-empty, `hasBlockingError: false`).

- [ ] **Step 2: Run test to verify failure**
  Run: `node --test tests/pack-opener-engine.test.mjs`
  Expected: FAIL (`ERR_MODULE_NOT_FOUND`).

- [ ] **Step 3: Implement `src/lib/pack-opener/engine.mjs`**
  Use integer ppm comparisons (`randFloat() * PPM_SCALE < probAPpm`) to avoid float drift, clone candidate array before splicing in `sampleExtraTimeChoices`, and dedupe candidates by `playerId` before checking `< pickCount`.

- [ ] **Step 4: Run test to verify pass**
  Run: `node --test tests/pack-opener-engine.test.mjs`
  Expected: PASS (incl. 100k Monte Carlo in <1s).

- [ ] **Step 5: Commit**
  ```bash
  git add src/lib/pack-opener/engine.mjs tests/pack-opener-engine.test.mjs
  git commit -m "feat(pack-opener): add pity engine, walkout tie-breaker, and extra time sampler"
  ```

---

### Task 3: Voucher Wallet Economy & Cross-Event Exchange Validators

**Files:**
- Create: `src/lib/pack-opener/wallet.mjs`
- Create: `src/lib/pack-opener/exchange.mjs`
- Test: `tests/pack-opener-wallet-exchange.test.mjs`

**Interfaces:**
- Consumes: `WELCOME_VOUCHERS`, `DAILY_VOUCHER_GRANT`, `MAX_VOUCHERS`, `EXTRA_TIME_CONFIG` from `./constants.mjs`
- Produces from `wallet.mjs`:
  - `getUtcDateString(now = new Date())` -> `'YYYY-MM-DD'`
  - `getNextUtcResetIso(now = new Date())` -> ISO string of next `00:00:00.000Z` strictly after `now`
  - `applyDailyGrant({ vouchersRemaining, lastGrantDateUtc, now, dailyGrant = 70, maxVouchers = 650 })` -> `{ vouchersRemaining, grantedAmount, lastGrantDateUtc, walletFull }`
  - `applyExtraTimeDailyReset({ pickResetDateUtc, top50UsedToday, top100UsedToday, now })` -> `{ pickResetDateUtc, top50UsedToday, top100UsedToday }`
  - `computeInitialRegisteredWallet({ verifiedGuestReceipt, now })` -> `{ vouchersRemaining, welcomeBonusClaimed, lastGrantDateUtc }` (single `250` welcome bonus; if `verifiedGuestReceipt?.welcomeBonusClaimed === true`, starts at `Math.min(250, Math.max(0, verifiedGuestReceipt.vouchersRemaining))` with NO second `250`!)
- Produces from `exchange.mjs`:
  - `EXCHANGE_RECIPES` (`pool_b`: `{ requiredC: 10, rewardPool: 'B', requiresConfirm: false }`, `pool_a`: `{ requiredBOrHigher: 10, rewardPool: 'A', requiresConfirm: true }`, `max_ovr`: `{ requiredA: 2, requiredB: 5, rewardPool: 'MAX', requiresConfirm: true }`)
  - `isFodderEligible(recipe, item)` -> boolean (`pool_b`: `item.pool === 'C'`; `pool_a`: `item.pool === 'B' || item.pool === 'A'`; `max_ovr`: `item.pool === 'A' || item.pool === 'B'`)
  - `validateExchangeSelection({ recipe, selectedItems, targetRevision })` -> `{ ok, code?, error? }` (rejects duplicate item `id`s, wrong counts, ineligible pools, paused/expired/empty `is_max_ovr` target)
  - `autoSelectLowestFodder({ recipe, inventoryItems })` -> array of eligible `item.id`s sorted ascending by `ovr` then `createdAt`

- [ ] **Step 1: Write failing tests in `tests/pack-opener-wallet-exchange.test.mjs`**
  Assert:
  1. `applyDailyGrant`: `2026-12-22T23:59:59Z` → `2026-12-23T00:00:00Z` grants `+70`; same-day revisit grants `0`; **missing 5 days** (`2026-12-17` → `2026-12-22`) grants **`+70` once** (not `350`); **Thursday** (`2026-12-24`) **preserves** unused `310` → `380` (never wiped!).
  2. `applyDailyGrant` cap: `650` → `650` (`grantedAmount: 0, walletFull: true`); `620` → `650` (`grantedAmount: 30, walletFull: true`).
  3. `getNextUtcResetIso(new Date('2026-12-22T23:59:59Z')) === '2026-12-23T00:00:00.000Z'`; leap-year `2024-02-28T12:00:00Z` → `2024-02-29T00:00:00.000Z`.
  4. `computeInitialRegisteredWallet`: no receipt → `vouchersRemaining: 250, welcomeBonusClaimed: true`; guest receipt `{ welcomeBonusClaimed: true, vouchersRemaining: 10 }` → `vouchersRemaining: 10` (no double bonus!); tampered `{ welcomeBonusClaimed: true, vouchersRemaining: 650 }` → clamped to `250`.
  5. `validateExchangeSelection`: accepts `10` Pool C for `pool_b` across mixed events; rejects duplicate `item.id`s; rejects `pool_a` with `9` B + `1` C; rejects `max_ovr` with `3A + 4B`; rejects `max_ovr` if target revision has `maxOvrCount === 0` (`NO_MAX_OVR_POOL`).
  6. `autoSelectLowestFodder` picks lowest-OVR eligible items without touching higher-OVR items.

- [ ] **Step 2: Run test to verify failure**
  Run: `node --test tests/pack-opener-wallet-exchange.test.mjs`
  Expected: FAIL (`ERR_MODULE_NOT_FOUND`).

- [ ] **Step 3: Implement `src/lib/pack-opener/wallet.mjs` and `src/lib/pack-opener/exchange.mjs`**

- [ ] **Step 4: Run test to verify pass**
  Run: `node --test tests/pack-opener-wallet-exchange.test.mjs`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add src/lib/pack-opener/wallet.mjs src/lib/pack-opener/exchange.mjs tests/pack-opener-wallet-exchange.test.mjs
  git commit -m "feat(pack-opener): add daily voucher economy and exchange validators"
  ```

---

## Stage 2: Database, Security, Repository, APIs & CMS

### Task 4: Schema `018`, API-Safe RBAC, Signed Guest Receipt & Idempotency Helpers

**Files:**
- Create: `scripts/db/018_pack_opener_schema.sql`
- Create: `src/lib/server/pack-opener/rbac.mjs`
- Create: `src/lib/server/pack-opener/guest-token.mjs`
- Create: `src/lib/server/pack-opener/idempotency.mjs`
- Create: `src/lib/server/pack-opener/card-snapshot.mjs`
- Test: `tests/pack-opener-schema.test.mjs`
- Test: `tests/pack-opener-guest-token.test.mjs`

**Interfaces:**
- Produces from `rbac.mjs`:
  - `requirePackEditorApi()` -> `Promise<{ user } | { response: NextResponse }>` (calls `getBlogSessionUser()`; returns `401` if `!user`, `403` if `!canAccessBlogAdmin(user)`)
  - `requirePackAdminApi()` -> `Promise<{ user } | { response: NextResponse }>` (`401` if `!user`, `403` if `!isBlogAdmin(user)` — used for emergency Pause/Resume & Archive!)
- Produces from `guest-token.mjs`:
  - `GUEST_RECEIPT_COOKIE = 'zenith_pack_guest'`
  - `signGuestReceipt(payload, secret)` -> compact `base64url.hmacSha256` token (`{ gid, welcomeBonusClaimed, vouchersRemaining, lastGrantDateUtc, iat }`)
  - `verifyGuestReceipt(token, secret)` -> decoded payload or `null` (constant-time `timingSafeEqual`; never throws on malformed/tampered input)
  - `getGuestReceiptCookieOptions(env = process.env)` -> `{ httpOnly: true, secure: isProd, sameSite: 'lax', path: '/', maxAge: 365 * 24 * 60 * 60 }`
- Produces from `idempotency.mjs`:
  - `computeRequestHash(payload)` -> hex SHA-256 over canonical key-sorted JSON (sorts `itemIds` arrays when present)
  - `checkIdempotencyKey(client, { userId, key, requestHash })` -> `{ hit: false } | { hit: true, responseJson } | { hit: true, conflict: true }`
  - `saveIdempotencyKey(client, { userId, key, action, requestHash, responseJson })`
- Produces from `card-snapshot.mjs`:
  - `buildCardSnapshot(playerRow)` -> normalized immutable JSON (`playerId`, `name`, `ovr`, `position`, `alternatePosition`, `eventName`, `nation`, `club`, `league`, `cardBackground`, `playerImage`, `nationFlag`, `clubFlag`, `leagueImage`, `colorRating`, `colorPosition`, `colorName`, `isUntradable`) using `normalizePlayerStableRecord`.

- [ ] **Step 1: Write failing tests in `tests/pack-opener-schema.test.mjs` and `tests/pack-opener-guest-token.test.mjs`**
  Assert:
  1. `018_pack_opener_schema.sql` contains idempotent `CREATE TABLE IF NOT EXISTS` for all 11 tables (`pack_events`, `pack_event_revisions`, `pack_event_revision_players`, `extra_time_pool_revisions`, `extra_time_pool_revision_players`, `pack_user_wallets`, `pack_user_pity`, `pack_pending_picks`, `pack_inventory_items`, `pack_pull_history`, `pack_idempotency_ledger`), `UNIQUE (event_series_key, draft_letter)`, `CHECK (prob_a_ppm + prob_b_ppm + prob_c_ppm = 1000000)`, `CHECK (vouchers_remaining >= 0 AND vouchers_remaining <= max_vouchers)`, partial unique index on `pack_pending_picks (user_id, pool_type) WHERE claimed_at IS NULL`, `request_hash`, and NO `display_odds_pct` column.
  2. `guest-token.test.mjs` (Review Focus #2): valid sign/verify round-trips; modified payload returns `null`; wrong secret returns `null`; empty/non-string/garbage token returns `null` without throwing.
  3. `computeRequestHash`: same logical payload with different key order or `itemIds` order produces identical SHA-256; different `count` or `eventId` produces different hash.

- [ ] **Step 2: Run tests to verify failure**
  Run: `node --test tests/pack-opener-schema.test.mjs tests/pack-opener-guest-token.test.mjs`
  Expected: FAIL.

- [ ] **Step 3: Author `018_pack_opener_schema.sql` and the 4 helper modules**
  Follow `scripts/db/017_oauth_auth_schema.sql` style (`CREATE EXTENSION IF NOT EXISTS pgcrypto`, `set_updated_at_timestamp()`, triggers, indexes). Use `process.env.AUTH_SECRET || process.env.AUTH_SESSION_SECRET || process.env.BLOG_SESSION_SECRET` in `guest-token.mjs` (throwing at runtime only if unconfigured in production).

- [ ] **Step 4: Run tests to verify pass**
  Run: `node --test tests/pack-opener-schema.test.mjs tests/pack-opener-guest-token.test.mjs`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add scripts/db/018_pack_opener_schema.sql src/lib/server/pack-opener/rbac.mjs src/lib/server/pack-opener/guest-token.mjs src/lib/server/pack-opener/idempotency.mjs src/lib/server/pack-opener/card-snapshot.mjs tests/pack-opener-schema.test.mjs tests/pack-opener-guest-token.test.mjs
  git commit -m "feat(pack-opener): add schema 018, api-safe rbac, signed guest receipt, and idempotency"
  ```

---

### Task 5: Source Events Loader & Transactional Pack Opener Repository

**Files:**
- Create: `src/lib/server/pack-opener/source-events.mjs`
- Create: `src/lib/server/pack-opener/repository.mjs`
- Test: `tests/pack-opener-integration.test.mjs`

**Interfaces:**
- Consumes: Task 1–4 modules, `getBlogPool`/`withBlogTransaction` from `src/lib/server/blog/db.mjs`, `getPlayerSlugResolverPool` from `src/lib/server/player-seo-contract.mjs`
- Produces from `source-events.mjs`:
  - `listSourcePlayerEvents({ query, limit = 30 })` -> `[{ event, cardCount }]` (`rank = 0`, distinct `player_id`)
  - `loadSourceEventPlayers({ event, eventSeriesKey, draftLetter })` -> `{ players, excludedEarlierCards, earlierDraftMap }` (flags `missingArtwork: !cardBackground || !playerImage || ovr <= 0`)
  - `loadTopRankedPlayers({ limit })` -> deduped `rank = 0` valid-artwork top `50` or `100` ordered by `ovr DESC, date_added DESC NULLS LAST, player_id ASC`
- Produces from `repository.mjs`:
  - Public: `listPublicPackEvents({ view })`, `getPublicPackEventBySlug(slug)`, `getActiveExtraTimePools()`
  - User (all mutating ops call `lockAndRefreshWallet(client, userId, now)` first!):
    - `getUserPackOpenerState(userId, now)`
    - `getUserPackPullHistory(userId, { limit, cursor })`
    - `openDraftPacks({ userId, eventId, count, idempotencyKey, now })`
    - `openExtraTimePick({ userId, poolType, idempotencyKey, now })`
    - `claimExtraTimePick({ userId, pendingPickId, playerId, idempotencyKey, now })`
    - `executeExchange({ userId, targetEventId, recipe, itemIds, idempotencyKey, now })`
    - `softDeleteInventoryItems({ userId, itemIds })`
    - `restoreInventoryItem({ userId, itemId })`
    - `importGuestCollection({ userId, verifiedGuestReceipt, guestItems, guestPity, now })`
  - Admin/Editor:
    - `createPackEventWithRevision({ payload, userId })`
    - `publishNewPackEventRevision({ eventId, payload, pityMigrationPolicy, userId })`
    - `setPackEventPauseState({ eventId, paused, reason, userId })`
    - `refreshExtraTimePoolRevision({ poolType, decay, userId })`
    - `listAdminPackEvents()` / `getAdminPackEvent(eventId)`

- [ ] **Step 1: Write failing integration tests in `tests/pack-opener-integration.test.mjs`**
  Gate Postgres execution behind `process.env.TEST_DATABASE_URL` (skip cleanly with explicit message if unset; NEVER point at `DATABASE_URL` prod!). Cover:
  1. Concurrent `Promise.all` two `openDraftPacks({ count: 10 })` when wallet has `10` vouchers → exactly 1 succeeds (`200`), 1 throws `INSUFFICIENT_VOUCHERS` (`409`).
  2. Reusing `idempotencyKey` with same payload returns identical cached response and charges once; reusing with different `count`/`eventId` throws `IDEMPOTENCY_KEY_REUSED` (`409`).
  3. Review Focus #3: concurrent `restoreInventoryItem` + `openDraftPacks({ count: 1 })` at `249/250` → active inventory never exceeds `250`. Passing 1 valid + 1 foreign `user_id` itemId in `softDeleteInventoryItems` or `executeExchange` rolls back everything (`404`/`400`).
  4. Review Focus #4: publishing Revision v2 with `guarantee_a = 50` and `pityMigrationPolicy = 'preserve_clamped'` clamps existing `pity_a_left = 65` down to `50`; pausing event rejects `openDraftPacks` (`409 DRAFT_PAUSED`) while `claimExtraTimePick` for an existing pending pick still succeeds.
  5. `openExtraTimePick` persists `pack_pending_picks`, rejects a second open of same `poolType` while pending, increments `top50_used_today` / `top100_used_today`, enforces daily limits (`1` / `2`), and `claimExtraTimePick` records `source_label = 'Extra Time Top 50'`.
  6. `total_duplicates_received` increments when pulling an already-pulled `player_id` even after the earlier inventory row was exchanged/deleted; `best_10x_opening_json` updates strictly when `compare10xOpenings` returns `true`.
  7. `importGuestCollection`: second call fails `409 ALREADY_MIGRATED`; respects `verifiedGuestReceipt.welcomeBonusClaimed` (no double `250`!); ignores tampered client snapshots and rebuilds from DB.

- [ ] **Step 2: Run test to verify failure**
  Run: `node --test tests/pack-opener-integration.test.mjs`
  Expected: FAIL (`ERR_MODULE_NOT_FOUND`).

- [ ] **Step 3: Implement `source-events.mjs` and `repository.mjs`**
  Use `BEGIN`/`COMMIT`/`ROLLBACK` via `withBlogTransaction`, check duplicate history via `SELECT EXISTS (SELECT 1 FROM pack_pull_history WHERE user_id = $1 AND player_id = $2)` *before* inserting new pull rows, precompute `effective_prob_a/b/c_ppm` via `solveEffectivePoolRates` on publish, and clamp `pity_a_left`/`pity_b_left` cleanly. Note: also verify `pack_events.status === 'active'`, `start_at <= NOW()`, `expires_at > NOW()` on every `open` and `exchange` target.

- [ ] **Step 4: Run test against isolated test DB (or verify syntax/import if `TEST_DATABASE_URL` unset)**
  Run: `node --test tests/pack-opener-integration.test.mjs`
  Expected: PASS on isolated test Postgres DB.

- [ ] **Step 5: Commit**
  ```bash
  git add src/lib/server/pack-opener/source-events.mjs src/lib/server/pack-opener/repository.mjs tests/pack-opener-integration.test.mjs
  git commit -m "feat(pack-opener): add source event loader and transactional repository"
  ```

---

### Task 6: Public, Authenticated User & Admin API Route Handlers

**Files:**
- Create: `app/api/pack-opener/events/route.js`
- Create: `app/api/pack-opener/events/[slug]/route.js`
- Create: `app/api/pack-opener/extra-time/route.js`
- Create: `app/api/pack-opener/guest-session/route.js`
- Create: `app/api/pack-opener/state/route.js`
- Create: `app/api/pack-opener/history/route.js`
- Create: `app/api/pack-opener/open/route.js`
- Create: `app/api/pack-opener/exchange/route.js`
- Create: `app/api/pack-opener/extra-time/open/route.js`
- Create: `app/api/pack-opener/extra-time/claim/route.js`
- Create: `app/api/pack-opener/inventory/[id]/route.js`
- Create: `app/api/pack-opener/inventory/[id]/restore/route.js`
- Create: `app/api/pack-opener/inventory/batch-delete/route.js`
- Create: `app/api/pack-opener/guest-import/route.js`
- Create: `app/api/admin/pack-opener/source-events/route.js`
- Create: `app/api/admin/pack-opener/source-events/players/route.js`
- Create: `app/api/admin/pack-opener/events/route.js`
- Create: `app/api/admin/pack-opener/events/[id]/route.js`
- Create: `app/api/admin/pack-opener/events/[id]/publish/route.js`
- Create: `app/api/admin/pack-opener/events/[id]/pause/route.js`
- Create: `app/api/admin/pack-opener/extra-time/refresh/route.js`
- Modify: `tests/pack-opener-integration.test.mjs` (add RBAC `401/403` + tampered-cookie tests)

**Interfaces:**
- Consumes: Task 4 (`rbac.mjs`, `guest-token.mjs`), Task 5 (`source-events.mjs`, `repository.mjs`), `getSessionFromRequest` from `src/lib/server/auth/session.mjs`, `revalidatePath` from `next/cache`.
- Produces: JSON REST contract defined in PRD v3.1 Section 7–8. Public `GET` routes set `Cache-Control: public, s-maxage=60, stale-while-revalidate=300` and include `serverNowUtc` + `nextGrantAtUtc`. Admin mutation routes call `revalidatePath('/tools/pack-opener')`.

- [ ] **Step 1: Add RBAC & tampered guest cookie route tests to `tests/pack-opener-integration.test.mjs`**
  Assert: unauthenticated `POST /api/admin/pack-opener/events` returns HTTP `401` JSON (NOT `307`/`500`!); `editor` calling `/pause` returns `403`; `admin` calling `/pause` returns `200`; garbage `zenith_pack_guest` cookie returns valid guest session / clean `401` on `/state` with zero uncaught errors.

- [ ] **Step 2: Run test to verify failure**
  Run: `node --test tests/pack-opener-integration.test.mjs`
  Expected: FAIL.

- [ ] **Step 3: Implement all public, user, and admin route handlers**
  Keep each handler thin: parse + validate input types, enforce auth/RBAC, extract `Idempotency-Key` header (required for `open`, `exchange`, `extra-time/open`, `extra-time/claim`), delegate to `repository.mjs`, map typed domain error `.status`/`.code` to clean JSON responses without leaking SQL stacks.

- [ ] **Step 4: Run tests to verify pass**
  Run: `node --test tests/pack-opener-integration.test.mjs`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add app/api/pack-opener app/api/admin/pack-opener tests/pack-opener-integration.test.mjs
  git commit -m "feat(pack-opener): add public, user, and rbac-protected admin api routes"
  ```

---

### Task 7: Admin CMS — "Create Event for Pack Opener", Complete Preview & Emergency Pause

**Files:**
- Create: `app/admin/pack-opener/page.js`
- Create: `app/admin/pack-opener/new/page.js`
- Create: `app/admin/pack-opener/[id]/page.js`
- Create: `app/components/admin/pack-opener/PackOpenerAdminList.client.js`
- Create: `app/components/admin/pack-opener/CreateEventWizard.client.js`
- Create: `app/components/admin/pack-opener/PackOpenerAdmin.module.css`
- Modify: `app/components/admin/AdminSidebar.js:4-20`

**Interfaces:**
- Consumes: `/api/admin/pack-opener/**` routes, `AdminShell.js`, `requireBlogSessionUser` (page-level server components only, matching `app/admin/top-10/page.js`), `isBlogAdmin` (controls visibility of Emergency Pause button).
- Produces:
  - List view showing status (`draft`, `upcoming`, `active`, `paused`, `archived`), `Draft A/B/C/D`, Start/End dates, exact Pool A/B/C counts, `Refresh Top 50 Pool` & `Refresh Top 100 Pool` buttons, and **`admin`-only `Pause` / `Resume`** modal with reason input.
  - **`Create Event for Pack Opener`** wizard:
    - Field 1: `"Enter the name of New Event for Pack Opener"`
    - Field 2: Searchable existing `player_stats.event` combobox showing `rank = 0` card counts
    - Field 3: `Draft A` / `Draft B` / `Draft C` / `Draft D` / `Special` selector (auto-excludes players published in earlier drafts of same series, with `[Show excluded]` toggle)
    - Pool assignment (`A`/`B`/`C`) with OVR cutoff auto-bucketing, `Max OVR` toggle, OVR-exponential `decay` slider, manual weight override
    - Inline **duplicate-card warnings** (`inPoolDuplicates`, `crossPoolDuplicates`, `earlierDraftDuplicates`)
    - **Complete pre-publish preview** (all players, exact pool counts, Base % + Estimated Long-Run % per pool/OVR/player, start/end dates, neutral source badge) before **`Publish Revision v1`** (or **`Publish Revision v2`** on edit with pity migration choice `preserve_clamped` vs `reset_to_new_guarantee`).

- [ ] **Step 1: Add `Pack Opener` link to `app/components/admin/AdminSidebar.js`**
  Add `{ href: '/admin/pack-opener', label: 'Pack Opener', countKey: 'packEventsTotal', exact: false }` to `NAV_ITEMS` (following `Top 10 Rankings` / `Squad Themes` pattern).

- [ ] **Step 2: Create admin server pages & client wizard/list components**
  Reuse `AdminShell` styling; show `Pause` / `Resume` only when `userRole === 'admin'`; enforce blocking submit disable when `hasBlockingError === true` or any pool is empty or `probA + probB + probC !== 100%`.

- [ ] **Step 3: Verify lint & manual smoke check**
  Run: `npm run lint`
  Expected: Zero ESLint errors in new admin files.

- [ ] **Step 4: Commit**
  ```bash
  git add app/admin/pack-opener app/components/admin/pack-opener app/components/admin/AdminSidebar.js
  git commit -m "feat(pack-opener): add admin cms event creator, preview, and emergency pause"
  ```

---

## Stage 3: Audio, Opening Experience & Core Shell

### Task 8: Audio Assets, Audio Manager & Guest Local Store Adapter

**Files:**
- Copy into `public/assets/audio/pack-opener/`: `pack-white-flash.m4a`, `cardpool-book-rare.m4a`, `normal-card-reveal.m4a`, `menu-click.m4a` (from `C:\Users\BLANK\Downloads\draft-opener-sounds\`)
- Create: `app/components/pack-opener/audio.js`
- Create: `app/components/pack-opener/guest-store.js`
- Create: `app/components/pack-opener/api-client.js`
- Test: `tests/pack-opener-audio.test.mjs`

**Interfaces:**
- Produces from `audio.js`:
  - `PACK_AUDIO_PATHS` mapping keys `'whiteFlash' | 'poolA' | 'normalReveal' | 'menuClick'`
  - `createPackAudioManager({ AudioCtor, storage, nowFn })` -> `{ unlock(), play(key, { volume? }), stopAll(), isMuted(), setMuted(bool) }`
    - `menuClick` throttled `>= 60ms`, default volume `0.4`.
    - Silently catches `play()` autoplay promise rejections (Review Focus #5).
    - `stopAll()` pauses and resets `currentTime = 0` immediately on `Skip`.
- Produces from `guest-store.js`:
  - `loadGuestState(now)`, `saveGuestState(state)`, `guestOpenDraftPacks(...)`, `guestOpenExtraTimePick(...)`, `guestClaimExtraTimePick(...)`, `guestExecuteExchange(...)`, `guestDeleteInventory(...)`, `guestRestoreInventory(...)` — delegates directly to `src/lib/pack-opener/engine.mjs`, `wallet.mjs`, `exchange.mjs` so guest rules are 100% identical to server rules.
- Produces from `api-client.js`:
  - Fetch helpers sending `Idempotency-Key` on mutations and normalizing `{ ok, status, code, data, error }`.

- [ ] **Step 1: Write failing tests in `tests/pack-opener-audio.test.mjs`**
  Assert:
  1. `menuClick` called twice within `30ms` invokes `play()` once; called `70ms` apart invokes twice.
  2. `stopAll()` pauses active audio and resets `currentTime = 0`.
  3. Rejected `audio.play()` promise resolves silently with zero unhandled rejection.
  4. `setMuted(true)` blocks all future `play()` calls and persists in storage.

- [ ] **Step 2: Run test to verify failure**
  Run: `node --test tests/pack-opener-audio.test.mjs`
  Expected: FAIL.

- [ ] **Step 3: Copy the 4 `.m4a` files and implement `audio.js`, `guest-store.js`, `api-client.js`**
  Copy verified audio files from `C:\Users\BLANK\Downloads\draft-opener-sounds\` to `public/assets/audio/pack-opener/`. Verify all 4 files exist and match exact source sizes (`179554`, `48742`, `57684`, `15789` bytes).

- [ ] **Step 4: Run test to verify pass**
  Run: `node --test tests/pack-opener-audio.test.mjs`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add public/assets/audio/pack-opener app/components/pack-opener/audio.js app/components/pack-opener/guest-store.js app/components/pack-opener/api-client.js tests/pack-opener-audio.test.mjs
  git commit -m "feat(pack-opener): bundle sounds, add audio manager, guest store, and api client"
  ```

---

### Task 9: `/tools/pack-opener` Route, 4-Tab Shell, Persistent HUD & Drafts Tab

**Files:**
- Create: `app/tools/pack-opener/page.js`
- Create: `app/components/pack-opener/PackOpenerApp.client.js`
- Create: `app/components/pack-opener/PackOpenerHud.client.js`
- Create: `app/components/pack-opener/DraftsTab.client.js`
- Create: `app/components/pack-opener/PackOpener.module.css`
- Modify: `app/tools/page.js` (add link card for `/tools/pack-opener` if hub lists static entries, or note inside `ToolsInteractions` — check line count cleanly before editing).

**Interfaces:**
- Consumes: `SiteChrome`, `resolvePageSeo`, `getPageH1Override`, `PageSeoH1`, `getPageCustomJsonLd`, `PageSeoCustomJsonLd`, `listPublicPackEvents`, `getActiveExtraTimePools`, `MarketRefreshTimer.client.js` countdown pattern, `audio.js`, `guest-store.js`, `api-client.js`.
- Produces:
  - Dedicated SSR route `/tools/pack-opener` with canonical metadata, `BreadcrumbList` JSON-LD, fan-made disclaimer, and SSR FAQ accordion (no `FAQPage` rich-result targeting).
  - Persistent HUD: `<balance>/650`, **`Next +70 in HH:MM:SS · <Mon DD, 00:00 UTC>`** (or `Wallet full (650/650)` copy), `<owned>/250` Collection pill, working `(i)` popovers, `Sound` / `Animations` / `Haptics` toggles.
  - 4-tab navigation (`Drafts`, `Extra Time`, `My Collection`, `Luck Stats`) — desktop top tabs, mobile sticky bottom bar (`390x844`).
  - `DraftsTab`: `Latest` / `Upcoming` / `Old` tabs, Start/End dates, exact Pool A/B/C player counts, neutral source badge, paused banner (`"Temporarily paused by admins — your pity progress is safe."`), 3-card hero carousel, `Rewards` & dual-odds `Probability` tabs (Base % vs Estimated Long-Run % side-by-side!), `Open ×1` (`1`) / `Open ×10` (`10`) buttons with cap/voucher/paused disabled states.

- [ ] **Step 1: Build `app/tools/pack-opener/page.js` and HUD/Drafts components**
  Default `animations` to `false` when `window.matchMedia('(prefers-reduced-motion: reduce)').matches` is true. Guard UTC clock hydration cleanly (init in `useEffect` matching `MarketRefreshTimer.client.js`). Never render fixed/tall top ad slots.

- [ ] **Step 2: Verify lint & SSR compile**
  Run: `npm run lint`
  Expected: Zero ESLint errors in new files.

- [ ] **Step 3: Commit**
  ```bash
  git add app/tools/pack-opener app/components/pack-opener/PackOpenerApp.client.js app/components/pack-opener/PackOpenerHud.client.js app/components/pack-opener/DraftsTab.client.js app/components/pack-opener/PackOpener.module.css
  git commit -m "feat(pack-opener): add /tools/pack-opener route, 4-tab shell, hud, and drafts tab"
  ```

---

### Task 10: Tiered Pack Reveal Modal & Extra Time (`Top 50` / `Top 100`) Tab

**Files:**
- Create: `app/components/pack-opener/PackRevealModal.client.js`
- Create: `app/components/pack-opener/ExtraTimeTab.client.js`
- Modify: `app/components/pack-opener/PackOpenerApp.client.js` (wire reveal & Extra Time modals)

**Interfaces:**
- Consumes: `selectWalkoutCard` (`engine.mjs`), `audio.js` (`poolA`, `normalReveal`, `whiteFlash`, `stopAll`), `PlayerPreviewMiniPlayerCard.js` artwork conventions, `CardActionLinks.js` (can stub/wire in Task 12 — define prop `renderCardActions(card)`).
- Produces:
  - `PackRevealModal`: sealed-pack tap-to-open; plays **only once for highest-OVR card** (`FW>DEF>MID>GK`); rarity-tiered experience:
    - Pool C → Normal reveal (~0.6s) + `normalReveal`
    - Pool B → Enhanced flare reveal (~1.6s) + `normalReveal`
    - Pool A → Premium walkout (~3.5s: Nation Flag → Position → Club Crest → Hero Slam) + `poolA`
    - `Skip` stops audio (`stopAll()`) and jumps to `Draft rewards` grid sorted highest OVR down; `Animations OFF` skips motion cleanly; `Escape` closes summary; focus trap inside modal.
  - `ExtraTimeTab`: hero cards for **Top 50** (`240` vouchers, `1/1 left today`) & **Top 100** (`120` vouchers, `2/2 left today`), exact pool odds preview modal (derived from `weight_ppm`), white-flash burst (`whiteFlash` audio) → 4 interactive flip-to-choose cards → `Confirm Pick` → celebration modal. Resumes unclaimed `pack_pending_picks` automatically on mount! Also hosts the `Exchange` sub-section slot (wired in Task 11).

- [ ] **Step 1: Implement `PackRevealModal.client.js` and `ExtraTimeTab.client.js`**
  Ensure network failures reset loading flags immediately (Review Focus #5) and preserve the same `Idempotency-Key` for safe retry.

- [ ] **Step 2: Run lint**
  Run: `npm run lint`
  Expected: Zero ESLint errors.

- [ ] **Step 3: Commit**
  ```bash
  git add app/components/pack-opener/PackRevealModal.client.js app/components/pack-opener/ExtraTimeTab.client.js app/components/pack-opener/PackOpenerApp.client.js
  git commit -m "feat(pack-opener): add tiered walkout modal and extra time top 50/100 picks"
  ```

---

## Stage 4: My Collection & Cross-Event Exchanges

### Task 11: My Collection (Duplicates, Source Labels, Recently Acquired, Undo), Exchanges & Guest Import Banner

**Files:**
- Create: `app/components/pack-opener/CollectionTab.client.js`
- Create: `app/components/pack-opener/ExchangePanel.client.js`
- Create: `app/components/pack-opener/GuestImportBanner.client.js`
- Modify: `app/components/pack-opener/PackOpenerApp.client.js`
- Modify: `app/components/pack-opener/ExtraTimeTab.client.js` (mount `ExchangePanel`)

**Interfaces:**
- Consumes: `EXCHANGE_RECIPES`, `isFodderEligible`, `autoSelectLowestFodder` (`exchange.mjs`), `formatCardSourceLabel` (`constants.mjs`), `api-client.js`, `guest-store.js`.
- Produces:
  - `CollectionTab`: Collection icon header (`<owned>/250`), **`Recently acquired`** default/quick sort with relative timestamps, exact **Card Source badge** on every card (`Shapeshifters Draft A`, `Extra Time Top 50`, `Exchange · Max OVR`, etc.), search/filter (`Event`, `Source`, `Pool`, `Position`, `OVR`, `Tradable`, `Duplicates only`), duplicate count badges (`×N`), **multi-select duplicate management** (`Select extra copies (keep 1)`, batch `Remove` with verified 10s `Undo` toast, `Send to Exchange` handoff).
  - `ExchangePanel`: `REWARD EVENT` dropdown (active non-paused events only; disables `Max OVR` if target lacks `is_max_ovr` cards), 3 recipes (`Pool B`, `Pool A`, `Max OVR` with **two separate labeled slot groups**: `Pool A (0/2)` and `Pool B (0/5)`), `Auto-fill lowest OVR`, **confirmation modal** for `Pool A` and `Max OVR`, triggers reveal modal on completion (`0` vouchers, `0` pity change).
  - `GuestImportBanner`: one-time prompt on OAuth login if guest has local items & server `guestMigratedAt === null` & `totalPulls === 0` (`"Import your guest collection? Up to 250 cards. Welcome bonus applies once."`).

- [ ] **Step 1: Implement `CollectionTab.client.js`, `ExchangePanel.client.js`, and `GuestImportBanner.client.js`**
  Verify `Undo` toast actually restores the removed card(s) via `/restore` and surfaces clear error toast if `UNDO_EXPIRED` (`409`) or `INVENTORY_FULL` (`409`).

- [ ] **Step 2: Run lint**
  Run: `npm run lint`
  Expected: Zero ESLint errors.

- [ ] **Step 3: Commit**
  ```bash
  git add app/components/pack-opener/CollectionTab.client.js app/components/pack-opener/ExchangePanel.client.js app/components/pack-opener/GuestImportBanner.client.js app/components/pack-opener/PackOpenerApp.client.js app/components/pack-opener/ExtraTimeTab.client.js
  git commit -m "feat(pack-opener): add my collection, duplicate management, exchanges, and guest import"
  ```

---

## Stage 5: Differentiation (Luck Stats, Ecosystem Links & Shareable Showcase)

### Task 12: Luck Stats Tab, ZenithFCM Ecosystem Links & Shareable PNG Pull Card

**Files:**
- Create: `app/components/pack-opener/LuckStatsTab.client.js`
- Create: `app/components/pack-opener/CardActionLinks.js`
- Create: `app/components/pack-opener/SharePullModal.client.js`
- Modify: `app/components/pack-opener/PackOpenerApp.client.js`, `PackRevealModal.client.js`, `CollectionTab.client.js`

**Interfaces:**
- Consumes: `buildPlayerPath` (`src/lib/player-slug.mjs`), `html2canvas` (existing dep), `/api/pack-opener/history`.
- Produces:
  - `LuckStatsTab`: displays ALL required metrics — Lifetime packs opened, **Total vouchers spent**, **Total Extra Time Top 50 openings**, **Total Extra Time Top 100 openings**, Pool A/B/C hits, Average pulls before Pool A, **Highest OVR ever obtained**, **Rarest card ever obtained** (base + effective odds), **Best `10x` opening** (renders all 10 cards + event + date), **Total duplicate cards received**, plus paginated Pull History retaining original revision odds.
  - `CardActionLinks`: 1-click links/actions for any card — **View Profile (`/player/[slug]`)**, **Compare (`/tools/player-compare`)**, **Add to Watchlist (`/tools/watchlist`)**, **Test in Squad Builder (`/tools/squad-builder`)** (inspect exact `watchlist` / `squad_builder_pending_pick` storage contract in `ToolsInteractions.client.js` before writing the handoff key!).
  - `SharePullModal`: renders styled ZenithFCM pull showcase card off-screen/preview, exports PNG via `html2canvas` (matching `SquadExportCapture.client.js` CORS/fallback handling), one-tap actions: **Download PNG**, **Copy Image / Link (Discord)**, **Telegram**, **WhatsApp**, **X**.

- [ ] **Step 1: Read watchlist & squad builder handoff formats**
  Inspect `app/components/WatchlistView.js` / `ToolsInteractions.client.js` around `SQUAD_BUILDER_PENDING_PICK_KEY` so every 1-click ecosystem action works seamlessly without inventing incompatible storage shapes.

- [ ] **Step 2: Implement `LuckStatsTab.client.js`, `CardActionLinks.js`, and `SharePullModal.client.js`**

- [ ] **Step 3: Run lint**
  Run: `npm run lint`
  Expected: Zero ESLint errors.

- [ ] **Step 4: Commit**
  ```bash
  git add app/components/pack-opener/LuckStatsTab.client.js app/components/pack-opener/CardActionLinks.js app/components/pack-opener/SharePullModal.client.js app/components/pack-opener/PackOpenerApp.client.js app/components/pack-opener/PackRevealModal.client.js app/components/pack-opener/CollectionTab.client.js
  git commit -m "feat(pack-opener): add luck stats, ecosystem links, and shareable pull png"
  ```

---

## Stage 6: Launch Quality Gates

### Task 13: Playwright E2E, Mobile/Desktop Visual, Accessibility, CWV & SEO Verification

**Files:**
- Create: `tests/e2e/pack-opener.test.mjs`

- [ ] **Step 1: Write Playwright E2E suite in `tests/e2e/pack-opener.test.mjs`**
  Cover against local `npm run dev` (with seeded test data or guest mode):
  1. Desktop (`1280x800`) + Mobile (`390x844`) layout: no horizontal overflow, sticky bottom tab bar on mobile, unobstructed workspace (`CLS < 0.1` check via PerformanceObserver).
  2. Welcome balance `250/650`, live `Next +70 in` UTC countdown present, `(i)` popover opens & closes on click/`Escape`.
  3. `Drafts` tab: start/end dates & exact pool counts visible; `Open ×1` and `Open ×10` work; `Skip` jumps immediately to highest-OVR-first summary; `prefers-reduced-motion: reduce` defaults Animations to `OFF`.
  4. `Extra Time`: Top 50 (`240`) deducts to `10/650`, shows 4 unique cards, survives `page.reload()` showing the exact same 4 cards, claiming 1 adds `Extra Time Top 50` card to `My Collection`.
  5. `My Collection`: Recently acquired ordering, card source badge, duplicate count, `Remove` + `Undo` within 10s visibly restores card (`1/250 -> 0/250 -> 1/250`).
  6. `Exchange`: `Max OVR` shows two distinct slot groups (`Pool A` + `Pool B`); `Pool A`/`Max OVR` show confirmation dialog.
  7. `Luck Stats`: displays all metrics (`Total vouchers spent`, `Top 50`, `Top 100`, `Highest OVR`, `Rarest card`, `Best 10x opening`, `Total duplicate cards received`).
  8. SEO checks: canonical `/tools/pack-opener`, single `h1`, `BreadcrumbList` JSON-LD valid, zero `EA-Verified` text anywhere, fan-made disclaimer visible.

- [ ] **Step 2: Run E2E suite**
  Run: `node --test tests/e2e/pack-opener.test.mjs`
  Expected: PASS.

- [ ] **Step 3: Run SEO skill check on `/tools/pack-opener` metadata & schema**
  Verify per `GEMINI.md` SEO rule (`c:\project-files\Zenith-app-Max\.agents\skills\seo\SKILL.md`).

- [ ] **Step 4: Commit**
  ```bash
  git add tests/e2e/pack-opener.test.mjs
  git commit -m "test(pack-opener): add playwright e2e, mobile, a11y, and seo verification"
  ```

---

### Task 14: Final Quality Gates, Scoped Build & Prod-Migration Handoff

- [ ] **Step 1: Run all pack-opener unit/integration tests + lint**
  Run: `node --test tests/pack-opener-*.test.mjs; npm run lint`
  Expected: All unit tests pass, zero lint errors.

- [ ] **Step 2: Run scoped production build**
  Run: `$env:TOP_PLAYERS_PRERENDER_LIMIT="10"; npm run build`
  Expected: Build exits `0` with `/tools/pack-opener` and `/admin/pack-opener` compiled cleanly.

- [ ] **Step 3: Final diff & security review**
  Run: `git status --short; git diff --stat`
  Verify: zero secrets/env files staged, zero unintended edits to `/legacy` or generated files, zero `requireBlogSessionUser()` calls inside `app/api/admin/pack-opener/**`, and document exact `scripts/db/018_pack_opener_schema.sql` command for owner-approved production rollout (do NOT execute on prod automatically!).
