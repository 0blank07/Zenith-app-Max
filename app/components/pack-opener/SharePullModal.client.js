'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { formatCardSourceLabel } from '../../../src/lib/pack-opener/constants.mjs';
import { getPlayerCardVariant } from '../player-detail-utils';
import {
  EXPORT_FALLBACK_CARD_URL,
  EXPORT_FALLBACK_PLAYER_URL,
  normalizeExportAssetUrl
} from '../squad-export-media';
import { formatOddsCombined, normalizeCardData } from './CardActionLinks';
import { lockBodyScroll } from './modal-scroll-lock';
import styles from './PackOpener.module.css';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ');

const SHARE_BASE_URL = 'https://zenithfcm.com/tools/pack-opener';
const IMAGE_WAIT_TIMEOUT_MS = 4000;

function getFocusableElements(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null || el === document.activeElement
  );
}

function formatPoolLabel(pool) {
  const normalized = String(pool || '').toUpperCase();
  if (normalized === 'A') return 'Pool A';
  if (normalized === 'B') return 'Pool B';
  if (normalized === 'C') return 'Pool C';
  if (normalized === 'MAX') return 'Max OVR';
  if (normalized === 'ET') return 'Extra Time';
  return '';
}

function getPoolBadgeClass(pool) {
  const normalized = String(pool || '').toUpperCase();
  if (normalized === 'A' || normalized === 'MAX') return styles.poolBadgeA;
  if (normalized === 'B') return styles.poolBadgeB;
  if (normalized === 'ET') return styles.poolBadgeET;
  return styles.poolBadgeC;
}

function formatAvgPulls(stats) {
  const cycles = Number(stats?.aCyclesCompleted) || 0;
  const direct = stats?.avgPullsToA;
  if (Number.isFinite(direct) && direct > 0) {
    return direct.toFixed(1).replace(/\.0$/, '');
  }
  if (cycles > 0) {
    const sum = Number(stats?.sumPullsToA) || 0;
    if (sum > 0) return (sum / cycles).toFixed(1).replace(/\.0$/, '');
  }
  return '—';
}

function buildSafeFilename(name, ovr) {
  const slug = String(name || 'pull')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32) || 'pull';
  return `zenithfcm_${slug}_${ovr || 0}.png`;
}

function waitForShowcaseImages(container) {
  if (!container) return Promise.resolve();
  const images = Array.from(container.querySelectorAll('img'));
  if (images.length === 0) return Promise.resolve();

  const waitOne = (img) => new Promise((resolve) => {
    const fallback = img.dataset.exportFallback || '';
    const applyFallbackOrHide = () => {
      if (fallback && img.getAttribute('src') !== fallback) {
        img.src = fallback;
        resolve();
        return;
      }
      if (!fallback) {
        img.style.visibility = 'hidden';
      }
      resolve();
    };

    if (img.complete) {
      if (img.naturalWidth <= 0) {
        applyFallbackOrHide();
      } else {
        resolve();
      }
      return;
    }

    let settled = false;
    const finish = (failed) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      img.removeEventListener('load', onLoad);
      img.removeEventListener('error', onError);
      if (failed) applyFallbackOrHide();
      else resolve();
    };
    const onLoad = () => finish(false);
    const onError = () => finish(true);
    const timer = window.setTimeout(() => finish(img.naturalWidth <= 0), IMAGE_WAIT_TIMEOUT_MS);

    img.addEventListener('load', onLoad, { once: true });
    img.addEventListener('error', onError, { once: true });
  });

  return Promise.all(images.map(waitOne));
}

export default function SharePullModal({
  open = false,
  card = null,
  stats = null,
  onClose,
  onMenuClick
}) {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef(null);
  const closeBtnRef = useRef(null);
  const showcaseRef = useRef(null);
  const prevFocusRef = useRef(null);
  const cachedBlobRef = useRef({ key: '', blob: null });
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onMenuClickRef = useRef(onMenuClick);
  onMenuClickRef.current = onMenuClick;

  const normalized = useMemo(() => normalizeCardData(card), [card]);
  const cardKey = `${normalized.playerId}:${normalized.ovr}:${normalized.baseOddsPpm ?? ''}:${normalized.effectiveOddsPpm ?? ''}:${normalized.pool}`;

  const [bgFailed, setBgFailed] = useState(false);
  const [playerFailed, setPlayerFailed] = useState(false);
  const [hiddenFlags, setHiddenFlags] = useState(() => new Set());
  const [isExporting, setIsExporting] = useState(false);
  const [activeAction, setActiveAction] = useState('');
  const [feedback, setFeedback] = useState({ kind: '', text: '' });

  // Reset fallback and cached blob state whenever card changes or modal reopens.
  useEffect(() => {
    setBgFailed(false);
    setPlayerFailed(false);
    setHiddenFlags(new Set());
    setFeedback({ kind: '', text: '' });
    setActiveAction('');
    cachedBlobRef.current = { key: '', blob: null };
  }, [open, cardKey]);

  // Body scroll lock, Escape closing, focus trap, and focus save/restore.
  useEffect(() => {
    if (!open || !card) return undefined;

    prevFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const releaseScrollLock = lockBodyScroll();

    const focusTimer = window.setTimeout(() => {
      closeBtnRef.current?.focus();
    }, 0);

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (typeof onMenuClickRef.current === 'function') onMenuClickRef.current();
        onCloseRef.current?.();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusables = getFocusableElements(dialogRef.current);
      if (focusables.length === 0) {
        event.preventDefault();
        dialogRef.current.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (!dialogRef.current.contains(active) || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!dialogRef.current.contains(active) || active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      releaseScrollLock();
      if (prevFocusRef.current && prevFocusRef.current.isConnected) {
        prevFocusRef.current.focus();
      }
      prevFocusRef.current = null;
    };
  }, [card, open]);

  const hideFlag = (flagKey) => {
    setHiddenFlags((prev) => {
      if (prev.has(flagKey)) return prev;
      const next = new Set(prev);
      next.add(flagKey);
      return next;
    });
  };

  const renderShowcaseBlob = useCallback(async () => {
    if (cachedBlobRef.current.key === cardKey && cachedBlobRef.current.blob) {
      return cachedBlobRef.current.blob;
    }
    const target = showcaseRef.current;
    if (!target) {
      throw new Error('Share preview is not ready.');
    }

    await waitForShowcaseImages(target);

    // Measure live image natural ratios before cloning so html2canvas receives
    // exact pixel boxes instead of relying on partial object-fit / cqi support.
    const liveArtMetrics = new Map();
    const frameEl = target.querySelector('[data-art-frame="true"]');
    const frameW = frameEl ? frameEl.clientWidth || 144 : 144;
    const frameH = frameEl ? frameEl.clientHeight || 192 : 192;
    target.querySelectorAll('img[data-art-role]').forEach((img) => {
      const role = img.dataset.artRole;
      if (!role || !img.naturalWidth || !img.naturalHeight) return;
      const boxW = img.clientWidth || frameW;
      const boxH = img.clientHeight || frameH;
      const fit = img.dataset.artFit || 'cover';
      const natW = img.naturalWidth;
      const natH = img.naturalHeight;
      const scale = fit === 'contain'
        ? Math.min(boxW / natW, boxH / natH)
        : Math.max(boxW / natW, boxH / natH);
      const drawW = natW * scale;
      const drawH = natH * scale;
      const centerX = role === 'bg' || role === 'player' ? frameW / 2 : null;
      const centerY = role === 'bg' || role === 'player' ? frameH / 2 : null;
      liveArtMetrics.set(role, {
        drawW,
        drawH,
        left: centerX !== null ? centerX - drawW / 2 : null,
        top: centerY !== null ? centerY - drawH / 2 : null,
        boxW,
        boxH
      });
    });

    const targetRect = target.getBoundingClientRect();
    const exportW = Math.ceil(target.offsetWidth || targetRect.width || 600);
    const exportH = Math.ceil(target.offsetHeight || targetRect.height || 360);

    const html2canvas = (await import('html2canvas')).default;
    const canvas = await html2canvas(target, {
      backgroundColor: '#0B1016',
      scale: 2,
      useCORS: true,
      allowTaint: false,
      logging: false,
      scrollX: 0,
      scrollY: 0,
      width: exportW,
      height: exportH,
      windowWidth: Math.max(exportW, 800),
      windowHeight: Math.max(exportH, 600),
      onclone: (_clonedDoc, clonedTarget) => {
        clonedTarget.style.boxShadow = 'none';
        clonedTarget.style.margin = '0';
        clonedTarget.style.width = `${exportW}px`;
        clonedTarget.style.maxWidth = `${exportW}px`;
        clonedTarget.querySelectorAll('img[data-art-role]').forEach((clonedImg) => {
          const role = clonedImg.dataset.artRole;
          const m = role ? liveArtMetrics.get(role) : null;
          if (!m) return;
          clonedImg.style.maxWidth = 'none';
          clonedImg.style.maxHeight = 'none';
          clonedImg.style.objectFit = 'fill';
          clonedImg.style.transform = 'none';
          if (m.left !== null && m.top !== null) {
            clonedImg.style.width = `${m.drawW}px`;
            clonedImg.style.height = `${m.drawH}px`;
            clonedImg.style.left = `${m.left}px`;
            clonedImg.style.top = `${m.top}px`;
          } else {
            // Preserve natural aspect ratio for nation/league/club badges inside their 18x18 slot.
            clonedImg.style.width = `${m.drawW}px`;
            clonedImg.style.height = `${m.drawH}px`;
            clonedImg.style.marginLeft = `${(m.boxW - m.drawW) / 2}px`;
            clonedImg.style.marginTop = `${(m.boxH - m.drawH) / 2}px`;
          }
        });
      }
    });

    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) resolve(result);
        else reject(new Error('Could not encode showcase PNG.'));
      }, 'image/png');
    });

    cachedBlobRef.current = { key: cardKey, blob };
    return blob;
  }, [cardKey]);

  const shareSourceLabel = normalized.sourceLabel || (
    normalized.acquiredVia
      ? formatCardSourceLabel({ acquiredVia: normalized.acquiredVia, eventName: normalized.eventName })
      : 'ZenithFCM Pack Opener'
  );

  const shareText = useMemo(() => {
    const bits = [`Just pulled ${normalized.ovr > 0 ? `${normalized.ovr} OVR ` : ''}${normalized.name}`];
    if (normalized.position) bits[0] += ` (${normalized.position})`;
    if (normalized.baseOddsPpm) {
      bits.push(`Base odds: ${formatOddsCombined(normalized.baseOddsPpm)}`);
    }
    bits.push('on ZenithFCM FC Mobile Pack Opener!');
    return bits.join(' · ');
  }, [normalized.baseOddsPpm, normalized.name, normalized.ovr, normalized.position]);

  const copyFallbackText = async () => {
    if (!navigator?.clipboard?.writeText) {
      return false;
    }
    try {
      await navigator.clipboard.writeText(`${shareText}\n${SHARE_BASE_URL}`);
      return true;
    } catch {
      return false;
    }
  };

  const handleDownloadPng = async () => {
    if (isExporting) return;
    if (typeof onMenuClick === 'function') onMenuClick();
    setIsExporting(true);
    setActiveAction('download');
    setFeedback({ kind: '', text: '' });

    try {
      const blob = await renderShowcaseBlob();
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = buildSafeFilename(normalized.name, normalized.ovr);
        document.body.appendChild(link);
        link.click();
        link.remove();
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      setFeedback({ kind: 'success', text: 'PNG downloaded!' });
    } catch {
      setFeedback({
        kind: 'error',
        text: 'Could not export PNG right now. Try copying the share link instead.'
      });
    } finally {
      setIsExporting(false);
      setActiveAction('');
    }
  };

  const handleCopyForDiscord = async () => {
    if (isExporting) return;
    if (typeof onMenuClick === 'function') onMenuClick();
    setIsExporting(true);
    setActiveAction('copy');
    setFeedback({ kind: '', text: '' });

    try {
      const canWriteImage = (
        typeof ClipboardItem !== 'undefined'
        && typeof navigator !== 'undefined'
        && typeof navigator.clipboard?.write === 'function'
      );

      if (canWriteImage) {
        try {
          const blob = await renderShowcaseBlob();
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          setFeedback({ kind: 'success', text: 'PNG copied — ready to paste into Discord!' });
          return;
        } catch {
          // Fall through cleanly to copying text + link when browser blocks ClipboardItem PNG.
        }
      }

      const textCopied = await copyFallbackText();
      if (textCopied) {
        setFeedback({
          kind: 'success',
          text: 'Image clipboard unavailable — pull text and link copied instead!'
        });
      } else {
        setFeedback({
          kind: 'error',
          text: 'Clipboard access was blocked. Use Download PNG or a share button below.'
        });
      }
    } finally {
      setIsExporting(false);
      setActiveAction('');
    }
  };

  if (!open || !card || !normalized.playerId) {
    return null;
  }

  const s = normalized.snapshot;
  const variant = getPlayerCardVariant(s);
  const bgUrl = !bgFailed ? (normalizeExportAssetUrl(s.cardBackground) || EXPORT_FALLBACK_CARD_URL) : EXPORT_FALLBACK_CARD_URL;
  const playerUrl = !playerFailed
    ? (normalizeExportAssetUrl(s.playerImage) || EXPORT_FALLBACK_PLAYER_URL)
    : EXPORT_FALLBACK_PLAYER_URL;
  const nationUrl = s.nationFlag && !hiddenFlags.has('nation') ? normalizeExportAssetUrl(s.nationFlag) : '';
  const clubUrl = s.clubFlag && !hiddenFlags.has('club') ? normalizeExportAssetUrl(s.clubFlag) : '';
  const leagueUrl = variant === 'normal' && s.leagueImage && !hiddenFlags.has('league')
    ? normalizeExportAssetUrl(s.leagueImage)
    : '';

  const poolLabel = formatPoolLabel(normalized.pool);
  const telegramHref = `https://t.me/share/url?url=${encodeURIComponent(SHARE_BASE_URL)}&text=${encodeURIComponent(shareText)}`;
  const whatsappHref = `https://wa.me/?text=${encodeURIComponent(`${shareText} ${SHARE_BASE_URL}`)}`;
  const twitterHref = `https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(SHARE_BASE_URL)}`;

  return (
    <div
      className={`${styles.modalBackdrop} ${styles.shareModalBackdrop}`}
      role="presentation"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          if (typeof onMenuClick === 'function') onMenuClick();
          onClose?.();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        className={`${styles.modalDialog} ${styles.shareDialog}`}
      >
        <header className={styles.etModalHeader}>
          <div>
            <h2 id={titleId} className={styles.etModalTitle}>Share Pull Card</h2>
            <p id={descId} className={styles.etModalSubtitle}>
              Export a PNG showcase card or share your pull directly.
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className={styles.revealCloseBtn}
            aria-label="Close share modal"
            onClick={() => {
              if (typeof onMenuClick === 'function') onMenuClick();
              onClose?.();
            }}
          >
            Close
          </button>
        </header>

        <div className={styles.shareBody}>
          {/* Styled ZenithFCM pull showcase card captured by html2canvas */}
          <div className={styles.sharePreviewScroll}>
            <div ref={showcaseRef} className={styles.shareShowcaseCard}>
              <div className={styles.shareCardHeader}>
                <div className={styles.shareBrandWrap}>
                  <span className={styles.shareBrandMark}>ZENITHFCM</span>
                  <span className={styles.shareBrandSub}>FC Mobile Pack Opener</span>
                </div>
                <span className={styles.shareShowcasePill}>Pull Showcase</span>
              </div>

              <div className={styles.shareCardMain}>
                <div className={styles.shareCardArtFrame} data-art-frame="true">
                  <img
                    src={bgUrl}
                    alt=""
                    className={styles.cardArtBg}
                    data-art-role="bg"
                    data-art-fit="cover"
                    crossOrigin="anonymous"
                    referrerPolicy="no-referrer"
                    loading="eager"
                    decoding="sync"
                    data-export-fallback={EXPORT_FALLBACK_CARD_URL}
                    onError={() => setBgFailed(true)}
                  />
                  <img
                    src={playerUrl}
                    alt={normalized.name}
                    className={styles.cardArtPlayer}
                    data-art-role="player"
                    data-art-fit="contain"
                    crossOrigin="anonymous"
                    referrerPolicy="no-referrer"
                    loading="eager"
                    decoding="sync"
                    data-export-fallback={EXPORT_FALLBACK_PLAYER_URL}
                    onError={() => setPlayerFailed(true)}
                  />
                  <div
                    className={styles.shareArtOvr}
                    style={{ color: s.colorRating || '#FFFFFF' }}
                  >
                    {normalized.ovr || '--'}
                  </div>
                  <div
                    className={styles.shareArtPos}
                    style={{ color: s.colorPosition || '#FFFFFF' }}
                  >
                    {normalized.position || 'FC'}
                  </div>
                  <div
                    className={styles.shareArtName}
                    style={{ color: s.colorName || '#FFFFFF' }}
                  >
                    {normalized.name}
                  </div>
                  {nationUrl ? (
                    <img
                      src={nationUrl}
                      alt={s.nation || 'Nation'}
                      className={`${styles.shareArtFlag} ${
                        variant === 'normal' ? styles.shareArtNationNormal : styles.shareArtNationHero
                      }`}
                      data-art-role="nation"
                      data-art-fit="contain"
                      crossOrigin="anonymous"
                      referrerPolicy="no-referrer"
                      loading="eager"
                      decoding="sync"
                      onError={() => hideFlag('nation')}
                    />
                  ) : null}
                  {leagueUrl ? (
                    <img
                      src={leagueUrl}
                      alt={s.league || 'League'}
                      className={`${styles.shareArtFlag} ${styles.shareArtLeagueNormal}`}
                      data-art-role="league"
                      data-art-fit="contain"
                      crossOrigin="anonymous"
                      referrerPolicy="no-referrer"
                      loading="eager"
                      decoding="sync"
                      onError={() => hideFlag('league')}
                    />
                  ) : null}
                  {clubUrl ? (
                    <img
                      src={clubUrl}
                      alt={s.club || 'Club'}
                      className={`${styles.shareArtFlag} ${
                        variant === 'normal' ? styles.shareArtClubNormal : styles.shareArtClubHero
                      }`}
                      data-art-role="club"
                      data-art-fit="contain"
                      crossOrigin="anonymous"
                      referrerPolicy="no-referrer"
                      loading="eager"
                      decoding="sync"
                      onError={() => hideFlag('club')}
                    />
                  ) : null}
                </div>

                <div className={styles.shareCardMetaCol}>
                  <h3 className={styles.sharePlayerName}>{normalized.name}</h3>
                  <p className={styles.sharePlayerSub}>
                    {normalized.ovr > 0 ? `${normalized.ovr} OVR` : 'Featured Pull'}
                    {normalized.position ? ` · ${normalized.position}` : ''}
                    {normalized.club ? ` · ${normalized.club}` : ''}
                  </p>

                  <div className={styles.shareBadgeRow}>
                    {poolLabel ? (
                      <span className={`${styles.poolMiniTag} ${getPoolBadgeClass(normalized.pool)}`}>
                        {poolLabel}
                      </span>
                    ) : null}
                    <span className={styles.shareSourcePill}>{shareSourceLabel}</span>
                  </div>

                  {(normalized.baseOddsPpm || normalized.effectiveOddsPpm) ? (
                    <div className={styles.shareOddsGrid}>
                      {normalized.baseOddsPpm ? (
                        <div className={styles.shareOddsBox}>
                          <span className={styles.shareOddsLabel}>Base Odds</span>
                          <span className={styles.shareOddsValue}>
                            {formatOddsCombined(normalized.baseOddsPpm)}
                          </span>
                        </div>
                      ) : null}
                      {normalized.effectiveOddsPpm ? (
                        <div className={styles.shareOddsBox}>
                          <span className={styles.shareOddsLabel}>Effective Odds</span>
                          <span className={styles.shareOddsValueTeal}>
                            {formatOddsCombined(normalized.effectiveOddsPpm)}
                          </span>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>

              {stats ? (
                <div className={styles.shareStatsStrip}>
                  <div className={styles.shareStatCell}>
                    <span className={styles.shareStatLabel}>Total Pulls</span>
                    <span className={styles.shareStatVal}>{Number(stats.totalPulls) || 0}</span>
                  </div>
                  <div className={styles.shareStatCell}>
                    <span className={styles.shareStatLabel}>Pool A Hits</span>
                    <span className={styles.shareStatVal}>{Number(stats.poolAHits) || 0}</span>
                  </div>
                  <div className={styles.shareStatCell}>
                    <span className={styles.shareStatLabel}>Best OVR</span>
                    <span className={styles.shareStatVal}>{Number(stats.bestOvr) > 0 ? stats.bestOvr : '—'}</span>
                  </div>
                  <div className={styles.shareStatCell}>
                    <span className={styles.shareStatLabel}>Avg to A</span>
                    <span className={styles.shareStatVal}>{formatAvgPulls(stats)}</span>
                  </div>
                </div>
              ) : null}

              <div className={styles.shareCardFooter}>
                <span className={styles.shareUrlText}>zenithfcm.com/tools/pack-opener</span>
                <span className={styles.shareDisclaimer}>
                  Fan-made simulation tool · Not affiliated with EA Sports or FC Mobile.
                </span>
              </div>
            </div>
          </div>

          {feedback.text ? (
            <div
              className={feedback.kind === 'error' ? styles.openError : styles.inlineInfoNote}
              role={feedback.kind === 'error' ? 'alert' : 'status'}
            >
              {feedback.text}
            </div>
          ) : null}

          <div className={styles.sharePrimaryActions}>
            <button
              type="button"
              className={`${styles.openBtn} ${styles.openBtnPrimary} ${styles.shareActionPrimary}`}
              disabled={isExporting}
              onClick={handleDownloadPng}
            >
              {isExporting && activeAction === 'download' ? 'Generating PNG…' : 'Download PNG'}
            </button>
            <button
              type="button"
              className={`${styles.openBtn} ${styles.shareActionPrimary}`}
              disabled={isExporting}
              onClick={handleCopyForDiscord}
            >
              {isExporting && activeAction === 'copy' ? 'Copying…' : 'Copy Image / Link (Discord)'}
            </button>
          </div>

          <div className={styles.shareSocialRow}>
            <a
              href={telegramHref}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.shareSocialBtn}
              onClick={() => { if (typeof onMenuClick === 'function') onMenuClick(); }}
            >
              Telegram
            </a>
            <a
              href={whatsappHref}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.shareSocialBtn}
              onClick={() => { if (typeof onMenuClick === 'function') onMenuClick(); }}
            >
              WhatsApp
            </a>
            <a
              href={twitterHref}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.shareSocialBtn}
              onClick={() => { if (typeof onMenuClick === 'function') onMenuClick(); }}
            >
              X (Twitter)
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
