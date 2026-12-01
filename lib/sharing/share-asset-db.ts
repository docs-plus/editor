/**
 * The `/s/` view's image cache in IndexedDB (image store P4.3+): its name
 * and limits, in a module of their own so the privacy page's "Delete
 * offline copies" and the `NEXT_PUBLIC_OFFLINE_CACHE=0` kill switch can
 * delete it without loading the share view.
 */
export const SHARE_ASSET_DB = "tinydocy-share-assets";

/** Unused this long, a cached image is dropped (as offline document copies are). */
export const SHARE_ASSET_MAX_AGE_DAYS = 14;
/** At most this many images… */
export const SHARE_ASSET_MAX_ENTRIES = 200;
/** …and this many bytes; the least recently used go first. */
export const SHARE_ASSET_MAX_BYTES = 64 * 1024 * 1024;

/** Deletes the whole cache. Never throws; resolves once done or blocked. */
export function deleteShareAssetCache(
  factory: IDBFactory | undefined = typeof indexedDB === "undefined"
    ? undefined
    : indexedDB,
): Promise<void> {
  if (!factory) return Promise.resolve();
  return new Promise((resolve) => {
    try {
      const request = factory.deleteDatabase(SHARE_ASSET_DB);
      request.onsuccess = () => resolve();
      request.onerror = () => resolve();
      // A share view still has it open: it goes when that tab closes.
      request.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}
