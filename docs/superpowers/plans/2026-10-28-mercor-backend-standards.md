# Mercor Backend Standards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Clean up security vulnerabilities, eliminate repository clutter, add standard testing and CI/CD pipelines, and reframe the project README into a senior-level backend system architecture showcase for Mercor vetting.

**Architecture:** Maintain existing Next.js App Router and server module runtime untouched. Clean git-tracked files, relocate documentation assets to `docs/images/`, standardize test execution via `npm test`, add GitHub Actions CI workflow, and update the engineering presentation.

**Tech Stack:** Next.js 14, Node.js Test Runner, PostgreSQL, GitHub Actions.

---

### Task 1: Security Scrub & Leaked Credential Removal
- [ ] Remove `test-db.js`, `api.py.txt`, and `start_postgres_mcp.bat` containing hardcoded database credentials.
- [ ] Verify `git status` reflects removal without affecting application dependencies.

### Task 2: Root Directory Cleanup & Screenshot Relocation
- [ ] Create `docs/images/` directory.
- [ ] Relocate root screenshot PNGs (`squad-mobile-final.png`, `squad-rank-pitch-final.png`, `compare-mobile-after-fix.png`, `watchlist-mobile-final.png`, etc.) into `docs/images/`.
- [ ] Remove dead scratch and debug files (`fix_eusebio.js`, `test_slug.mjs`, `ui-console-errors.txt`, `watchlist-view-snippet.html`, `test-results/.last-run.json`).
- [ ] Remove internal prompt notes (`prompt.md`, `instructions.md`, `ACTION-PLAN.md`, `FULL-AUDIT-REPORT.md`).

### Task 3: Standardize `package.json` Test Scripts
- [ ] Add `"test": "node --test tests/*.test.mjs"` to `package.json`.
- [ ] Execute `npm test` to verify all 212 tests run and pass cleanly.

### Task 4: Add GitHub Actions CI Workflow
- [ ] Create `.github/workflows/ci.yml`.
- [ ] Configure CI to run on `push` and `pull_request` targeting `main`.
- [ ] Include automated linting and test suite execution.

### Task 5: Rewrite `README.md` as Backend Architecture Showcase
- [ ] Structure README with system architecture (Mermaid flowchart), security protocols (RFC 7636 PKCE OAuth, constant-time verification), PostgreSQL database & migration engine, and test coverage metrics.
- [ ] Update all image links to point to `docs/images/`.
- [ ] Add clear Local Development & Testing instructions.

### Task 6: Comprehensive Verification & Quality Gates
- [ ] Run `npm test` and verify 212/212 pass.
- [ ] Run `npm run lint` and verify no errors.
- [ ] Verify `git status` is clean and structured.
