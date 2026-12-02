"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

import {
  closeSlash,
  getSlashState,
  type SlashState,
} from "@/extensions/slash-trigger/slash-trigger";
import { lazyWithMessages } from "@/lib/i18n/lazy-messages";

import type { SurfaceProps } from "./types";

type SlashMenuModule = typeof import("./slash/slash-menu");

let loaded: SlashMenuModule | null = null;
let loading: Promise<SlashMenuModule> | null = null;

/**
 * The menu chunk. One fetch at a time; a failed one clears, so the next
 * "/" tries again. (Before E's engine lands, Diagram is one row that runs
 * at once; its templates join once the engine is in.)
 */
const importSlashMenu = lazyWithMessages(
  // Its rows are registry actions, with their labels and reasons.
  ["slash", "menus", "actions", "reasons"],
  () => import("./slash/slash-menu"),
);
const loadSlashMenu = () =>
  (loading ??= importSlashMenu()
    // The ICU formatter its announcements need, before the first render.
    .then((module) => module.loadFormatter().then(() => module))
    .then(
      (module) => (loaded = module),
      (error: unknown) => {
        loading = null;
        throw error;
      },
    ));

const CLOSED: SlashState = { open: false };

/**
 * The "/" block menu's host (eager, small). Renders the lazy menu while
 * the trigger's state is open. It follows the editor's own events:
 * `transaction` (the state can only change there) and `update`, which
 * `setEditable` emits without a transaction, so a document turning
 * read-only closes the menu. The chunk is fetched when the browser is
 * idle after the host mounts, and at the latest on the first "/"; a chunk
 * that does not load shows nothing (the "/" stays text) and the next "/"
 * tries again. A failed load is fetched once more at once: a "/" typed
 * while an earlier fetch was still failing (the runtime retries a chunk
 * once, later) joined that fetch, and nothing else would retry while the
 * menu stays open. The menu renders directly once loaded, never through
 * `lazy()`, whose first render suspends even for a cached chunk (A13). The
 * polite live region lives here for the editor's whole life, so the
 * menu's first announcement is read.
 */
export function SlashMenuHost({ editor = null }: SurfaceProps) {
  const [status, setStatus] = useState("");
  const [, setLoaded] = useState(loaded);
  const state = useSyncExternalStore(
    (listener) => {
      if (!editor) return () => undefined;
      const update = () => {
        if (!editor.isEditable) closeSlash(editor);
        listener();
      };
      editor.on("transaction", listener);
      editor.on("update", update);
      return () => {
        editor.off("transaction", listener);
        editor.off("update", update);
      };
    },
    () => (editor ? getSlashState(editor) : CLOSED),
    () => CLOSED,
  );
  const open = editor && state.open ? state : null;

  useEffect(() => {
    if (loaded) return;
    const load = () =>
      loadSlashMenu()
        .catch(loadSlashMenu)
        .then(setLoaded, () => undefined);
    if (open) load();
    else (window.requestIdleCallback ?? setTimeout)(load);
  }, [open]);

  const Menu = loaded?.SlashMenu;
  return (
    <>
      <div role="status" className="sr-only" data-slash-status="">
        {open ? status : ""}
      </div>
      {open && Menu && editor ? (
        <Menu editor={editor} state={open} announce={setStatus} />
      ) : null}
    </>
  );
}
