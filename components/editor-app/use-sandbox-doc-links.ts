"use client";

import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { DOC_LINK_LANDING_KEY } from "@/lib/constants";
import type { LinkHost } from "@/lib/links/link-host-types";
import {
  parseSandboxDocLink,
  readLandingLink,
  type SandboxDocTarget,
} from "@/lib/sandbox-doc-link";
import { POINTER_SCROLL_TAKEOVER_EVENTS } from "@/lib/scroll-takeover";
import type { Tab } from "@/lib/tab-entry";

/** How long a heading jump waits for the target's first server sync. */
const LANDING_SYNC_TIMEOUT_MS = 10_000;

/**
 * The reader's own input while a jump waits: they chose where to be, so
 * the jump is dropped (the editor is editable from the device copy before
 * the server sync).
 */
const READER_INPUT_EVENTS = [...POINTER_SCROLL_TAKEOVER_EVENTS, "keydown"];

/** Marks `docId` as opened by a link at a heading (the chip's check). */
function markLanding(docId: string | null): void {
  const { dataset } = document.documentElement;
  if (docId) dataset[DOC_LINK_LANDING_KEY] = docId;
  else delete dataset[DOC_LINK_LANDING_KEY];
}

interface SandboxDocLinksOptions {
  /** The shared tab list has synced. */
  ready: boolean;
  tabs: readonly Tab[];
  activeTabId: string;
  /** What a tab click runs. */
  switchTab: (id: string) => void;
}

/** A heading jump waiting for its document's editor; new per request. */
interface PendingHeading {
  readonly docId: string;
  readonly headingId: string;
}

type EditorDom = HTMLElement & { editor?: Editor };

/**
 * The open tab's live editor, once it has synced with the server (or at
 * all, with `synced` false). Called after the commit that shows the
 * target's tab, so the editor in the shell is that tab's.
 */
function mountedEditor(synced: boolean): Editor | null {
  const content = document.querySelector<HTMLElement>(
    ".app-shell .document-editor-content",
  );
  if (!content || (synced && content.dataset.serverSynced !== "true")) {
    return null;
  }
  const editor = content.querySelector<EditorDom>(".ProseMirror")?.editor;
  return editor && !editor.isDestroyed ? editor : null;
}

/**
 * Goes to the heading the way an outline pick does (`goToHeading`: caret
 * at its end, scrolled to the top a frame later). `goToHeading` comes from
 * the editor's own lazy module, already loaded once an editor is mounted,
 * so this chunk never imports editor code. A heading that isn't there
 * leaves the document where it opened, at its top.
 */
async function landAt(editor: Editor, headingId: string): Promise<void> {
  const { goToHeading } = await import(
    "@/components/editor-app/sandbox-document-editor"
  );
  if (!editor.isDestroyed) goToHeading(editor, headingId, "start");
}

/**
 * `?doc=<id>#<heading>` links in the sandbox (search-linking §4.8). On
 * load, once the tab list has synced, a listed document becomes the
 * active tab (as a tab click would make it) and `doc` and the fragment
 * leave the URL; an id that isn't listed is ignored. The heading jump
 * waits for the target's server sync and is dropped at the reader's
 * first input or another tab. The returned link
 * host's `navigate` opens such a link in place when it is followed in a
 * document; any other link, and Mod- or middle-click, opens a new browser
 * tab as the Hyperlink default does. Keep the returned object: it is
 * stable for the hook's life.
 */
export function useSandboxDocLinks({
  ready,
  tabs,
  activeTabId,
  switchTab,
}: SandboxDocLinksOptions): LinkHost {
  const [pending, setPending] = useState<PendingHeading | null>(null);
  /** The document a link opened at a heading, for that visit. */
  const [landed, setLanded] = useState<string | null>(null);

  // Read by `open`, which a followed link calls from outside React.
  const latest = useRef({ tabs, switchTab });
  useEffect(() => {
    latest.current = { tabs, switchTab };
  }, [tabs, switchTab]);

  // Never creates, reopens or restores: only a listed tab opens.
  const open = useCallback((target: SandboxDocTarget) => {
    const current = latest.current;
    if (!current.tabs.some((tab) => tab.id === target.docId)) return;
    current.switchTab(target.docId);
    setLanded(target.headingId ? target.docId : null);
    setPending(
      target.headingId
        ? { docId: target.docId, headingId: target.headingId }
        : null,
    );
  }, []);

  // Read in an effect (no hydration mismatch), after the list syncs.
  useEffect(() => {
    if (!ready) return;
    const link = readLandingLink(window.location.href, window.location.origin);
    if (!link) return;
    window.history.replaceState(window.history.state, "", link.cleanPath);
    if (link.target) open(link.target);
  }, [ready, open]);

  // The landing lasts for the target's visit: another tab ends it. Set in
  // the commit that shows the target, before its Continue chip (loaded
  // when the page idles) decides.
  useEffect(() => {
    if (landed && landed !== activeTabId) setLanded(null);
  }, [landed, activeTabId]);
  useEffect(() => {
    markLanding(landed);
    return () => markLanding(null);
  }, [landed]);

  useEffect(() => {
    if (!pending) return;
    // Another tab was picked before the target's editor came.
    if (pending.docId !== activeTabId) {
      setPending(null);
      return;
    }
    const deadline = performance.now() + LANDING_SYNC_TIMEOUT_MS;
    let frame = 0;
    const check = () => {
      // Past the deadline (offline), the device copy is all there is.
      const late = performance.now() > deadline;
      const editor = mountedEditor(!late);
      if (editor || late) {
        setPending(null);
        if (editor) void landAt(editor, pending.headingId);
        return;
      }
      frame = requestAnimationFrame(check);
    };
    const cancel = () => setPending(null);
    const listen = { capture: true, passive: true };
    for (const type of READER_INPUT_EVENTS) {
      window.addEventListener(type, cancel, listen);
    }
    check();
    return () => {
      cancelAnimationFrame(frame);
      for (const type of READER_INPUT_EVENTS) {
        window.removeEventListener(type, cancel, listen);
      }
    };
  }, [pending, activeTabId]);

  return useMemo<LinkHost>(
    () => ({
      navigate: (href, { newTab }) => {
        const target = newTab
          ? null
          : parseSandboxDocLink(href, window.location.origin);
        if (target) open(target);
        // The Hyperlink default, which this option replaces.
        else window.open(href, "_blank", "noopener,noreferrer");
      },
    }),
    [open],
  );
}
