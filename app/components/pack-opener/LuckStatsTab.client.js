'use client';

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { formatCardSourceLabel } from '../../../src/lib/pack-opener/constants.mjs';
import { AuthContext } from '../auth/AuthContext.client';
import { fetchPackPullHistory } from './api-client';
import {
  formatOddsCombined,
  formatOddsOneIn,
  normalizeCardData
} from './CardActionLinks';
import { PackCardArt } from './PackCardArt';
import styles from './PackOpener.module.css';

const HISTORY_PAGE_SIZE = 25;
const UTC_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatUtcDateTime(isoString, includeTime = true) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '—';
  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = UTC_MONTHS[date.getUTCMonth()];
  const year = date.getUTCFullYear();
  if (!includeTime) return `${month} ${day}, ${year}`;
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  return `${month} ${day}, ${year} · ${hh}:${mm} UTC`;
}

function getPoolDisplay(pool) {
  const normalized = String(pool || '').toUpperCase();
  if (normalized === 'MAX') return { label: 'Max OVR', className: styles.poolBadgeA };
  if (normalized === 'A') return { label: 'Pool A', className: styles.poolBadgeA };
  if (normalized === 'B') return { label: 'Pool B', className: styles.poolBadgeB };
  if (normalized === 'ET') return { label: 'Extra Time', className: styles.poolBadgeET };
  return { label: 'Pool C', className: styles.poolBadgeC };
}

function formatTriggerBadge(triggerReason) {
  if (triggerReason === 'pity_a') return 'Pity A';
  if (triggerReason === 'pity_b') return 'Pity B';
  if (triggerReason === 'extra_time_pick') return 'Pick';
  if (triggerReason === 'exchange') return 'Exchange';
  return '';
}

function computeAvgPullsToA(stats) {
  const cycles = Number(stats?.aCyclesCompleted) || 0;
  if (cycles <= 0) {
    if (Number.isFinite(stats?.avgPullsToA) && stats.avgPullsToA > 0) {
      return { value: stats.avgPullsToA.toFixed(1).replace(/\.0$/, ''), sub: 'Avg per Pool A cycle' };
    }
    return { value: '—', sub: 'Hit Pool A to measure' };
  }
  const direct = stats?.avgPullsToA;
  const avg = Number.isFinite(direct) && direct > 0
    ? direct
    : (Number(stats?.sumPullsToA) || 0) / cycles;
  return {
    value: avg > 0 ? avg.toFixed(1).replace(/\.0$/, '') : '—',
    sub: `Across ${cycles} Pool A cycle${cycles === 1 ? '' : 's'}`
  };
}

function shortRevisionId(id) {
  const text = String(id || '').trim();
  if (!text) return '';
  if (text.length <= 12) return text;
  return `${text.slice(0, 8)}…`;
}

export default function LuckStatsTab({
  stats = {},
  eventsByView = null,
  authenticated = false,
  authLoading = false,
  isActive = false,
  onShare = null,
  renderCardActions = null,
  onGoToDrafts = null,
  onMenuClick = null
}) {
  const { openAuthModal } = useContext(AuthContext);

  const [historyItems, setHistoryItems] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoadingMore, setHistoryLoadingMore] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [historyLoadedForPulls, setHistoryLoadedForPulls] = useState(-1);

  const abortRef = useRef(null);
  const totalPulls = Number(stats?.totalPulls) || 0;

  const eventMetaById = useMemo(() => {
    const map = new Map();
    if (!eventsByView || typeof eventsByView !== 'object') return map;
    for (const viewKey of ['latest', 'upcoming', 'old']) {
      const list = eventsByView[viewKey];
      if (!Array.isArray(list)) continue;
      for (const evt of list) {
        if (evt?.id) {
          map.set(String(evt.id), evt);
        }
      }
    }
    return map;
  }, [eventsByView]);

  const loadHistoryPage = useCallback(async ({ cursor = null, append = false } = {}) => {
    if (!authenticated) return;
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;

    if (append) {
      setHistoryLoadingMore(true);
    } else {
      setHistoryLoading(true);
      setHistoryError('');
    }

    try {
      const res = await fetchPackPullHistory({
        limit: HISTORY_PAGE_SIZE,
        cursor,
        signal: controller.signal
      });
      if (controller.signal.aborted) return;

      if (!res.ok) {
        setHistoryError(res.error || 'Could not load pull history right now.');
        return;
      }

      const incoming = Array.isArray(res.data?.items) ? res.data.items : [];
      setHistoryItems((prev) => {
        if (!append) return incoming;
        const existingIds = new Set(prev.map((entry) => String(entry.id)));
        const unique = incoming.filter((entry) => !existingIds.has(String(entry.id)));
        return [...prev, ...unique];
      });
      setNextCursor(res.data?.nextCursor || null);
      if (!append) {
        setHistoryLoadedForPulls(totalPulls);
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      if (!controller.signal.aborted) {
        setHistoryLoading(false);
        setHistoryLoadingMore(false);
      }
    }
  }, [authenticated, totalPulls]);

  // Clear history when signing out.
  useEffect(() => {
    if (!authenticated) {
      if (abortRef.current) abortRef.current.abort();
      setHistoryItems([]);
      setNextCursor(null);
      setHistoryError('');
      setHistoryLoading(false);
      setHistoryLoadingMore(false);
      setHistoryLoadedForPulls(-1);
    }
  }, [authenticated]);

  // Fetch paginated history lazily when Luck Stats is open and whenever pull count advances.
  useEffect(() => {
    if (!authenticated || authLoading || !isActive) return;
    if (historyLoadedForPulls === totalPulls) return;
    loadHistoryPage({ cursor: null, append: false });
  }, [authLoading, authenticated, historyLoadedForPulls, isActive, loadHistoryPage, totalPulls]);

  useEffect(() => () => {
    if (abortRef.current) abortRef.current.abort();
  }, []);

  const avgPullsMeta = computeAvgPullsToA(stats);

  const bestOvrCard = useMemo(() => {
    const snap = stats?.bestOvrSnapshot;
    const ovr = Number(stats?.bestOvr) || 0;
    if (!snap && ovr <= 0) return null;
    const card = {
      ...(snap && typeof snap === 'object' ? snap : {}),
      playerId: snap?.playerId || '',
      ovr: ovr || Number(snap?.ovr) || 0,
      sourceLabel: snap?.eventName ? `${snap.eventName} · Best OVR` : 'Highest OVR Ever',
      cardSnapshot: snap || null
    };
    return card;
  }, [stats?.bestOvr, stats?.bestOvrSnapshot]);

  const rarestCard = useMemo(() => {
    const snap = stats?.rarestPullSnapshot;
    const rarestPpm = stats?.rarestBaseOddsPpm;
    if (!snap && (rarestPpm === null || rarestPpm === undefined)) return null;

    // Surface exact effective odds only when recorded on stats or matched in loaded history.
    let matchedEffectivePpm = Number.isFinite(Number(stats?.rarestEffectiveOddsPpm))
      && Number(stats.rarestEffectiveOddsPpm) > 0
      ? Number(stats.rarestEffectiveOddsPpm)
      : null;

    if (!matchedEffectivePpm && snap?.playerId && Number.isInteger(rarestPpm)) {
      const hit = historyItems.find(
        (entry) => String(entry.playerId) === String(snap.playerId)
          && Number(entry.baseOddsPpm) === rarestPpm
          && Number.isFinite(Number(entry.effectiveOddsPpm))
          && Number(entry.effectiveOddsPpm) > 0
      );
      if (hit) {
        matchedEffectivePpm = Number(hit.effectiveOddsPpm);
      }
    }

    return {
      ...(snap && typeof snap === 'object' ? snap : {}),
      playerId: snap?.playerId || '',
      ovr: Number(snap?.ovr) || 0,
      baseOddsPpm: Number.isInteger(rarestPpm) && rarestPpm > 0 ? rarestPpm : null,
      effectiveOddsPpm: matchedEffectivePpm,
      sourceLabel: snap?.eventName ? `${snap.eventName} · Rarest Pull` : 'Rarest Pull Ever',
      cardSnapshot: snap || null
    };
  }, [historyItems, stats?.rarestBaseOddsPpm, stats?.rarestEffectiveOddsPpm, stats?.rarestPullSnapshot]);

  const showcaseCard = (rarestCard?.playerId ? rarestCard : null) || (bestOvrCard?.playerId ? bestOvrCard : null);

  const best10x = stats?.best10xOpening && Array.isArray(stats.best10xOpening.pulls)
    ? stats.best10xOpening
    : null;
  const best10xSummary = useMemo(() => {
    if (!best10x) return { poolA: 0, poolB: 0, topOvr: 0 };
    let poolA = 0;
    let poolB = 0;
    let topOvr = 0;
    for (const p of best10x.pulls) {
      if (p?.pool === 'A') poolA += 1;
      else if (p?.pool === 'B') poolB += 1;
      const ovr = Number(p?.ovr) || 0;
      if (ovr > topOvr) topOvr = ovr;
    }
    return { poolA, poolB, topOvr };
  }, [best10x]);

  const handleShareShowcase = () => {
    if (!showcaseCard || typeof onShare !== 'function') return;
    if (typeof onMenuClick === 'function') onMenuClick();
    onShare(showcaseCard);
  };

  const handleOpenSignIn = () => {
    if (typeof onMenuClick === 'function') onMenuClick();
    if (typeof openAuthModal === 'function') {
      openAuthModal(
        '/tools/pack-opener',
        'Sign in to keep full paginated pull history with exact revision odds synced across devices.'
      );
    }
  };

  const bestOvrNorm = bestOvrCard ? normalizeCardData(bestOvrCard) : null;
  const rarestNorm = rarestCard ? normalizeCardData(rarestCard) : null;

  return (
    <section className={styles.luckSection} aria-label="Luck Stats and Pull History">
      {/* Header + Share Luck Showcase CTA */}
      <header className={styles.luckHeader}>
        <div className={styles.luckHeaderCopy}>
          <h2 className={styles.luckTitle}>Luck Stats</h2>
          <p className={styles.luckSubtitle}>
            Lifetime opening totals, Extra Time counts, rarity milestones, best 10× pull, and full revision odds history.
          </p>
        </div>
        <button
          type="button"
          className={`${styles.openBtn} ${styles.openBtnPrimary} ${styles.luckShareBtn}`}
          disabled={!showcaseCard || typeof onShare !== 'function'}
          onClick={handleShareShowcase}
        >
          Share Luck Showcase
        </button>
      </header>

      {/* Core PRD v3.1 Metric Grid */}
      <div className={styles.luckMetricGrid}>
        <div className={styles.stageStatBox}>
          <span className={styles.stageStatLabel}>Lifetime Packs Opened</span>
          <span className={styles.stageStatValue}>{totalPulls.toLocaleString('en-US')}</span>
        </div>
        <div className={styles.stageStatBox}>
          <span className={styles.stageStatLabel}>Total Vouchers Spent</span>
          <span className={styles.stageStatValue}>{(Number(stats?.totalVouchersSpent) || 0).toLocaleString('en-US')}</span>
        </div>
        <div className={styles.stageStatBox}>
          <span className={styles.stageStatLabel}>Extra Time Top 50</span>
          <span className={styles.stageStatValue}>{(Number(stats?.top50Openings) || 0).toLocaleString('en-US')}</span>
          <span className={styles.stageStatSub}>Openings</span>
        </div>
        <div className={styles.stageStatBox}>
          <span className={styles.stageStatLabel}>Extra Time Top 100</span>
          <span className={styles.stageStatValue}>{(Number(stats?.top100Openings) || 0).toLocaleString('en-US')}</span>
          <span className={styles.stageStatSub}>Openings</span>
        </div>
        <div className={`${styles.stageStatBox} ${styles.luckMetricPoolA}`}>
          <span className={styles.stageStatLabel}>Pool A Hits</span>
          <span className={styles.stageStatValue}>{(Number(stats?.poolAHits) || 0).toLocaleString('en-US')}</span>
        </div>
        <div className={`${styles.stageStatBox} ${styles.luckMetricPoolB}`}>
          <span className={styles.stageStatLabel}>Pool B Hits</span>
          <span className={styles.stageStatValue}>{(Number(stats?.poolBHits) || 0).toLocaleString('en-US')}</span>
        </div>
        <div className={styles.stageStatBox}>
          <span className={styles.stageStatLabel}>Pool C Hits</span>
          <span className={styles.stageStatValue}>{(Number(stats?.poolCHits) || 0).toLocaleString('en-US')}</span>
        </div>
        <div className={styles.stageStatBox}>
          <span className={styles.stageStatLabel}>Avg Pulls Before Pool A</span>
          <span className={styles.stageStatValue}>{avgPullsMeta.value}</span>
          <span className={styles.stageStatSub}>{avgPullsMeta.sub}</span>
        </div>
        <div className={styles.stageStatBox}>
          <span className={styles.stageStatLabel}>Total Duplicates Received</span>
          <span className={styles.stageStatValue}>{(Number(stats?.totalDuplicatesReceived) || 0).toLocaleString('en-US')}</span>
        </div>
      </div>

      {/* Spotlight Cards: Highest OVR Ever & Rarest Card Ever */}
      <div className={styles.luckSpotlightGrid}>
        <article className={`${styles.luckSpotlightCard} ${styles.luckSpotlightGold}`}>
          <div className={styles.luckSpotlightHead}>
            <span className={styles.luckSpotlightKicker}>Highest OVR Ever Obtained</span>
            <span className={styles.luckSpotlightBigValue}>
              {Number(stats?.bestOvr) > 0 ? `${stats.bestOvr} OVR` : '—'}
            </span>
          </div>

          {bestOvrNorm && bestOvrNorm.playerId ? (
            <div className={styles.luckSpotlightBody}>
              <div className={styles.luckSpotlightArt}>
                <PackCardArt snapshot={bestOvrNorm.snapshot} size="md" showUntradable />
              </div>
              <div className={styles.luckSpotlightInfo}>
                <h3 className={styles.luckSpotlightName}>{bestOvrNorm.name}</h3>
                <p className={styles.luckSpotlightMeta}>
                  <strong>{bestOvrNorm.ovr} OVR</strong>
                  {bestOvrNorm.position ? ` · ${bestOvrNorm.position}` : ''}
                  {bestOvrNorm.eventName ? ` · ${bestOvrNorm.eventName}` : ''}
                </p>
                {typeof renderCardActions === 'function' ? (
                  <div className={styles.luckCardActions}>
                    {renderCardActions(bestOvrCard)}
                  </div>
                ) : null}
              </div>
            </div>
          ) : (
            <p className={styles.luckEmptyInline}>
              {Number(stats?.bestOvr) > 0
                ? `Best recorded rating: ${stats.bestOvr} OVR (card artwork snapshot unavailable).`
                : 'Open a draft pack or Extra Time pick to set your highest OVR record.'}
            </p>
          )}
        </article>

        <article className={`${styles.luckSpotlightCard} ${styles.luckSpotlightTeal}`}>
          <div className={styles.luckSpotlightHead}>
            <span className={styles.luckSpotlightKicker}>Rarest Card Ever Obtained</span>
            <span className={styles.luckSpotlightBigValue}>
              {rarestCard?.baseOddsPpm ? formatOddsOneIn(rarestCard.baseOddsPpm) : '—'}
            </span>
          </div>

          {rarestCard?.baseOddsPpm ? (
            <div className={styles.luckSpotlightOddsRow}>
              <span className={styles.luckOddsPill}>
                Base: {formatOddsCombined(rarestCard.baseOddsPpm)}
              </span>
              {rarestCard.effectiveOddsPpm ? (
                <span className={styles.luckOddsPillTeal}>
                  Effective: {formatOddsCombined(rarestCard.effectiveOddsPpm)}
                </span>
              ) : (
                <span className={styles.luckOddsNote}>
                  Exact effective odds recorded per pull in Pull History.
                </span>
              )}
            </div>
          ) : null}

          {rarestNorm && rarestNorm.playerId ? (
            <div className={styles.luckSpotlightBody}>
              <div className={styles.luckSpotlightArt}>
                <PackCardArt snapshot={rarestNorm.snapshot} size="md" showUntradable />
              </div>
              <div className={styles.luckSpotlightInfo}>
                <h3 className={styles.luckSpotlightName}>{rarestNorm.name}</h3>
                <p className={styles.luckSpotlightMeta}>
                  <strong>{rarestNorm.ovr} OVR</strong>
                  {rarestNorm.position ? ` · ${rarestNorm.position}` : ''}
                  {rarestNorm.eventName ? ` · ${rarestNorm.eventName}` : ''}
                </p>
                {typeof renderCardActions === 'function' ? (
                  <div className={styles.luckCardActions}>
                    {renderCardActions(rarestCard)}
                  </div>
                ) : null}
              </div>
            </div>
          ) : (
            <p className={styles.luckEmptyInline}>
              Pull a card with published base odds to record your rarest pull here.
            </p>
          )}
        </article>
      </div>

      {/* Best 10x Opening */}
      <section className={styles.luckPanel} aria-labelledby="luck-best-10x-heading">
        <div className={styles.luckPanelHeader}>
          <div>
            <h3 id="luck-best-10x-heading" className={styles.luckPanelTitle}>Best 10× Opening</h3>
            {best10x ? (
              <p className={styles.luckPanelSub}>
                {best10x.eventName || 'Draft Opening'}
                {best10x.draftLetter ? ` · Draft ${best10x.draftLetter}` : ''}
                {best10x.openedAt ? ` · ${formatUtcDateTime(best10x.openedAt)}` : ''}
              </p>
            ) : (
              <p className={styles.luckPanelSub}>
                Your strongest 10-pack batch across all drafts is saved automatically.
              </p>
            )}
          </div>
          {best10x ? (
            <div className={styles.luckBadgeGroup}>
              {best10xSummary.topOvr > 0 ? (
                <span className={styles.luckOddsPill}>{best10xSummary.topOvr} Peak OVR</span>
              ) : null}
              {best10xSummary.poolA > 0 ? (
                <span className={`${styles.poolMiniTag} ${styles.poolBadgeA}`}>
                  {best10xSummary.poolA} Pool A
                </span>
              ) : null}
              {best10xSummary.poolB > 0 ? (
                <span className={`${styles.poolMiniTag} ${styles.poolBadgeB}`}>
                  {best10xSummary.poolB} Pool B
                </span>
              ) : null}
            </div>
          ) : null}
        </div>

        {best10x ? (
          <div className={styles.luckBest10xGrid}>
            {best10x.pulls.map((pull, idx) => {
              const pullCard = {
                ...pull,
                sourceLabel: formatCardSourceLabel({
                  acquiredVia: 'draft_10x',
                  eventName: best10x.eventName,
                  draftLetter: best10x.draftLetter
                })
              };
              const norm = normalizeCardData(pullCard);
              const poolInfo = getPoolDisplay(pull?.pool);
              return (
                <article
                  key={`${best10x.batchId || 'best10x'}-${pull?.slot ?? idx}-${norm.playerId}`}
                  className={`${styles.luckMiniCard} ${pull?.pool === 'A' ? styles.luckMiniCardGold : ''}`}
                >
                  <div className={styles.luckMiniCardTop}>
                    <span className={styles.revealOrderTag}>#{pull?.slot ?? idx + 1}</span>
                    <span className={`${styles.poolMiniTag} ${poolInfo.className}`}>{poolInfo.label}</span>
                  </div>
                  <PackCardArt snapshot={norm.snapshot} size="sm" showUntradable />
                  <span className={styles.luckMiniName} title={norm.name}>{norm.name}</span>
                  <span className={styles.luckMiniMeta}>
                    <strong>{norm.ovr}</strong> · {norm.position || '—'}
                  </span>
                  {norm.baseOddsPpm ? (
                    <span className={styles.luckMiniOdds}>{formatOddsOneIn(norm.baseOddsPpm)}</span>
                  ) : null}
                  {typeof renderCardActions === 'function' ? (
                    <div className={styles.luckMiniActions}>
                      {renderCardActions(pullCard)}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        ) : (
          <div className={styles.emptyBox}>
            <p className={styles.emptyText}>No 10× opening recorded yet. Open a 10× draft pack to showcase all 10 cards here.</p>
            {typeof onGoToDrafts === 'function' ? (
              <button
                type="button"
                className={styles.retryBtn}
                onClick={() => {
                  if (typeof onMenuClick === 'function') onMenuClick();
                  onGoToDrafts();
                }}
              >
                Open Drafts
              </button>
            ) : null}
          </div>
        )}
      </section>

      {/* Paginated Pull History */}
      <section className={styles.luckPanel} aria-labelledby="luck-history-heading">
        <div className={styles.luckPanelHeader}>
          <div>
            <h3 id="luck-history-heading" className={styles.luckPanelTitle}>Pull History</h3>
            <p className={styles.luckPanelSub}>
              Every historical pull preserves its exact revision ID plus original base and effective odds.
            </p>
          </div>
          {authenticated ? (
            <button
              type="button"
              className={styles.ghostBtn}
              disabled={historyLoading}
              onClick={() => {
                if (typeof onMenuClick === 'function') onMenuClick();
                loadHistoryPage({ cursor: null, append: false });
              }}
            >
              {historyLoading ? 'Refreshing…' : 'Refresh'}
            </button>
          ) : null}
        </div>

        {authLoading ? (
          <div className={styles.emptyBox}>Checking account status…</div>
        ) : !authenticated ? (
          <div className={styles.luckGuestPrompt}>
            <div className={styles.luckGuestCopy}>
              <strong className={styles.luckGuestTitle}>Guest Mode stores summary stats locally</strong>
              <p className={styles.luckGuestText}>
                Your lifetime totals, Highest OVR, Rarest Card, Best 10× Opening, and active collection are saved in this browser. Sign in to unlock full paginated pull history with exact event revision odds synced across all your devices.
              </p>
            </div>
            <button
              type="button"
              className={`${styles.openBtn} ${styles.openBtnPrimary} ${styles.luckSignInBtn}`}
              onClick={handleOpenSignIn}
            >
              Sign In to Sync History
            </button>
          </div>
        ) : historyError ? (
          <div className={styles.emptyBox}>
            <p className={styles.emptyText}>{historyError}</p>
            <button
              type="button"
              className={styles.retryBtn}
              onClick={() => loadHistoryPage({ cursor: null, append: false })}
            >
              Retry loading history
            </button>
          </div>
        ) : historyLoading && historyItems.length === 0 ? (
          <div className={styles.emptyBox}>Loading pull history…</div>
        ) : historyItems.length === 0 ? (
          <div className={styles.emptyBox}>
            <p className={styles.emptyText}>No pulls recorded yet. Open a draft pack, Extra Time pick, or exchange to populate your history.</p>
          </div>
        ) : (
          <>
            <div className={styles.historyList}>
              {historyItems.map((entry) => {
                const evtMeta = entry.eventId ? eventMetaById.get(String(entry.eventId)) : null;
                const sourceLabel = formatCardSourceLabel({
                  acquiredVia: entry.acquiredVia,
                  eventName: evtMeta?.name || entry.cardSnapshot?.eventName,
                  draftLetter: evtMeta?.draftLetter
                });
                const revisionId = entry.eventRevisionId || entry.poolRevisionId || '';
                const historyCard = {
                  ...entry,
                  sourceLabel
                };
                const norm = normalizeCardData(historyCard);
                const poolInfo = getPoolDisplay(entry.pool);
                const triggerLabel = formatTriggerBadge(entry.triggerReason);

                return (
                  <article key={String(entry.id)} className={styles.historyRow}>
                    <div className={styles.historyRowArt}>
                      <PackCardArt snapshot={norm.snapshot} size="sm" showUntradable />
                    </div>

                    <div className={styles.historyRowMain}>
                      <div className={styles.historyRowTop}>
                        <span className={styles.historyPlayerName}>{norm.name}</span>
                        <span className={`${styles.poolMiniTag} ${poolInfo.className}`}>{poolInfo.label}</span>
                        {entry.isDuplicate ? (
                          <span className={styles.revealMetaTag}>Duplicate</span>
                        ) : (
                          <span className={styles.revealMetaTagNew}>New</span>
                        )}
                        {triggerLabel ? (
                          <span className={styles.revealMetaTagGold}>{triggerLabel}</span>
                        ) : null}
                      </div>

                      <div className={styles.historyRowMeta}>
                        <strong>{norm.ovr} OVR</strong>
                        {norm.position ? <span>· {norm.position}</span> : null}
                        <span>· {entry.isTradable ? 'Tradable' : 'Untradable'}</span>
                        <span>· {sourceLabel}</span>
                      </div>

                      <div className={styles.historyRowDetails}>
                        {revisionId ? (
                          <span
                            className={styles.historyRevPill}
                            title={`Revision ID: ${revisionId}`}
                          >
                            rev: {shortRevisionId(revisionId)}
                          </span>
                        ) : null}
                        <span className={styles.historyOddsChip}>
                          Base: {norm.baseOddsPpm ? formatOddsCombined(norm.baseOddsPpm) : '—'}
                        </span>
                        <span className={styles.historyOddsChipTeal}>
                          Eff: {norm.effectiveOddsPpm ? formatOddsCombined(norm.effectiveOddsPpm) : '—'}
                        </span>
                        <span className={styles.historyTime}>
                          {formatUtcDateTime(entry.createdAt)}
                        </span>
                      </div>

                      {typeof renderCardActions === 'function' ? (
                        <div className={styles.historyRowActions}>
                          {renderCardActions(historyCard)}
                        </div>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>

            {nextCursor ? (
              <div className={styles.historyFooter}>
                <button
                  type="button"
                  className={styles.secondaryActionBtn}
                  disabled={historyLoadingMore}
                  onClick={() => {
                    if (typeof onMenuClick === 'function') onMenuClick();
                    loadHistoryPage({ cursor: nextCursor, append: true });
                  }}
                >
                  {historyLoadingMore ? 'Loading more…' : 'Load more pulls'}
                </button>
              </div>
            ) : null}
          </>
        )}
      </section>
    </section>
  );
}
