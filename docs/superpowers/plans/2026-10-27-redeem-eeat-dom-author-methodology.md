# Visible Author Byline & Testing Methodology Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the E-E-A-T Schema-vs-DOM gap and provide visible proof of testing on all FC Mobile redeem code pages by adding a visible Author/Reviewer Byline (ASTA & ZenithFCM Editorial Team) and a "How We Test & Verify Codes" Methodology statement styled within Zenith's UI/UX and localized across all 4 target routes (EN, ES, TH, AR).

**Architecture:** 
1. Extend `src/lib/server/redeem-codes/redeem-ui-i18n.mjs` with localized author bylines, reviewer labels, and testing methodology statements for `en`, `es`, `th`, and `ar`.
2. Update `app/components/redeem/RedeemCodeHubPage.js` to render:
   - A visible Author/Reviewer trust byline in `<header className={styles.header}>` that mirrors `CollectionPage` schema (`author: ASTA, Lead FC Mobile Analyst`, `reviewedBy: ZenithFCM Editorial Team` linking to `/about-us`).
   - A dedicated Testing Methodology callout card (`methodologyCard`) above the active codes section outlining real-device in-game testing, EA livestream monitoring, and community-backed archival.
3. Add sleek, theme-aligned styling in `app/components/redeem/RedeemCodeHubPage.module.css` conforming to Zenith's dark palette, `#00c2a8` accents, and RTL support.

**Tech Stack:** Next.js 14 App Router, React 18, CSS Modules, Node.js test runner (`node:test`, `node:assert/strict`).

---

## Task 1: Add Unit Tests for Visible E-E-A-T Byline and Methodology

**Files:**
- Create: `tests/redeem-eeat-dom.test.mjs`

- [ ] **Step 1: Write the test verifying i18n copy and DOM rendering requirements**
- [ ] **Step 2: Run test to verify it fails initially**
- [ ] **Step 3: Commit test file**

---

## Task 2: Extend i18n Dictionaries with Author Byline and Testing Methodology Copy

**Files:**
- Modify: `src/lib/server/redeem-codes/redeem-ui-i18n.mjs`

- [ ] **Step 1: Add author, reviewer, role, and testing methodology translations for EN, ES, TH, AR**
- [ ] **Step 2: Run `tests/redeem-eeat-dom.test.mjs` to verify i18n assertions pass**

---

## Task 3: Implement Visible Author Byline & Testing Methodology in `RedeemCodeHubPage`

**Files:**
- Modify: `app/components/redeem/RedeemCodeHubPage.js`
- Modify: `app/components/redeem/RedeemCodeHubPage.module.css`

- [ ] **Step 1: Render Author Byline (ASTA + ZenithFCM Editorial Team) in page header**
- [ ] **Step 2: Render Testing Methodology callout above active codes section**
- [ ] **Step 3: Add CSS module classes (`bylineRow`, `authorCard`, `reviewerCard`, `methodologyCard`, etc.) with responsive & RTL rules**
- [ ] **Step 4: Run `tests/redeem-eeat-dom.test.mjs` to verify DOM assertions pass**

---

## Task 4: Full Verification and Quality Gates

**Files:**
- Test: `tests/redeem-eeat-dom.test.mjs`
- Test: `tests/redeem-schema.test.mjs`
- Lint: `npm run lint`
- Live Analysis: Run `eeat_signal_checker.py` against local/rendered output to verify E-E-A-T score improvement

- [ ] **Step 1: Run all targeted tests**
- [ ] **Step 2: Run `npm run lint`**
- [ ] **Step 3: Verify no visual or layout regressions**
