/**
 * Folded heading ids per document in `localStorage`, under the key
 * `${storageKeyPrefix}${documentId}` (both `HeadingFold` options).
 */
export function loadFoldedIds(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === "string"));
  } catch {
    return new Set();
  }
}

export function saveFoldedIds(key: string, foldedIds: Set<string>): void {
  try {
    if (foldedIds.size === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify([...foldedIds]));
    }
  } catch {
    // localStorage may be full or unavailable
  }
}
