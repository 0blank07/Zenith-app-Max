# ZenithFCM — High-Scale FC Mobile Platform & Data Engine

[![CI / Quality Gates](https://github.com/zenithfcm/zenith-app/actions/workflows/ci.yml/badge.svg)](#)
[![Next.js 14](https://img.shields.io/badge/Next.js-14%20(App%20Router)-black?style=for-the-badge&logo=next.js)](https://nextjs.org/)
[![Node.js](https://img.shields.io/badge/Node.js-20.x-green?style=for-the-badge&logo=node.js)](https://nodejs.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15+-blue?style=for-the-badge&logo=postgresql)](https://www.postgresql.org/)
[![Automated Tests](https://img.shields.io/badge/Tests-212%20Passing-success?style=for-the-badge)](#-automated-testing--adversarial-security-suite)

**[ZenithFCM](https://zenithfcm.com)** is a high-performance web platform and distributed data engine for EA Sports FC Mobile enthusiasts. Engineered for sub-100ms response times and high availability, it powers real-time player scouting, squad chemistry calculations, redeem code telemetry, and live market tracking across a catalog of 10,000+ players.

---

## 🏛️ System Architecture

```mermaid
flowchart TD
    Client["Client / Mobile Web App"]
    CDN["Edge Caching & CDN Layer (Cloudflare)"]

    subgraph AppRouter["Next.js 14 Server Runtime"]
        SSR["App Router Server Components"]
        ISR["Incremental Static Regeneration (ISR Engine)"]
        API["REST API Route Handlers (/api/*)"]
        Middleware["Edge Auth & Admin Gate Middleware"]
    end

    subgraph CoreBackend["Backend Domain & Data Layer"]
        AuthEngine["OAuth 2.0 PKCE & Crypto Engine"]
        PoolManager["PostgreSQL Connection Pooler (pg.Pool)"]
        MarketEngine["Market Snapshot Ingestion & Time-Series Aggregator"]
        RevalidationBus["On-Demand Cache Invalidation Pipeline"]
    end

    subgraph DataStorage["Persistence & External Services"]
        PG[(PostgreSQL Primary Database)]
        Supabase[(Supabase Market Data Store)]
        OAuthProviders["OAuth 2.0 Identity Providers (Google / Discord / Facebook)"]
    end

    Client --> CDN
    CDN --> Middleware
    Middleware --> SSR
    Middleware --> API
    SSR --> CoreBackend
    API --> CoreBackend
    ISR --> CoreBackend
    AuthEngine <--> OAuthProviders
    PoolManager <--> PG
    MarketEngine <--> Supabase
    RevalidationBus --> CDN
```

---

## 🚀 Key Backend Engineering Highlights

### 1. Cryptographic Security & Custom OAuth 2.0 Engine
* **RFC 7636 PKCE Implementation:** S256 code challenge and high-entropy `code_verifier` validation across OAuth providers (Google, Discord, Facebook) protecting against authorization code interception.
* **Timing-Safe State Verification:** Signed HMAC-SHA256 OAuth state tokens verified using `crypto.timingSafeEqual` to eliminate timing-attack vulnerabilities.
* **Account Collision & Sole-Provider Lockout Prevention:** Atomic transactions prevent account hijacking and ensure users cannot unlink their sole authentication method without a verified fallback credential.
* **Open-Redirect Hardening:** Multi-layer URI normalization rejecting protocol-relative URLs, CRLF injection, and arbitrary scheme execution.

### 2. Relational Database Architecture & Migration Engine
* **Structured Migration Pipeline:** 17 sequential SQL migrations located in `scripts/db/` with automated down/rollback scripts.
* **Connection Pool Lifecycle:** Robust pooling using `pg.Pool` with connection timeouts (`idleTimeoutMs`, `connectionTimeoutMs`), max connection limits, and application-level session tracking.
* **Transactional Invariants:** Explicit `withBlogTransaction` wrapper ensuring automatic rollback handling and diagnostic capture on SQL execution errors.

### 3. Scalable Caching & Hybrid ISR Delivery
* **Build-Time Prerendering:** Pre-renders 10,000 top player records statically during build phase (`src/data/top-players.json`) to achieve near-zero TTFB on search engine crawls.
* **Incremental Static Regeneration:** On-demand cache invalidation via secure `/api/revalidate` webhook triggers updating static routes dynamically when market or redeem code data refreshes.
* **In-Memory Micro-Caching:** Player trait resolution and attribute calculation pipelines are cached in-process to reduce database load.

---

## 🧪 Automated Testing & Adversarial Security Suite

The project includes an automated test suite executed via the native Node.js test runner (`node:test`, `node:assert/strict`):

* **212 automated tests** passing in under 4 seconds.
* **Adversarial Security Tests:** Token bit-flipping, session tampering, state token expiration boundaries, open-redirect fuzzing, and sole-provider lockout verification.
* **Integration Tests:** OAuth callback lifecycle, database transaction rollbacks, vote throttling, and sitemap generation.

To run the complete test suite:
```bash
npm test
```

---

## 📡 REST API Specifications

| Method | Endpoint | Description | Auth Required |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/auth/[provider]/login` | Initiates PKCE-secured OAuth flow with signed state cookie | No |
| `GET` | `/api/auth/[provider]/callback` | Exchanges code for tokens, verifies state, establishes session | No |
| `GET` | `/api/auth/me` | Retrieves authenticated user context and linked identity providers | Optional |
| `POST` | `/api/auth/logout` | Revokes server session and purges authenticated session cookies | Yes |
| `POST` | `/api/auth/unlink` | Safely unlinks a secondary OAuth provider from an account | Yes |
| `GET` | `/api/player-price?id={id}&rank={rank}` | Returns current market price snapshot for a player rank | No |
| `GET` | `/api/player-price-history?id={id}&rank={rank}` | Retrieves 30-day time-series market pricing data | No |
| `POST` | `/api/redeem-codes/vote` | Submits community code verification vote with fingerprinting | Yes |
| `POST` | `/api/revalidate` | On-demand ISR revalidation trigger (protected via HMAC secret) | Admin / Secret |

---

## 💻 Tech Stack

* **Runtime:** Node.js 20.x
* **Framework:** Next.js 14 (App Router)
* **Primary Database:** PostgreSQL 15+ (relational data, migrations, sessions, votes)
* **Market Data:** Supabase / Postgres (time-series price snapshots)
* **Testing:** Native Node.js Test Runner (`node:test`), Playwright
* **CI/CD:** GitHub Actions (Lint, Typecheck, Automated Tests)
* **Image Processing:** Sharp
* **Charts & Analytics:** Chart.js

---

## 🏁 Local Development & Setup

### 1. Prerequisites
* **Node.js:** v18.17.0 or higher (v20.x recommended)
* **npm:** v9.x or higher
* **PostgreSQL:** Local instance or Docker container

### 2. Clone & Install
```bash
git clone https://github.com/zenithfcm/zenith-app.git
cd zenith-app
npm install
```

### 3. Environment Configuration
Copy `.env.example` to `.env.local` and configure your local PostgreSQL connection and auth secrets:
```bash
cp .env.example .env.local
```
Key variables:
* `DATABASE_URL`: PostgreSQL connection string (e.g. `postgresql://user:pass@localhost:5432/zenith_data`)
* `AUTH_SECRET`: 32+ character high-entropy secret for HMAC-SHA256 session signatures.

### 4. Database Migrations
Run the automated migration runner:
```bash
npm run db:migrate:blog
```

### 5. Run Quality Gates & Tests
```bash
npm test
npm run lint
```

### 6. Start Development Server
```bash
npm run dev
```
Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## 🖼️ Application Overview

<div align="center">
  <br />
  <img src="docs/images/squad-mobile-final.png" alt="ZenithFCM Squad Builder Mobile" width="800" />
  <p><em>Squad Builder with real-time chemistry and formation calculation engine.</em></p>
  <br />
  <img src="docs/images/squad-rank-pitch-final.png" alt="ZenithFCM Squad Pitch View" width="800" />
  <p><em>Pitch visualization with rank and training simulations.</em></p>
  <br />
  <img src="docs/images/compare-mobile-after-fix.png" alt="ZenithFCM Player Comparison" width="800" />
  <p><em>Side-by-side player attribute comparison engine.</em></p>
  <br />
  <img src="docs/images/watchlist-mobile-final.png" alt="ZenithFCM Watchlist Center" width="800" />
  <p><em>Market tracker and player watchlist system.</em></p>
</div>

---

## 📄 License & Community
Built for the FC Mobile competitive gaming community. ZenithFCM is an independent platform and is not affiliated with or endorsed by Electronic Arts Inc.
