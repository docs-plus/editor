/**
 * `ShareBridge` (Live): the `share.*` calls and events the sharing UI
 * (`useLiveShare`) and flow (`live-share.ts`) use. Desktop answers them in
 * main, over IPC (`TinydocyBridge`); the web library answers them in the
 * page (`lib/platform/web/library/web-share-host.ts`, W10).
 *
 * Types only: no runtime imports.
 */
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";

export type ShareBridge = Pick<TinydocyBridge, "invoke" | "on">;
