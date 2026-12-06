/**
 * Puts `setItem` in front of this window's `localStorage` until the
 * returned restore: a full or failing store, or a tab that stopped writing.
 * happy-dom's `localStorage` ignores patches to `Storage.prototype` (or its
 * own prototype), so the store itself is swapped for one that delegates.
 */
export function interceptStorageWrites(
  setItem: (real: Storage, key: string, value: string) => void,
): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  const real = globalThis.localStorage;
  const wrapped = {
    get length() {
      return real.length;
    },
    key: (index: number) => real.key(index),
    getItem: (key: string) => real.getItem(key),
    removeItem: (key: string) => real.removeItem(key),
    clear: () => real.clear(),
    setItem: (key: string, value: string) => setItem(real, key, value),
  } satisfies Storage;
  Object.defineProperty(globalThis, "localStorage", {
    value: wrapped,
    configurable: true,
  });
  return () => {
    if (descriptor)
      Object.defineProperty(globalThis, "localStorage", descriptor);
  };
}
