/**
 * A `localStorage` stand-in over a Map: each test gets its own, where
 * happy-dom's `localStorage` is shared by every file in the process.
 * `broken` throws on every access, like blocked site data.
 */
export function memoryStorage(broken = false) {
  const values = new Map<string, string>();
  const guard = () => {
    if (broken) throw new DOMException("denied", "SecurityError");
  };
  return {
    values,
    get length() {
      guard();
      return values.size;
    },
    key(index: number) {
      guard();
      return [...values.keys()][index] ?? null;
    },
    getItem(key: string) {
      guard();
      return values.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      guard();
      values.set(key, value);
    },
    removeItem(key: string) {
      guard();
      values.delete(key);
    },
  };
}
