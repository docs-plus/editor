"use client";

import type { Editor } from "@tiptap/react";
import { useSyncExternalStore } from "react";

import { useRememberedBundle } from "@/extensions/repeat-formatting/bundle-memory";
import { availability } from "@/lib/editor-actions/registry";
import type { AnyAction } from "@/lib/editor-actions/types";
import { useV11EngineReady } from "@/lib/editor-actions/v11-engine-ready";
import { getEditorContextStore } from "@/lib/editor-context/store";
import { reasonText } from "@/lib/i18n/registry-labels";
import {
  readSavedFormats,
  type SavedFormat,
  subscribeSavedFormats,
} from "@/lib/saved-formats";

/**
 * Why an E action cannot run now, or undefined. The reason itself is the
 * snapshot, so the control re-renders exactly when it changes: on store
 * versions (the snapshot moved), on bundle changes (`repeat.apply` reads
 * the remembered bundle, a documented external read) and when the lazy
 * engine lands. Before it lands every E action is available: its run
 * waits for the engine (design pass, principle 4). Never the store's
 * cached `getView` (#380): an E action's state is not a function of the
 * snapshot alone, so a view cached before the engine landed compared
 * equal to the next one and the control never caught up.
 */
export function useEActionReason(
  action: AnyAction,
  editor: Editor,
): string | undefined {
  useRememberedBundle();
  useV11EngineReady();
  const store = getEditorContextStore(editor);
  const reason = () => {
    const enabled = availability(action, store.getContext());
    return enabled === true ? undefined : reasonText(enabled.reason);
  };
  return useSyncExternalStore(store.subscribe, reason, reason);
}

const NO_FORMATS: readonly SavedFormat[] = [];
const getNoFormats = () => NO_FORMATS;

/** Your formats; re-renders on saves, removals and other tabs' writes. */
export function useSavedFormats(): readonly SavedFormat[] {
  return useSyncExternalStore(
    subscribeSavedFormats,
    readSavedFormats,
    getNoFormats,
  );
}
