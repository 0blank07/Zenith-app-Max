'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_GUARANTEE_A,
  DEFAULT_GUARANTEE_B,
  MAX_INVENTORY_ITEMS,
  getSourceBadgeMeta
} from '../../../src/lib/pack-opener/constants.mjs';
import { computePoolOddsBreakdown } from '../../../src/lib/pack-opener/odds.mjs';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  PackCardArt,
  TicketIcon
} from './PackCardArt';
import styles from './PackOpener.module.css';

const UTC_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const VIEW_ITEMS = [
  { key: 'latest', label: 'Latest' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'old', label: 'Old' }
];
const PAUSED_BANNER_COPY = 'Temporarily paused by admins — your pity progress is safe.';

function formatShortUtcDate(isoString) {
  if (!isoString) return 'Open';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return 'TBA';
  return `${UTC_MONTHS[date.getUTCMonth()]} ${String(date.getUTCDate()).padStart(2, '0')}`;
}

function formatDateRangeLabel(startAt, expiresAt) {
  const start = startAt ? formatShortUtcDate(startAt) : 'Live';
  const end = expiresAt ? formatShortUtcDate(expiresAt) : 'No end';
  return `${start} – ${end}`;
}

function formatDateRangeTooltip(startAt, expiresAt) {
  const startText = startAt ? `${startAt.slice(0, 16).replace('T', ' ')} UTC` : 'Immediate start';
  const endText = expiresAt ? `${expiresAt.slice(0, 16).replace('T', ' ')} UTC` : 'Open-ended';
  return `Start: ${startText} · End: ${endText}`;
}

function formatPct(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return '0%';
  if (num < 0.01) return '<0.01%';
  if (num < 1) return `${num.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')}%`;
  return `${num.toFixed(2).replace(/\.00$/, '')}%`;
}

function formatOneIn(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return '—';
  return `1 in ${Math.round(num).toLocaleString('en-US')}`;
}

function getSourceBadgeClass(sourceKey) {
  if (sourceKey === 'fc_mobile_event') return styles.sourceFcMobile;
  if (sourceKey === 'community') return styles.sourceCommunity;
  return styles.sourceZenithSim;
}

function getOvrRange(players) {
  if (!Array.isArray(players) || players.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const p of players) {
    const ovr = Number(p?.ovr);
    if (!Number.isFinite(ovr)) continue;
    if (ovr < min) min = ovr;
    if (ovr > max) max = ovr;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  return min === max ? `${min} OVR` : `${min}–${max} OVR`;
}

function getDraftOpenState({
  event,
  view,
  detail,
  authLoading,
  requireDetailLoaded,
  eventDetailError,
  vouchersRemaining,
  isUnlimitedVouchers = false,
  activeInventoryCount,
  maxInventoryItems,
  count,
  nowMs
}) {
  if (!event) return { disabled: true, reason: 'Select a draft event to continue.' };
  if (event.status === 'paused') {
    return { disabled: true, reason: PAUSED_BANNER_COPY };
  }
  const startMs = event.startAt ? Date.parse(String(event.startAt)) : NaN;
  const expiresMs = event.expiresAt ? Date.parse(String(event.expiresAt)) : NaN;
  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;

  if (view === 'upcoming' || event.status === 'upcoming' || (safeNow > 0 && Number.isFinite(startMs) && startMs > safeNow)) {
    return { disabled: true, reason: `Upcoming preview — opens ${formatShortUtcDate(event.startAt)} UTC.` };
  }
  if (view === 'old' || event.status === 'archived' || (safeNow > 0 && Number.isFinite(expiresMs) && expiresMs <= safeNow)) {
    return { disabled: true, reason: 'This draft has ended and is preview-only.' };
  }
  if (event.status !== 'active') {
    return { disabled: true, reason: 'This draft is not currently open.' };
  }

  if (authLoading) {
    return { disabled: true, reason: 'Checking session…' };
  }
  const counts = event.poolCounts || {};
  const hasCounts = Number(counts.A) > 0 && Number(counts.B) > 0 && Number(counts.C) > 0;
  const detailPlayers = Array.isArray(detail?.players) ? detail.players : null;
  const hasDetailPools = detailPlayers
    ? ['A', 'B', 'C'].every((pool) => detailPlayers.some((p) => p.pool === pool))
    : true;

  if (!event.activeRevisionId || (!hasCounts && !detailPlayers) || (detailPlayers && !hasDetailPools)) {
    return { disabled: true, reason: 'Player pools are not published yet.' };
  }
  if (requireDetailLoaded && !detailPlayers) {
    return {
      disabled: true,
      reason: eventDetailError
        ? 'Failed to load player pools. Retry below to open packs.'
        : 'Loading player pools…'
    };
  }
  if (activeInventoryCount + count > maxInventoryItems) {
    const needed = activeInventoryCount + count - maxInventoryItems;
    return {
      disabled: true,
      reason: `Collection cap reached (${activeInventoryCount}/${maxInventoryItems}). Free ${needed} slot${needed === 1 ? '' : 's'} first.`
    };
  }
  if (!isUnlimitedVouchers && vouchersRemaining < count) {
    const shortBy = count - vouchersRemaining;
    return {
      disabled: true,
      reason: `Need ${shortBy} more voucher${shortBy === 1 ? '' : 's'} for ×${count}.`
    };
  }
  return { disabled: false, reason: '' };
}

export default function DraftsTab({
  isActive = true,
  eventsByView = { latest: [], upcoming: [], old: [] },
  selectedView = 'latest',
  onSelectView,
  selectedSlug = '',
  onSelectEvent,
  eventDetail = null,
  eventDetailLoading = false,
  eventDetailError = '',
  onRetryDetail,
  pityByGroup = {},
  vouchersRemaining = 0,
  isUnlimitedVouchers = false,
  activeInventoryCount = 0,
  maxInventoryItems = MAX_INVENTORY_ITEMS,
  isOpening = false,
  openError = '',
  onOpenPacks,
  onMenuClick,
  serverNowUtc = null,
  authLoading = false,
  requireDetailLoaded = false
}) {
  const [heroIndex, setHeroIndex] = useState(0);
  const [infoTab, setInfoTab] = useState('rewards');
  const [poolFilter, setPoolFilter] = useState('ALL');
  const [clientNowMs, setClientNowMs] = useState(0);
  const [showMobileStickyBar, setShowMobileStickyBar] = useState(true);
  const draftsRootRef = useRef(null);

  useEffect(() => {
    const parsed = serverNowUtc ? Date.parse(String(serverNowUtc)) : NaN;
    setClientNowMs(Number.isFinite(parsed) ? parsed : Date.now());
  }, [serverNowUtc]);

  const currentList = useMemo(() => {
    return Array.isArray(eventsByView?.[selectedView]) ? eventsByView[selectedView] : [];
  }, [eventsByView, selectedView]);

  const selectedEvent = useMemo(() => {
    if (!currentList.length) return null;
    return currentList.find((evt) => evt.slug === selectedSlug) || currentList[0];
  }, [currentList, selectedSlug]);

  // Fixed mobile Open ×1 / Open ×10 bar (bypasses global overflow-x:hidden on body
  // which disables CSS position:sticky). Visible on load & moderate scroll, fades
  // away once user scrolls deep past the top of Drafts or switches tabs.
  useEffect(() => {
    if (!isActive) {
      setShowMobileStickyBar(false);
      return undefined;
    }

    let rafId = 0;
    const evaluate = () => {
      rafId = 0;
      const el = draftsRootRef.current;
      if (!el) {
        setShowMobileStickyBar(false);
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) {
        setShowMobileStickyBar(false);
        return;
      }
      const vh = window.innerHeight || 844;
      const withinDraftsBand = rect.top > -900 && rect.bottom > vh - 120;
      setShowMobileStickyBar(withinDraftsBand);
    };

    const onScrollOrResize = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(evaluate);
    };

    evaluate();
    window.addEventListener('scroll', onScrollOrResize, { passive: true });
    window.addEventListener('resize', onScrollOrResize, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScrollOrResize);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [isActive, selectedEvent?.slug]);

  useEffect(() => {
    setHeroIndex(0);
    setPoolFilter('ALL');
  }, [selectedEvent?.slug]);

  const matchedDetail = eventDetail && selectedEvent && eventDetail.event?.slug === selectedEvent.slug
    ? eventDetail
    : null;
  const players = useMemo(
    () => (Array.isArray(matchedDetail?.players) ? matchedDetail.players : []),
    [matchedDetail]
  );

  const groupedPlayers = useMemo(() => {
    const groups = { A: [], B: [], C: [] };
    for (const row of players) {
      if (row && groups[row.pool]) {
        groups[row.pool].push(row);
      }
    }
    return groups;
  }, [players]);

  const filteredRewards = useMemo(() => {
    if (poolFilter === 'ALL') return players;
    return groupedPlayers[poolFilter] || [];
  }, [groupedPlayers, players, poolFilter]);

  const oddsBreakdown = useMemo(() => {
    if (matchedDetail?.odds?.pools) {
      return matchedDetail.odds;
    }
    const rev = matchedDetail?.revision;
    if (
      !rev
      || !groupedPlayers.A.length
      || !groupedPlayers.B.length
      || !groupedPlayers.C.length
    ) {
      return null;
    }
    try {
      return computePoolOddsBreakdown({
        probAPpm: Number(rev.probAPpm),
        probBPpm: Number(rev.probBPpm),
        probCPpm: Number(rev.probCPpm),
        guaranteeA: Number(rev.guaranteeA),
        guaranteeB: Number(rev.guaranteeB),
        players: players.map((p) => ({
          playerId: p.playerId,
          pool: p.pool,
          ovr: Number(p.ovr),
          position: p.position || '',
          weightPpm: Number(p.weightPpm)
        }))
      });
    } catch {
      return null;
    }
  }, [groupedPlayers, matchedDetail, players]);

  const playerLookup = useMemo(() => {
    const map = new Map();
    for (const row of players) {
      map.set(`${row.pool}:${row.playerId}`, row);
    }
    return map;
  }, [players]);

  const activeRev = matchedDetail?.revision || selectedEvent?.activeRevision || null;
  const guaranteeA = Number(activeRev?.guaranteeA) > 0 ? Number(activeRev.guaranteeA) : DEFAULT_GUARANTEE_A;
  const guaranteeB = Number(activeRev?.guaranteeB) > 0 ? Number(activeRev.guaranteeB) : DEFAULT_GUARANTEE_B;
  const pityGroupId = selectedEvent?.pityGroupId || selectedEvent?.id || '';
  const pityRecord = pityGroupId ? pityByGroup?.[pityGroupId] : null;
  const pityALeft = Number.isFinite(Number(pityRecord?.pityALeft)) && Number(pityRecord.pityALeft) >= 1
    ? Math.min(Math.floor(Number(pityRecord.pityALeft)), guaranteeA)
    : guaranteeA;
  const pityBLeft = Number.isFinite(Number(pityRecord?.pityBLeft)) && Number(pityRecord.pityBLeft) >= 1
    ? Math.min(Math.floor(Number(pityRecord.pityBLeft)), guaranteeB)
    : guaranteeB;
  const pityAProgress = Math.max(0, Math.min(100, ((guaranteeA - pityALeft) / guaranteeA) * 100));
  const pityBProgress = Math.max(0, Math.min(100, ((guaranteeB - pityBLeft) / guaranteeB) * 100));

  const open1State = getDraftOpenState({
    event: selectedEvent,
    view: selectedView,
    detail: matchedDetail,
    authLoading,
    requireDetailLoaded,
    eventDetailError,
    vouchersRemaining,
    isUnlimitedVouchers,
    activeInventoryCount,
    maxInventoryItems,
    count: 1,
    nowMs: clientNowMs
  });
  const open10State = getDraftOpenState({
    event: selectedEvent,
    view: selectedView,
    detail: matchedDetail,
    authLoading,
    requireDetailLoaded,
    eventDetailError,
    vouchersRemaining,
    isUnlimitedVouchers,
    activeInventoryCount,
    maxInventoryItems,
    count: 10,
    nowMs: clientNowMs
  });

  const handleViewTabKeyDown = (event, currentIndex) => {
    let nextIdx = -1;
    if (event.key === 'ArrowRight') nextIdx = (currentIndex + 1) % VIEW_ITEMS.length;
    else if (event.key === 'ArrowLeft') nextIdx = (currentIndex - 1 + VIEW_ITEMS.length) % VIEW_ITEMS.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = VIEW_ITEMS.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      if (typeof onMenuClick === 'function') onMenuClick();
      const nextKey = VIEW_ITEMS[nextIdx].key;
      onSelectView(nextKey);
      document.getElementById(`draft-view-tab-${nextKey}`)?.focus();
    }
  };

  const handleInfoTabKeyDown = (event) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      if (typeof onMenuClick === 'function') onMenuClick();
      const nextKey = event.key === 'Home'
        ? 'rewards'
        : event.key === 'End'
          ? 'probability'
          : (infoTab === 'rewards' ? 'probability' : 'rewards');
      setInfoTab(nextKey);
      document.getElementById(`draft-info-${nextKey}`)?.focus();
    }
  };

  const poolCounts = selectedEvent?.poolCounts || {
    A: groupedPlayers.A.length,
    B: groupedPlayers.B.length,
    C: groupedPlayers.C.length
  };
  const sourceMeta = getSourceBadgeMeta(selectedEvent?.source);

  const heroSlides = [
    {
      key: 'A',
      title: 'Pool A Featured',
      range: getOvrRange(groupedPlayers.A) || `${poolCounts.A} players`,
      count: poolCounts.A,
      players: groupedPlayers.A.slice(0, 3)
    },
    {
      key: 'B',
      title: 'Pool B Featured',
      range: getOvrRange(groupedPlayers.B) || `${poolCounts.B} players`,
      count: poolCounts.B,
      players: groupedPlayers.B.slice(0, 3)
    },
    {
      key: 'C',
      title: 'Pool C Range',
      range: getOvrRange(groupedPlayers.C) || `${poolCounts.C} players`,
      count: poolCounts.C,
      players: []
    }
  ];

  const activeSlide = heroSlides[heroIndex] || heroSlides[0];
  const combinedDisableReason = open1State.disabled
    ? open1State.reason
    : (open10State.disabled ? `×10 unavailable: ${open10State.reason}` : '');

  const cycleSlide = (delta) => {
    if (typeof onMenuClick === 'function') onMenuClick();
    setHeroIndex((prev) => (prev + delta + heroSlides.length) % heroSlides.length);
  };

  const jumpToPoolRewards = (poolKey) => {
    if (typeof onMenuClick === 'function') onMenuClick();
    setInfoTab('rewards');
    setPoolFilter(poolKey);
    const el = document.getElementById('draft-rewards-panel');
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  return (
    <div ref={draftsRootRef} className={styles.draftsShell}>
      {/* Compact top selector strip: Schedule tabs + horizontal draft pills */}
      <div className={styles.draftSelectorBar} aria-label="Draft events">
        <div role="tablist" aria-label="Draft schedule filter" className={styles.viewTabs}>
          {VIEW_ITEMS.map((item, idx) => {
            const count = Array.isArray(eventsByView?.[item.key]) ? eventsByView[item.key].length : 0;
            const isSelected = selectedView === item.key;
            return (
              <button
                key={item.key}
                id={`draft-view-tab-${item.key}`}
                type="button"
                role="tab"
                aria-selected={isSelected}
                tabIndex={isSelected ? 0 : -1}
                className={styles.viewTabBtn}
                onKeyDown={(e) => handleViewTabKeyDown(e, idx)}
                onClick={() => {
                  if (typeof onMenuClick === 'function') onMenuClick();
                  onSelectView(item.key);
                }}
              >
                <span>{item.label}</span>
                <span className={styles.viewTabCount}>{count}</span>
              </button>
            );
          })}
        </div>

        <ul className={styles.eventPillList} aria-label={`${selectedView} draft events`}>
          {currentList.length === 0 ? (
            <li className={styles.eventPillEmpty}>
              No {selectedView} drafts right now.
            </li>
          ) : (
            currentList.map((evt) => {
              const isSelected = selectedEvent?.slug === evt.slug;
              return (
                <li key={evt.id || evt.slug} className={styles.eventPillItem}>
                  <button
                    type="button"
                    aria-current={isSelected ? 'true' : undefined}
                    className={`${styles.eventPillBtn} ${isSelected ? styles.eventPillSelected : ''}`}
                    onClick={() => {
                      if (typeof onMenuClick === 'function') onMenuClick();
                      onSelectEvent(evt.slug);
                    }}
                  >
                    <span className={styles.eventPillName}>{evt.name}</span>
                    {evt.draftLetter ? (
                      <span className={styles.draftLetterTag}>
                        {evt.draftLetter === 'SPECIAL' ? 'Special' : `Draft ${evt.draftLetter}`}
                      </span>
                    ) : null}
                    {evt.status === 'paused' ? (
                      <span className={styles.statusPaused}>Paused</span>
                    ) : null}
                    {evt.status === 'archived' ? (
                      <span className={styles.statusMuted}>Ended</span>
                    ) : null}
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </div>

      {!selectedEvent ? (
        <div className={styles.emptyBox}>
          No drafts are available in this view yet. Events published in Admin will appear here automatically.
        </div>
      ) : (
        <>
          {/* Clean open workbench: Hero Arena + Pity + Sticky Open Bar */}
          <div className={styles.draftsWorkbench}>
            <section className={styles.stagePanel} aria-label="Selected draft preview">
              <div className={styles.stageTitleRow}>
                <div className={styles.stageTitleWrap}>
                  <h2 className={styles.stageTitle}>{selectedEvent.name}</h2>
                  {selectedEvent.draftLetter ? (
                    <span className={styles.draftLetterTag}>
                      {selectedEvent.draftLetter === 'SPECIAL' ? 'Special' : `Draft ${selectedEvent.draftLetter}`}
                    </span>
                  ) : null}
                </div>
                <div className={styles.badgeRow}>
                  <span
                    className={styles.eventDates}
                    title={formatDateRangeTooltip(selectedEvent.startAt, selectedEvent.expiresAt)}
                  >
                    {formatDateRangeLabel(selectedEvent.startAt, selectedEvent.expiresAt)}
                  </span>
                </div>
              </div>

              {selectedEvent.status === 'paused' ? (
                <div className={styles.pausedBanner} role="status">
                  {PAUSED_BANNER_COPY}
                  {selectedEvent.pauseReason ? (
                    <p className={styles.pausedReason}>Note: {selectedEvent.pauseReason}</p>
                  ) : null}
                </div>
              ) : null}

              <div className={styles.carouselShell} aria-label="Featured pool carousel">
                <div className={styles.carouselTopRow}>
                  <div className={styles.carouselTitleGroup}>
                    <span className={styles.carouselPoolTitle}>
                      Pool {activeSlide.key}
                    </span>
                    <span className={styles.carouselPoolRange}>
                      {activeSlide.range} · {activeSlide.count}
                    </span>
                  </div>
                  <div className={styles.carouselControls}>
                    <button
                      type="button"
                      className={styles.carouselArrow}
                      aria-label="Previous featured pool"
                      onClick={() => cycleSlide(-1)}
                    >
                      <ChevronLeftIcon size={16} />
                    </button>
                    <button
                      type="button"
                      className={styles.carouselArrow}
                      aria-label="Next featured pool"
                      onClick={() => cycleSlide(1)}
                    >
                      <ChevronRightIcon size={16} />
                    </button>
                  </div>
                </div>

                <div className={styles.carouselStage}>
                  {activeSlide.key !== 'C' && activeSlide.players.length > 0 ? (
                    <div
                      className={styles.heroSlideRow}
                      data-count={activeSlide.players.length}
                    >
                      {activeSlide.players.map((entry, idx) => (
                        <div
                          key={String(entry.playerId || `${activeSlide.key}-${idx}`)}
                          className={`${styles.heroSlide} ${styles.heroSlideActive}`}
                        >
                          <PackCardArt
                            snapshot={entry.cardSnapshot}
                            size="lg"
                            poolLabel={activeSlide.key}
                          />
                          <span className={styles.heroSlideTitle}>
                            {entry.cardSnapshot?.name || entry.name || `Pool ${activeSlide.key}`}
                          </span>
                          <span className={styles.heroSlideSub}>
                            {entry.ovr || entry.cardSnapshot?.ovr || '--'} {entry.position || entry.cardSnapshot?.position || ''}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className={`${styles.heroSlide} ${styles.heroSlideActive} ${styles.heroSlideRange}`}>
                      <div className={styles.rangeCard}>
                        <span className={styles.rangeCardPoolLabel}>Pool {activeSlide.key}</span>
                        <span className={styles.rangeCardOvr}>
                          {getOvrRange(groupedPlayers[activeSlide.key]) || 'Pool'}
                        </span>
                        <span className={styles.rangeCardCount}>{activeSlide.count} Players</span>
                      </div>
                    </div>
                  )}
                </div>

                <div className={styles.carouselDots} role="group" aria-label="Choose featured pool slide">
                  {heroSlides.map((slide, idx) => (
                    <button
                      key={slide.key}
                      type="button"
                      className={styles.dotBtn}
                      aria-label={`Show Pool ${slide.key}`}
                      aria-current={idx === heroIndex ? 'true' : undefined}
                      onClick={() => {
                        if (typeof onMenuClick === 'function') onMenuClick();
                        setHeroIndex(idx);
                      }}
                    >
                      <span className={styles.dotPip} />
                    </button>
                  ))}
                </div>
              </div>
            </section>

            {/* Compact Pity + Open ×1 / ×10 (sticky on mobile inside draftsShell!) */}
            <aside className={styles.actionPanel} aria-label="Pity progress and pack actions">
              <div className={styles.pityCompactRow}>
                <div className={styles.pityRow}>
                  <div className={styles.pityLabelRow}>
                    <span>Pool B+</span>
                    <span className={`${styles.pityCount} ${styles.pityCountBlue}`}>
                      {pityBLeft}
                    </span>
                  </div>
                  <div
                    className={styles.pityTrack}
                    role="progressbar"
                    aria-label="Pool B or higher pity progress"
                    aria-valuemin={0}
                    aria-valuemax={guaranteeB}
                    aria-valuenow={guaranteeB - pityBLeft}
                  >
                    <div className={styles.pityFillB} style={{ width: `${pityBProgress}%` }} />
                  </div>
                </div>

                <div className={styles.pityRow}>
                  <div className={styles.pityLabelRow}>
                    <span>Pool A</span>
                    <span className={`${styles.pityCount} ${styles.pityCountGold}`}>
                      {pityALeft}
                    </span>
                  </div>
                  <div
                    className={styles.pityTrack}
                    role="progressbar"
                    aria-label="Pool A pity progress"
                    aria-valuemin={0}
                    aria-valuemax={guaranteeA}
                    aria-valuenow={guaranteeA - pityALeft}
                  >
                    <div className={styles.pityFillA} style={{ width: `${pityAProgress}%` }} />
                  </div>
                </div>
              </div>

              <div className={styles.openCtaInline}>
                <div className={styles.openBtnGrid}>
                  <button
                    type="button"
                    className={styles.openBtn}
                    disabled={open1State.disabled || isOpening}
                    onClick={() => {
                      if (typeof onMenuClick === 'function') onMenuClick();
                      if (typeof onOpenPacks === 'function' && selectedEvent) {
                        onOpenPacks(selectedEvent, 1);
                      }
                    }}
                  >
                    <span>{isOpening ? 'Opening…' : 'Open ×1'}</span>
                    <span className={styles.openBtnCost}>
                      <TicketIcon size={12} /> 1
                    </span>
                  </button>

                  <button
                    type="button"
                    className={`${styles.openBtn} ${styles.openBtnPrimary}`}
                    disabled={open10State.disabled || isOpening}
                    onClick={() => {
                      if (typeof onMenuClick === 'function') onMenuClick();
                      if (typeof onOpenPacks === 'function' && selectedEvent) {
                        onOpenPacks(selectedEvent, 10);
                      }
                    }}
                  >
                    <span>{isOpening ? 'Opening…' : 'Open ×10'}</span>
                    <span className={styles.openBtnCost}>
                      <TicketIcon size={12} /> 10
                    </span>
                  </button>
                </div>

                {combinedDisableReason ? (
                  <p className={styles.openReason}>{combinedDisableReason}</p>
                ) : null}
                {openError ? (
                  <p className={styles.openError} role="alert">{openError}</p>
                ) : null}
              </div>

              {/* Compact clickable pool summary (desktop right dock only) */}
              <div className={styles.poolQuickList} aria-label="Pool breakdown">
                {(['A', 'B', 'C']).map((poolKey) => {
                  const pool = oddsBreakdown?.pools?.[poolKey] || null;
                  const count = pool ? pool.count : poolCounts[poolKey];
                  const basePct = pool
                    ? formatPct(pool.baseOddsPct)
                    : (activeRev
                        ? formatPct(((poolKey === 'A' ? activeRev.probAPpm : poolKey === 'B' ? activeRev.probBPpm : activeRev.probCPpm) || 0) / 10000)
                        : '—');
                  const estPct = pool ? formatPct(pool.effectiveOddsPct) : null;
                  return (
                    <button
                      key={poolKey}
                      type="button"
                      className={styles.poolQuickRow}
                      onClick={() => jumpToPoolRewards(poolKey)}
                    >
                      <span className={`${styles.poolCountChip} ${poolKey === 'A' ? styles.poolChipA : poolKey === 'B' ? styles.poolChipB : styles.poolChipC}`}>
                        Pool {poolKey}
                      </span>
                      <span className={styles.poolQuickCount}>{count} card{count === 1 ? '' : 's'}</span>
                      <span className={styles.poolQuickOdds}>
                        {basePct}
                        {estPct ? <span className={styles.poolQuickEst}> ({estPct} est)</span> : null}
                      </span>
                    </button>
                  );
                })}
              </div>

              <span className={`${styles.sourceBadge} ${styles.actionSourceChip} ${getSourceBadgeClass(sourceMeta.key)}`}>
                {sourceMeta.label}
              </span>
            </aside>
          </div>

          {/* Full-width Rewards & Probability drawer */}
          <section
            id="draft-rewards-panel"
            className={styles.rewardsDrawer}
            aria-label="Rewards and drop probabilities"
          >
            <div className={styles.rewardsDrawerHeader}>
              <div role="tablist" aria-label="Rewards and drop probabilities" className={styles.infoTabs}>
                <button
                  type="button"
                  role="tab"
                  id="draft-info-rewards"
                  aria-selected={infoTab === 'rewards'}
                  tabIndex={infoTab === 'rewards' ? 0 : -1}
                  className={styles.infoTabBtn}
                  onKeyDown={handleInfoTabKeyDown}
                  onClick={() => {
                    if (typeof onMenuClick === 'function') onMenuClick();
                    setInfoTab('rewards');
                  }}
                >
                  Rewards ({players.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  id="draft-info-probability"
                  aria-selected={infoTab === 'probability'}
                  tabIndex={infoTab === 'probability' ? 0 : -1}
                  className={styles.infoTabBtn}
                  onKeyDown={handleInfoTabKeyDown}
                  onClick={() => {
                    if (typeof onMenuClick === 'function') onMenuClick();
                    setInfoTab('probability');
                  }}
                >
                  Odds
                </button>
              </div>

              {infoTab === 'rewards' && matchedDetail ? (
                <div className={styles.poolFilterRow} role="group" aria-label="Filter rewards by pool">
                  {(['ALL', 'A', 'B', 'C']).map((key) => {
                    const count = key === 'ALL' ? players.length : groupedPlayers[key].length;
                    return (
                      <button
                        key={key}
                        type="button"
                        className={styles.filterChip}
                        aria-pressed={poolFilter === key}
                        onClick={() => {
                          if (typeof onMenuClick === 'function') onMenuClick();
                          setPoolFilter(key);
                        }}
                      >
                        {key === 'ALL' ? `All (${count})` : `Pool ${key} (${count})`}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>

            {eventDetailLoading && !matchedDetail ? (
              <div className={styles.emptyBox}>Loading pool rewards and exact odds…</div>
            ) : eventDetailError && !matchedDetail ? (
              <div className={styles.emptyBox}>
                <div>{eventDetailError}</div>
                {typeof onRetryDetail === 'function' ? (
                  <button type="button" className={styles.retryBtn} onClick={onRetryDetail}>
                    Retry
                  </button>
                ) : null}
              </div>
            ) : infoTab === 'rewards' ? (
              <div role="tabpanel" aria-labelledby="draft-info-rewards" className={styles.rewardsDrawerBody}>
                {filteredRewards.length === 0 ? (
                  <div className={styles.emptyBox}>No reward cards published for this selection yet.</div>
                ) : (
                  <div className={styles.rewardGrid}>
                    {filteredRewards.map((row) => {
                      const snap = row.cardSnapshot || {};
                      return (
                        <div key={`${row.pool}-${row.playerId}`} className={styles.rewardCard}>
                          <PackCardArt snapshot={snap} size="md" poolLabel={row.pool} />
                          <span className={styles.rewardName} title={snap.name || row.playerId}>
                            {snap.name || row.playerId}
                          </span>
                          <span className={styles.rewardMeta}>
                            {row.ovr} {row.position || snap.position || ''}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <div role="tabpanel" aria-labelledby="draft-info-probability" className={styles.rewardsDrawerBody}>
                {!oddsBreakdown ? (
                  <div className={styles.emptyBox}>
                    Full dual-odds breakdown will appear once all three pools (A, B, and C) are published.
                  </div>
                ) : (
                  <>
                    <p className={styles.oddsNote}>
                      <strong>Base %</strong> is the single-pull raw chance.{' '}
                      <strong>Est. Long-Run %</strong> includes the Pool B ({guaranteeB}) and Pool A ({guaranteeA}) pity guarantees over many pulls.
                    </p>

                    <div className={styles.oddsTableWrap}>
                      <table className={styles.oddsTable}>
                        <caption>Pool Odds Summary</caption>
                        <thead>
                          <tr>
                            <th scope="col">Pool</th>
                            <th scope="col" className={styles.numCell}>Cards</th>
                            <th scope="col" className={styles.numCell}>Base %</th>
                            <th scope="col" className={styles.numCell}>Est. Long-Run %</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(['A', 'B', 'C']).map((poolKey) => {
                            const pool = oddsBreakdown.pools[poolKey];
                            return (
                              <tr key={poolKey}>
                                <th scope="row">Pool {poolKey}</th>
                                <td className={styles.numCell}>{pool.count}</td>
                                <td className={styles.numCell}>{formatPct(pool.baseOddsPct)}</td>
                                <td className={`${styles.numCell} ${styles.effectiveCell}`}>
                                  {formatPct(pool.effectiveOddsPct)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {(['A', 'B', 'C']).map((poolKey) => {
                      const pool = oddsBreakdown.pools[poolKey];
                      const poolPlayers = (oddsBreakdown.players || []).filter((p) => p.pool === poolKey);
                      return (
                        <details
                          key={poolKey}
                          className={styles.oddsDetails}
                          open={poolKey === 'A'}
                        >
                          <summary className={styles.oddsSummary}>
                            Pool {poolKey} by OVR &amp; Player ({pool.count})
                          </summary>
                          <div className={styles.oddsTableWrap} style={{ border: 0, borderRadius: 0 }}>
                            <table className={styles.oddsTable}>
                              <thead>
                                <tr>
                                  <th scope="col">OVR</th>
                                  <th scope="col" className={styles.numCell}>Count</th>
                                  <th scope="col" className={styles.numCell}>Base %</th>
                                  <th scope="col" className={styles.numCell}>Est. %</th>
                                </tr>
                              </thead>
                              <tbody>
                                {(pool.byOvr || []).map((row) => (
                                  <tr key={`${poolKey}-ovr-${row.ovr}`}>
                                    <th scope="row">{row.ovr}</th>
                                    <td className={styles.numCell}>{row.count}</td>
                                    <td className={styles.numCell}>{formatPct(row.baseOddsPct)}</td>
                                    <td className={`${styles.numCell} ${styles.effectiveCell}`}>
                                      {formatPct(row.effectiveOddsPct)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>

                            <table className={styles.oddsTable} style={{ borderTop: '1px solid rgba(255,255,255,0.08)' }}>
                              <thead>
                                <tr>
                                  <th scope="col">Player</th>
                                  <th scope="col" className={styles.numCell}>Base %</th>
                                  <th scope="col" className={styles.numCell}>Est. %</th>
                                  <th scope="col" className={styles.numCell}>Est. 1-in</th>
                                </tr>
                              </thead>
                              <tbody>
                                {poolPlayers.map((p) => {
                                  const fullRow = playerLookup.get(`${p.pool}:${p.playerId}`);
                                  const displayName = fullRow?.cardSnapshot?.name || String(p.playerId);
                                  return (
                                    <tr key={`${p.pool}-p-${p.playerId}`}>
                                      <td>{displayName} ({p.ovr})</td>
                                      <td className={styles.numCell}>{formatPct(p.baseOddsPct)}</td>
                                      <td className={`${styles.numCell} ${styles.effectiveCell}`}>
                                        {formatPct(p.effectiveOddsPct)}
                                      </td>
                                      <td className={styles.numCell}>{formatOneIn(p.oneInEffective)}</td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </details>
                      );
                    })}
                  </>
                )}
              </div>
            )}
          </section>

          {/* Mobile-only fixed Open ×1 / Open ×10 bar: visible on load & moderate scroll,
              smoothly hides once scrolled deep past Drafts or on other tabs. */}
          <div
            className={`${styles.mobileStickyOpenBar} ${showMobileStickyBar ? styles.mobileStickyOpenBarVisible : ''}`}
            aria-label="Quick open actions"
            aria-hidden={!showMobileStickyBar}
          >
            <div className={styles.mobileStickyOpenInner}>
              <button
                type="button"
                className={`${styles.openBtn} ${styles.mobileOpenBtn}`}
                disabled={open1State.disabled || isOpening}
                onClick={() => {
                  if (typeof onMenuClick === 'function') onMenuClick();
                  if (typeof onOpenPacks === 'function' && selectedEvent) {
                    onOpenPacks(selectedEvent, 1);
                  }
                }}
              >
                <span>{isOpening ? 'Opening…' : 'Open ×1'}</span>
                <span className={styles.openBtnCost}>
                  <TicketIcon size={11} /> 1
                </span>
              </button>

              <button
                type="button"
                className={`${styles.openBtn} ${styles.openBtnPrimary} ${styles.mobileOpenBtn}`}
                disabled={open10State.disabled || isOpening}
                onClick={() => {
                  if (typeof onMenuClick === 'function') onMenuClick();
                  if (typeof onOpenPacks === 'function' && selectedEvent) {
                    onOpenPacks(selectedEvent, 10);
                  }
                }}
              >
                <span>{isOpening ? 'Opening…' : 'Open ×10'}</span>
                <span className={styles.openBtnCost}>
                  <TicketIcon size={11} /> 10
                </span>
              </button>
            </div>
            {combinedDisableReason ? (
              <p className={styles.mobileStickyReason}>{combinedDisableReason}</p>
            ) : null}
            {openError ? (
              <p className={styles.openError} role="alert">{openError}</p>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
