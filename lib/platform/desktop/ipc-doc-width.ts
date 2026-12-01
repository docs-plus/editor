import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import type { DocWidthStore } from "@/lib/prefs/doc-width";

/**
 * The desktop's `DocWidthStore` (preferences design §5.8): `doc_view`
 * through `view.get` and `view.setWidth`. Main validates the width and
 * lets only the window holding the document write it.
 */
export function createIpcDocWidthStore(bridge: TinydocyBridge): DocWidthStore {
  return {
    async read(docId) {
      const result = await bridge.invoke("view.get", { docId });
      if (!result.ok) throw new Error(result.error.code);
      return result.value.width;
    },
    async write(docId, width) {
      const result = await bridge.invoke("view.setWidth", { docId, width });
      if (!result.ok) throw new Error(result.error.code);
    },
  };
}
