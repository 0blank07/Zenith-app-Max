'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_INVENTORY_ITEMS } from '../../../src/lib/pack-opener/constants.mjs';
import { importGuestCollectionRequest } from './api-client';
import { GUEST_STATE_STORAGE_KEY } from './guest-store';
import styles from './PackOpener.module.css';

function readGuestSnapshotWithoutWriting() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { items: [], pity: {} };
    }
    const rawText = window.localStorage.getItem(GUEST_STATE_STORAGE_KEY);
    if (!rawText) {
      return { items: [], pity: {} };
    }
    const parsed = JSON.parse(rawText);
    const rawInv = Array.isArray(parsed?.inventory) ? parsed.inventory : [];
    const activeItems = rawInv
      .filter((item) => item && typeof item === 'object' && item.id && item.playerId != null && item.deletedAt == null)
      .slice(0, MAX_INVENTORY_ITEMS)
      .map((item) => ({
        playerId: String(item.playerId),
        pool: String(item.pool || 'C').toUpperCase()
      }));
    const rawPity = parsed?.pityByGroup && typeof parsed.pityByGroup === 'object' && !Array.isArray(parsed.pityByGroup)
      ? parsed.pityByGroup
      : {};
    return { items: activeItems, pity: rawPity };
  } catch {
    return { items: [], pity: {} };
  }
}

function clearStoredGuestState() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(GUEST_STATE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage removal errors in restricted browsing contexts.
  }
}

export default function GuestImportBanner({
  authenticated = false,
  serverStateLoaded = false,
  wallet = null,
  stats = null,
  onImportSuccess,
  onMenuClick
}) {
  const [guestSnapshot, setGuestSnapshot] = useState({ items: [], pity: {} });
  const [checkedStorage, setCheckedStorage] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [alreadyMigratedError, setAlreadyMigratedError] = useState(false);
  const [successMsg, setSuccessMsg] = useState('');

  const isImportingRef = useRef(false);

  useEffect(() => {
    if (!authenticated) {
      setGuestSnapshot({ items: [], pity: {} });
      setCheckedStorage(false);
      setErrorMsg('');
      setAlreadyMigratedError(false);
      setSuccessMsg('');
      return;
    }
    setGuestSnapshot(readGuestSnapshotWithoutWriting());
    setCheckedStorage(true);
  }, [authenticated]);

  const handleImport = useCallback(async () => {
    if (isImportingRef.current || guestSnapshot.items.length === 0) return;
    isImportingRef.current = true;
    setIsImporting(true);
    setErrorMsg('');

    try {
      if (typeof onMenuClick === 'function') onMenuClick();
      // Server verifies the signed zenith_pack_guest cookie; never send vouchers or bonus flags.
      const res = await importGuestCollectionRequest({
        guestItems: guestSnapshot.items,
        guestPity: guestSnapshot.pity
      });

      if (!res.ok) {
        if (res.code === 'ALREADY_MIGRATED') {
          setAlreadyMigratedError(true);
          setErrorMsg('This account has already imported a guest collection.');
        } else {
          setErrorMsg(res.error || 'Could not import your guest collection. Please try again.');
        }
        return;
      }

      clearStoredGuestState();
      setGuestSnapshot({ items: [], pity: {} });

      const importedCount = Number(res.data?.importedCount) || 0;
      const skippedCount = Number(res.data?.skippedCount) || 0;
      setSuccessMsg(
        skippedCount > 0
          ? `Imported ${importedCount} card${importedCount === 1 ? '' : 's'} (${skippedCount} skipped due to cap or missing player data).`
          : `Imported ${importedCount} card${importedCount === 1 ? '' : 's'} to your account.`
      );

      if (typeof onImportSuccess === 'function') {
        await onImportSuccess(res.data);
      }
    } finally {
      isImportingRef.current = false;
      setIsImporting(false);
    }
  }, [guestSnapshot, onImportSuccess, onMenuClick]);

  if (successMsg) {
    return (
      <div className={styles.guestImportBanner} role="status" aria-live="polite">
        <div className={styles.guestImportCopy}>
          <span className={styles.guestImportBadgeSuccess}>Imported</span>
          <span>{successMsg}</span>
        </div>
        <button
          type="button"
          className={styles.ghostBtn}
          onClick={() => setSuccessMsg('')}
        >
          Dismiss
        </button>
      </div>
    );
  }

  const eligibleToShow = (
    authenticated
    && serverStateLoaded
    && checkedStorage
    && !dismissed
    && guestSnapshot.items.length > 0
    && !wallet?.guestMigratedAt
    && (stats?.totalPulls ?? 0) === 0
  );

  if (!eligibleToShow) {
    return null;
  }

  return (
    <div
      className={styles.guestImportBanner}
      role="region"
      aria-label="Import guest collection"
    >
      <div className={styles.guestImportCopy}>
        <div className={styles.guestImportTitleRow}>
          <span className={styles.guestImportBadge}>Guest Save Found</span>
          <strong className={styles.guestImportHeadline}>
            Import your guest collection? Up to 250 cards. Welcome bonus applies once.
          </strong>
        </div>
        <span className={styles.guestImportSub}>
          {guestSnapshot.items.length} local guest card{guestSnapshot.items.length === 1 ? '' : 's'} ready to migrate into your account.
        </span>
        {errorMsg ? (
          <p className={styles.guestImportError} role="alert">{errorMsg}</p>
        ) : null}
      </div>

      <div className={styles.guestImportActions}>
        {!alreadyMigratedError ? (
          <button
            type="button"
            className={`${styles.openBtn} ${styles.openBtnPrimary} ${styles.guestImportBtn}`}
            disabled={isImporting}
            onClick={handleImport}
          >
            {isImporting ? 'Importing…' : 'Import Collection'}
          </button>
        ) : null}
        <button
          type="button"
          className={styles.ghostBtn}
          disabled={isImporting}
          onClick={() => {
            if (typeof onMenuClick === 'function') onMenuClick();
            setDismissed(true);
          }}
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}
