/**
 * The production link host for the desktop window (search-linking §4.1–
 * §4.3, Q8: LK2 wires it). One lazy chunk, fetched when the shell mounts:
 * `createLinkHost` over the window's library index, the ⌘K picker with
 * closed documents' headings from `index.docHeadings`, icons redrawn when a
 * key or a Trash state changes, and Back (⌘[ on macOS, Alt+← elsewhere)
 * to the link a follow left from.
 *
 * The open document and its editor are read from the DOM the shell renders
 * (`.dk-doc[data-document-id]` and Tiptap's `view.dom.editor`), so the
 * editor chunk gains no callback for it.
 */
import "@/lib/links/doc-links.css";

import type { Editor } from "@tiptap/core";
import {
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import type * as Y from "yjs";

import { openLinkSheet } from "@/components/links/link-sheet";
import { announce } from "@/lib/announce";
import { goToHeading } from "@/lib/heading-navigation";
import { restoreTrashedItems } from "@/lib/library/restore-trashed";
import { hereLinksOut } from "@/lib/links/copy-link";
import { createIconRefresher } from "@/lib/links/icon-refresh";
import type { PeekLink } from "@/lib/links/link-details";
import { createLinkHost, openAtHeading } from "@/lib/links/link-host";
import type { LinkHost } from "@/lib/links/link-host-types";
import type { PickerHeading } from "@/lib/links/link-picker-model";
import { installLinkTrigger, type LinkTrigger } from "@/lib/links/link-trigger";
import type { FollowSource, LinkSourceEditor } from "@/lib/links/navigate";
import type { LibraryIndex } from "@/lib/platform/document-index";

/** localStorage: the first document link's hint was shown (§8). */
const HINT_KEY = "tinydocy-doc-link-hint";
/** The first-time paste pill (§4.2a C5), once per device. */
const PASTE_HINT_KEY = "tinydocy-doc-chip-paste-hint";
/** Back remembers this many follows. */
const HISTORY_LIMIT = 50;
/** How long a follow waits for the target's editor to mount. */
const MOUNT_TIMEOUT_MS = 5_000;

type EditorDom = HTMLElement & { editor?: Editor };

/** The document this window shows and its live editor, if mounted. */
export function currentSource(): LinkSourceEditor | null {
  const doc = document.querySelector<HTMLElement>(".dk-doc[data-document-id]");
  const dom = doc?.querySelector<EditorDom>(".tiptap.ProseMirror");
  const editor = dom?.editor;
  const docId = doc?.dataset.documentId;
  if (!docId || !editor || editor.isDestroyed) return null;
  return { docId, editor };
}

/** Resolves with `docId`'s editor once it mounts, or null after a while. */
function editorFor(docId: string): Promise<Editor | null> {
  const started = performance.now();
  return new Promise((resolve) => {
    const check = () => {
      const source = currentSource();
      if (source?.docId === docId) return resolve(source.editor);
      if (performance.now() - started > MOUNT_TIMEOUT_MS) return resolve(null);
      requestAnimationFrame(check);
    };
    check();
  });
}

function readHint(key = HINT_KEY): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function writeHint(key = HINT_KEY): void {
  try {
    localStorage.setItem(key, "1");
  } catch {
    // Without storage the hint shows again next time; nothing is lost.
  }
}

/** Puts the caret in (editing) or focus on (reading) the link at `pos`. */
function returnTo(editor: Editor, position: Y.RelativePosition): boolean {
  const binding = ySyncPluginKey.getState(editor.state)?.binding;
  if (!binding?.type || !binding.mapping) return false;
  const doc = binding.type.doc;
  if (!doc) return false;
  const pos = relativePositionToAbsolutePosition(
    doc,
    binding.type,
    position,
    binding.mapping,
  );
  if (pos === null || pos > editor.state.doc.content.size) return false;
  if (editor.isEditable) {
    // Inside the link: one past its start.
    const inside = Math.min(pos + 1, editor.state.doc.content.size);
    editor.chain().setTextSelection(inside).focus().scrollIntoView().run();
    return true;
  }
  const { node } = editor.view.domAtPos(pos + 1);
  const element = node instanceof Element ? node : node.parentElement;
  const link = element?.closest<HTMLElement>("a[href]");
  (link ?? editor.view.dom).focus({ preventScroll: false });
  link?.scrollIntoView({ block: "nearest" });
  return true;
}

export interface DesktopLinksOptions {
  index: LibraryIndex;
  /** `index.docHeadings` when storage offers it (the packaged app). */
  docHeadings?(docId: string): Promise<readonly PickerHeading[]>;
  /**
   * `index.linkPeek` (LK4): the link card's snippet and heading for a
   * closed document, from local storage.
   */
  peek?: PeekLink;
  /** Opens a document in this window; true once its editor is coming. */
  open(docId: string): Promise<boolean>;
}

export interface DesktopLinks {
  readonly host: LinkHost;
  /** Back to the last followed link; false when there is none. */
  back(): Promise<boolean>;
  dispose(): void;
}

export function createDesktopLinks(options: DesktopLinksOptions): DesktopLinks {
  const { index } = options;
  const history: FollowSource[] = [];
  let disposed = false;

  const follow = async (docId: string, tocId: string | null, title: string) => {
    if (!(await options.open(docId)) || !tocId) return;
    const editor = await editorFor(docId);
    if (!editor || disposed) return;
    await openAtHeading(editor, tocId, { title, goToHeading, announce });
  };

  const handle = createLinkHost({
    getSnapshot: () => index.snapshot(),
    subscribe: (listener) => index.subscribe(listener),
    openDocument: (docId, { tocId, title }) => {
      // Window tabs come later: a new tab opens in this window too.
      void follow(docId, tocId, title);
    },
    goToHeadingHere: (tocId) => {
      const source = currentSource();
      return source ? goToHeading(source.editor, tocId, "start") : false;
    },
    // Main routes window.open to the system browser (link-router.ts).
    openExternal: (href) => {
      window.open(href, "_blank", "noopener,noreferrer");
    },
    announce: (message, opts) =>
      announce(
        message,
        opts?.pill
          ? {
              pill: opts.pill,
              action: opts.action ?? { label: "OK", run: () => {} },
            }
          : undefined,
      ),
    getSource: currentSource,
    onFollow: ({ source }) => {
      if (!source.docId || !source.position) return;
      history.push(source);
      if (history.length > HISTORY_LIMIT) history.shift();
    },
    loadHeadings: options.docHeadings,
    hintSeen: () => readHint(),
    markHintSeen: () => writeHint(),
    pasteHintSeen: () => readHint(PASTE_HINT_KEY),
    markPasteHintSeen: () => writeHint(PASTE_HINT_KEY),
    // LK4: the card's details for closed documents, its Restore, and the
    // phone sheet on a long-press.
    peek: options.peek,
    // The Trash list's Restore, and its announcement.
    restore: (docId) => {
      const snapshot = index.snapshot();
      const title =
        snapshot.trashed?.find((doc) => doc.id === docId)?.title ?? "";
      void restoreTrashedItems(index, [
        { kind: "doc", id: docId, title, trashedAt: 0, folderId: null },
      ]).then((message) => announce(message));
    },
    openSheet: openLinkSheet,
    // Smart chips render in every library document; inserting them waits
    // for NEXT_PUBLIC_DOC_CHIPS=1 (§4.2a Kill switch, off by default).
    chips: { insert: process.env.NEXT_PUBLIC_DOC_CHIPS === "1" },
  });
  // A rename changes no icon but does change a chip's title.
  const unsubscribeChips = index.subscribe(() => handle.chips?.refresh());

  // The extension draws a link's icon once: redraw on key or Trash changes.
  const refresher = createIconRefresher({
    subscribe: (listener) => index.subscribe(listener),
    getSnapshot: () => index.snapshot(),
    refresh: () => {
      for (const root of document.querySelectorAll(".dk-doc .ProseMirror")) {
        handle.refreshIcons(root);
      }
    },
  });

  // A `here#` link copied out of its document must still find its heading
  // when pasted elsewhere: point it at this document's key. Runs after
  // ProseMirror has filled the clipboard (bubble phase on the document).
  const onCopy = (event: ClipboardEvent) => {
    const source = currentSource();
    const data = event.clipboardData;
    if (
      !source ||
      !data ||
      !source.editor.view.dom.contains(event.target as Node)
    ) {
      return;
    }
    const key = index
      .snapshot()
      .items.find((entry) => entry.id === source.docId)?.linkKey;
    const html = data.getData("text/html");
    if (!key || !html.includes("tinydocy:here#")) return;
    data.setData("text/html", hereLinksOut(html, key));
  };
  document.addEventListener("copy", onCopy);
  document.addEventListener("cut", onCopy);

  // `[[` (LK3): each library editor gets the inline menu once it takes
  // focus, and drops it when the editor goes.
  const triggers = new WeakMap<Editor, LinkTrigger>();
  const onFocusIn = () => {
    const source = currentSource();
    if (!source || triggers.has(source.editor)) return;
    const { editor, docId } = source;
    const trigger = installLinkTrigger(editor, {
      docId,
      getLibrary: () => {
        const snapshot = index.snapshot();
        return { items: snapshot.items, folders: snapshot.folders };
      },
      loadHeadings: options.docHeadings,
      announce: (message, opts) =>
        announce(
          message,
          opts?.pill
            ? { pill: opts.pill, action: { label: "OK", run: () => {} } }
            : undefined,
        ),
      hintSeen: () => readHint(),
      markHintSeen: () => writeHint(),
    });
    triggers.set(editor, trigger);
    live.add(trigger);
    editor.on("destroy", () => {
      trigger.dispose();
      live.delete(trigger);
    });
  };
  const live = new Set<LinkTrigger>();
  document.addEventListener("focusin", onFocusIn);

  let backing = false;
  const goBack = async (): Promise<boolean> => {
    const entry = history.pop();
    if (!entry?.docId || !entry.position) return false;
    if (currentSource()?.docId !== entry.docId) {
      if (!(await options.open(entry.docId))) return false;
    }
    const editor = await editorFor(entry.docId);
    if (!editor || disposed) return false;
    // The editor binds Yjs as it mounts; give it a frame.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return returnTo(editor, entry.position);
  };

  return {
    host: handle.host,
    async back() {
      // One Back at a time: a repeat while one opens waits for nothing.
      if (backing) return false;
      backing = true;
      try {
        return await goBack();
      } finally {
        backing = false;
      }
    },
    dispose() {
      disposed = true;
      document.removeEventListener("focusin", onFocusIn);
      for (const trigger of live) trigger.dispose();
      live.clear();
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCopy);
      unsubscribeChips();
      refresher.dispose();
      handle.dispose();
    },
  };
}
