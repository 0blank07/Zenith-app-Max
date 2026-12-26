let activeLocks = 0;
let originalBodyOverflow = '';
let originalHtmlOverflow = '';

/**
 * Ref-counted scroll lock shared across pack-opener modals so stacked
 * dialogs (e.g. SharePullModal over PackRevealModal) never clobber or strand
 * `overflow: hidden` on `html`/`body` (prevents outer scrollbar shift).
 */
export function lockBodyScroll() {
  if (typeof document === 'undefined' || !document.body) {
    return () => {};
  }

  if (activeLocks === 0) {
    originalBodyOverflow = document.body.style.overflow;
    originalHtmlOverflow = document.documentElement ? document.documentElement.style.overflow : '';
    document.body.style.overflow = 'hidden';
    if (document.documentElement) {
      document.documentElement.style.overflow = 'hidden';
    }
  }
  activeLocks += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeLocks = Math.max(0, activeLocks - 1);
    if (activeLocks === 0 && typeof document !== 'undefined' && document.body) {
      document.body.style.overflow = originalBodyOverflow;
      if (document.documentElement) {
        document.documentElement.style.overflow = originalHtmlOverflow;
      }
      originalBodyOverflow = '';
      originalHtmlOverflow = '';
    }
  };
}
