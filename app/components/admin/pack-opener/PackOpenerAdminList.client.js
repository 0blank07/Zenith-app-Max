'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { getSourceBadgeMeta, parseSourceEventNames } from '../../../../src/lib/pack-opener/constants.mjs';
import styles from './PackOpenerAdmin.module.css';

const STATUS_OPTIONS = Object.freeze([
  { value: 'all', label: 'All statuses' },
  { value: 'draft', label: 'Draft' },
  { value: 'upcoming', label: 'Upcoming' },
  { value: 'active', label: 'Active' },
  { value: 'paused', label: 'Paused' },
  { value: 'archived', label: 'Archived' }
]);

const MAX_PAUSE_REASON_LENGTH = 500;

function formatStatusLabel(status) {
  const normalized = String(status || '').trim().toLowerCase();
  return normalized ? `${normalized[0].toUpperCase()}${normalized.slice(1)}` : 'Draft';
}

function getStatusClass(status) {
  switch (String(status || '').trim().toLowerCase()) {
    case 'upcoming':
      return styles.statusUpcoming;
    case 'active':
      return styles.statusActive;
    case 'paused':
      return styles.statusPaused;
    case 'archived':
      return styles.statusArchived;
    default:
      return styles.statusDraft;
  }
}

function formatDraftLabel(draftLetter) {
  const upper = String(draftLetter || '').trim().toUpperCase();
  if (upper === 'SPECIAL') return 'Special';
  if (upper === 'A' || upper === 'B' || upper === 'C' || upper === 'D') {
    return `Draft ${upper}`;
  }
  return upper || 'Special';
}

function formatUtcDate(isoString) {
  if (!isoString) return null;
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export default function PackOpenerAdminList({ initialEvents = [], isAdmin = false }) {
  const [events, setEvents] = useState(Array.isArray(initialEvents) ? initialEvents : []);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [extraTimeDecay, setExtraTimeDecay] = useState('0.5');
  const [refreshingPool, setRefreshingPool] = useState(null);
  const [notice, setNotice] = useState(null);
  const [error, setError] = useState('');

  const [pauseModal, setPauseModal] = useState(null);
  const [pauseReason, setPauseReason] = useState('');
  const [pauseSubmitting, setPauseSubmitting] = useState(false);
  const [pauseError, setPauseError] = useState('');

  const reasonInputRef = useRef(null);
  const resumeButtonRef = useRef(null);

  const reloadEvents = useCallback(async () => {
    const res = await fetch('/api/admin/pack-opener/events', {
      cache: 'no-store'
    });
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data?.events)) {
      setEvents(data.events);
    }
  }, []);

  useEffect(() => {
    if (!pauseModal) return undefined;

    if (pauseModal.nextPaused && reasonInputRef.current) {
      reasonInputRef.current.focus();
    } else if (!pauseModal.nextPaused && resumeButtonRef.current) {
      resumeButtonRef.current.focus();
    }

    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !pauseSubmitting) {
        setPauseModal(null);
        setPauseError('');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [pauseModal, pauseSubmitting]);

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((ev) => {
      if (statusFilter !== 'all' && String(ev.status || '').toLowerCase() !== statusFilter) {
        return false;
      }
      if (!q) return true;
      const hay = [ev.name, ev.slug, ev.eventSeriesKey, ev.sourcePlayerEvent, ev.draftLetter]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [events, searchQuery, statusFilter]);

  const parsedDecay = useMemo(() => {
    const trimmed = extraTimeDecay.trim();
    if (!trimmed) return { valid: true, value: undefined };
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0 || num >= 1) {
      return { valid: false, value: NaN };
    }
    return { valid: true, value: num };
  }, [extraTimeDecay]);

  const handleRefreshExtraTime = async (poolType) => {
    setError('');
    setNotice(null);

    if (!parsedDecay.valid) {
      setError('Extra Time decay must be a number strictly between 0 and 1 (for example, 0.5).');
      return;
    }

    setRefreshingPool(poolType);
    try {
      const payload = parsedDecay.value === undefined
        ? { poolType }
        : { poolType, decay: parsedDecay.value };

      const res = await fetch('/api/admin/pack-opener/extra-time/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error || `Failed to refresh Extra Time ${poolType}.`);
        return;
      }

      const revNum = data?.revision?.revision_number ?? '?';
      const count = data?.playerCount ?? 0;
      const label = poolType === 'top50' ? 'Top 50' : 'Top 100';
      setNotice({
        type: 'success',
        message: `Refreshed Extra Time ${label} pool to revision v${revNum} (${count} players).`
      });
    } catch {
      setError('Network error while refreshing Extra Time pool.');
    } finally {
      setRefreshingPool(null);
    }
  };

  const openPauseModal = (eventItem, nextPaused) => {
    setPauseError('');
    setPauseReason(nextPaused ? (eventItem.pauseReason || '') : '');
    setPauseModal({ event: eventItem, nextPaused });
  };

  const closePauseModal = () => {
    if (pauseSubmitting) return;
    setPauseModal(null);
    setPauseError('');
  };

  const handleConfirmPauseToggle = async () => {
    if (!pauseModal) return;
    const { event: targetEvent, nextPaused } = pauseModal;
    const trimmedReason = pauseReason.trim();

    if (nextPaused && trimmedReason.length > MAX_PAUSE_REASON_LENGTH) {
      setPauseError(`Reason must be ${MAX_PAUSE_REASON_LENGTH} characters or fewer.`);
      return;
    }

    setPauseSubmitting(true);
    setPauseError('');
    setError('');
    setNotice(null);

    try {
      const res = await fetch(`/api/admin/pack-opener/events/${encodeURIComponent(targetEvent.id)}/pause`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paused: nextPaused,
          reason: nextPaused ? (trimmedReason || null) : null
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPauseError(data?.error || 'Failed to update event pause state.');
        return;
      }

      const updated = data?.event;
      if (updated?.id) {
        setEvents((prev) => prev.map((ev) => (
          ev.id === updated.id
            ? {
                ...ev,
                status: updated.status ?? ev.status,
                pauseReason: updated.pause_reason ?? null,
                pausedAt: updated.paused_at ?? null,
                updatedAt: updated.updated_at ?? ev.updatedAt
              }
            : ev
        )));
      }

      setPauseModal(null);
      setNotice({
        type: 'success',
        message: nextPaused
          ? `Paused "${targetEvent.name}". Users cannot open this draft until resumed.`
          : `Updated "${targetEvent.name}" status to "${updated?.status || 'active'}".`
      });
      await reloadEvents().catch(() => {});
    } catch {
      setPauseError('Network error while updating pause state.');
    } finally {
      setPauseSubmitting(false);
    }
  };

  return (
    <div className={styles.stack}>
      <section className={styles.panel}>
        <div className={styles.panelHeader}>
          <div>
            <h2 className={styles.panelTitle}>Pack Opener Events</h2>
            <p className={styles.panelSubtitle}>
              Manage event drafts, inspect exact Pool A/B/C counts, refresh Extra Time pools, and control emergency pauses.
              {!isAdmin ? ' Pause and Resume controls require admin role.' : ''}
            </p>
          </div>
          <div className={styles.actionBar}>
            <Link href="/admin/pack-opener/new" className={styles.buttonPrimary}>
              Create Event for Pack Opener
            </Link>
          </div>
        </div>

        <div className={styles.extraTimeRow}>
          <div className={styles.decayControlCompact}>
            <label htmlFor="extra-time-decay" className={styles.label}>
              Extra Time decay
            </label>
            <input
              id="extra-time-decay"
              type="number"
              min="0.01"
              max="0.99"
              step="0.05"
              value={extraTimeDecay}
              onChange={(e) => setExtraTimeDecay(e.target.value)}
              className={`${styles.input} ${styles.inputCompact}`}
              aria-describedby="extra-time-decay-hint"
            />
          </div>
          <button
            type="button"
            className={styles.buttonSecondary}
            disabled={Boolean(refreshingPool) || !parsedDecay.valid}
            onClick={() => handleRefreshExtraTime('top50')}
          >
            {refreshingPool === 'top50' ? 'Refreshing Top 50...' : 'Refresh Top 50 Pool'}
          </button>
          <button
            type="button"
            className={styles.buttonSecondary}
            disabled={Boolean(refreshingPool) || !parsedDecay.valid}
            onClick={() => handleRefreshExtraTime('top100')}
          >
            {refreshingPool === 'top100' ? 'Refreshing Top 100...' : 'Refresh Top 100 Pool'}
          </button>
          <span id="extra-time-decay-hint" className={styles.hint}>
            Publishes a fresh snapshot from rank=0 top-ranked players (strictly 0 &lt; decay &lt; 1).
          </span>
        </div>

        {notice ? (
          <div className={notice.type === 'success' ? styles.bannerSuccess : styles.bannerInfo} style={{ marginBottom: 14 }}>
            {notice.message}
          </div>
        ) : null}

        {error ? (
          <div className={styles.bannerError} role="alert" style={{ marginBottom: 14 }}>
            {error}
          </div>
        ) : null}

        <div className={styles.filterBar}>
          <div className={styles.field}>
            <label htmlFor="pack-events-search" className={styles.label}>
              Search events
            </label>
            <input
              id="pack-events-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by event name, slug, series key, or draft..."
              className={styles.input}
            />
          </div>
          <div className={styles.field}>
            <label htmlFor="pack-events-status" className={styles.label}>
              Status
            </label>
            <select
              id="pack-events-status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className={styles.select}
            >
              {STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {filteredEvents.length === 0 ? (
          <div className={styles.emptyState}>
            {events.length === 0
              ? 'No Pack Opener events created yet. Click "Create Event for Pack Opener" to publish Revision v1.'
              : 'No events match your current search or status filter.'}
          </div>
        ) : (
          <div className={styles.tableWrapper}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Event</th>
                  <th>Draft</th>
                  <th>Status</th>
                  <th>Schedule</th>
                  <th>Pool Counts</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredEvents.map((ev) => {
                  const sourceMeta = getSourceBadgeMeta(ev.source);
                  const counts = ev.poolCounts || { A: 0, B: 0, C: 0, maxOvr: 0 };
                  const revNumber = ev.activeRevision?.revisionNumber ?? null;
                  const startLabel = formatUtcDate(ev.startAt) || 'No start date';
                  const endLabel = formatUtcDate(ev.expiresAt) || 'No end date';
                  const isPaused = String(ev.status || '').toLowerCase() === 'paused';

                  return (
                    <tr key={ev.id}>
                      <td>
                        <Link href={`/admin/pack-opener/${ev.id}`} className={styles.cellPrimary} style={{ textDecoration: 'none' }}>
                          {ev.name}
                        </Link>
                        <span className={styles.cellMeta}>
                          slug: {ev.slug} · series: {ev.eventSeriesKey}
                        </span>
                        <div className={styles.metaRow}>
                          <span className={styles.sourceBadge}>{sourceMeta.label}</span>
                          {revNumber ? <span className={styles.badge}>Rev v{revNumber}</span> : null}
                          {ev.sourcePlayerEvent ? (() => {
                            const sourceNames = parseSourceEventNames(ev.sourcePlayerEvent);
                            const label = sourceNames.length > 1
                              ? `Source: ${sourceNames[0]} +${sourceNames.length - 1} more`
                              : `Source: ${sourceNames[0] || ev.sourcePlayerEvent}`;
                            return (
                              <span
                                className={styles.badge}
                                title={sourceNames.join(', ')}
                              >
                                {label}
                              </span>
                            );
                          })() : null}
                        </div>
                      </td>

                      <td>
                        <span className={styles.draftBadge}>{formatDraftLabel(ev.draftLetter)}</span>
                      </td>

                      <td>
                        <span className={getStatusClass(ev.status)}>
                          {formatStatusLabel(ev.status)}
                        </span>
                        {isPaused && ev.pauseReason ? (
                          <span className={styles.cellMeta}>{ev.pauseReason}</span>
                        ) : null}
                        {!isAdmin && isPaused ? (
                          <span className={styles.cellMeta}>Read-only (admin required to resume)</span>
                        ) : null}
                      </td>

                      <td className={styles.numCell}>
                        <div>{startLabel}</div>
                        <span className={styles.cellMeta}>to {endLabel}</span>
                      </td>

                      <td className={styles.numCell}>
                        <div>
                          A: <strong>{counts.A}</strong> · B: <strong>{counts.B}</strong> · C: <strong>{counts.C}</strong>
                        </div>
                        <span className={styles.cellMeta}>
                          Total: {counts.A + counts.B + counts.C}
                          {counts.maxOvr > 0 ? ` · Max OVR: ${counts.maxOvr}` : ''}
                        </span>
                      </td>

                      <td>
                        <div className={styles.actionBar}>
                          <Link
                            href={`/admin/pack-opener/${ev.id}`}
                            className={`${styles.buttonLink} ${styles.buttonSmall}`}
                          >
                            Edit / Rev v{(revNumber || 0) + 1}
                          </Link>
                          {isAdmin ? (
                            isPaused ? (
                              <button
                                type="button"
                                className={`${styles.buttonSuccess} ${styles.buttonSmall}`}
                                onClick={() => openPauseModal(ev, false)}
                              >
                                Resume
                              </button>
                            ) : (
                              <button
                                type="button"
                                className={`${styles.buttonDanger} ${styles.buttonSmall}`}
                                onClick={() => openPauseModal(ev, true)}
                              >
                                Pause
                              </button>
                            )
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {pauseModal && isAdmin ? (
        <div
          className={styles.modalBackdrop}
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) closePauseModal();
          }}
        >
          <div
            className={styles.modalCard}
            role="dialog"
            aria-modal="true"
            aria-labelledby="pause-modal-title"
          >
            <h3 id="pause-modal-title" className={styles.modalTitle}>
              {pauseModal.nextPaused ? 'Emergency Pause Draft' : 'Resume Draft'}
            </h3>
            <p className={styles.modalBody}>
              {pauseModal.nextPaused ? (
                <>
                  Pause <strong>{pauseModal.event.name}</strong> immediately. Pack openings will return a paused error until an admin resumes this draft.
                </>
              ) : (
                <>
                  Resume <strong>{pauseModal.event.name}</strong>. If the event end date has already passed, it will automatically transition to <strong>archived</strong>.
                </>
              )}
            </p>

            {pauseModal.nextPaused ? (
              <div className={styles.field}>
                <label htmlFor="pause-reason-input" className={styles.label}>
                  Pause reason (shown to users, optional)
                </label>
                <textarea
                  ref={reasonInputRef}
                  id="pause-reason-input"
                  value={pauseReason}
                  maxLength={MAX_PAUSE_REASON_LENGTH}
                  onChange={(e) => setPauseReason(e.target.value)}
                  placeholder="e.g. Updating Pool A card lineup after balance check."
                  className={styles.textarea}
                />
                <span className={styles.hint}>
                  {pauseReason.length} / {MAX_PAUSE_REASON_LENGTH} characters
                </span>
              </div>
            ) : null}

            {pauseError ? (
              <div className={styles.bannerError} role="alert">
                {pauseError}
              </div>
            ) : null}

            <div className={styles.modalActions}>
              <button
                type="button"
                className={styles.buttonSecondary}
                disabled={pauseSubmitting}
                onClick={closePauseModal}
              >
                Cancel
              </button>
              <button
                ref={resumeButtonRef}
                type="button"
                className={pauseModal.nextPaused ? styles.buttonDanger : styles.buttonSuccess}
                disabled={pauseSubmitting}
                onClick={handleConfirmPauseToggle}
              >
                {pauseSubmitting
                  ? (pauseModal.nextPaused ? 'Pausing...' : 'Resuming...')
                  : (pauseModal.nextPaused ? 'Confirm Pause' : 'Confirm Resume')}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
