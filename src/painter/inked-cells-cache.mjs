// Cache for the script colour check's inked-cell exclusion mask (paint.mjs).
// When the ink channel starts empty or is waterproof (rewets === false), washes
// never alter it, so reading full-sheet GPU layer thickness on every sitting is
// redundant. Drawing phases, lifts, erases and blots invalidate the cache.

export function createInkedCellsCache({ read, rewets = true, initiallyEmpty = false }) {
  let empty = Boolean(initiallyEmpty);
  let valid = false;
  let value = null;
  return {
    get() {
      if (empty) return null;
      if (!rewets && valid) return value;
      value = read();
      if (!rewets) {
        if (value == null) empty = true;
        valid = true;
      }
      return value;
    },
    invalidate({ mayAddInk = false } = {}) {
      valid = false;
      value = null;
      if (mayAddInk) empty = false;
    },
  };
}
