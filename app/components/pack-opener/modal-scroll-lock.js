let activeLocks = 0;
let originalOverflow = '';

/**
 * Ref-counted body scroll lock shared across pack-opener modals so stacked
 * dialogs (e.g. SharePullModal over PackRevealModal) never clobber or strand
 * `document.body.style.overflow = 'hidden'`.
 */
export function lockBodyScroll() {
  if (typeof document === 'undefined' || !document.body) {
    return () => {};
  }

  if (activeLocks === 0) {
    originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  activeLocks += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeLocks = Math.max(0, activeLocks - 1);
    if (activeLocks === 0 && typeof document !== 'undefined' && document.body) {
      document.body.style.overflow = originalOverflow;
      originalOverflow = '';
    }
  };
}
