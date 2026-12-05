"use client";

import { isChangeOrigin } from "@tiptap/extension-collaboration";
import { EditorContent, EditorContext, useEditor } from "@tiptap/react";
import {
  type ComponentProps,
  type ReactNode,
  lazy,
  Profiler,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { HocuspocusProvider } from "@hocuspocus/provider";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";

import { focusRovingItem, Toolbar } from "@/components/ui/toolbar";
import {
  markdownPasteHandler,
  markdownTextParser,
} from "@/extensions/markdown-paste";
import type { HeadingFilterCallbackState } from "@/extensions/heading-filter";
import "@docs.plus/extension-hyperlink/styles.css";
import "@docs.plus/extension-hypermultimedia/styles.css";
import "@docs.plus/extension-mermaid/styles.css";
import "@/components/tiptap-node/blockquote-node/blockquote-node.scss";
import "@/components/tiptap-node/code-block-node/code-block-node.scss";
import "@/components/tiptap-node/horizontal-rule-node/horizontal-rule-node.scss";
import "@/components/tiptap-node/list-node/list-node.scss";
import "@/components/tiptap-node/image-node/image-node.scss";
import "@/extensions/heading-drag/heading-drag.scss";
import "@/extensions/heading-filter/heading-filter.scss";
import "@/extensions/heading-fold/heading-fold.scss";
import "@/extensions/shared/heading-node.scss";
import "@/components/tiptap-node/paragraph-node/paragraph-node.scss";
import "@/components/tiptap-node/table-node/table-node.scss";

import type { AnyExtension, JSONContent } from "@tiptap/core";

import {
  buildDocumentEditorExtensions,
  DEFAULT_EDITOR_CONTENT,
} from "@/components/document-editor/document-editor-config";
import {
  SkeletonDocument,
  SkeletonEditorBody,
} from "@/components/app-skeleton";
import type { DocumentComments } from "@/components/document-editor/comments-mount";
import { ContinueChipLoader } from "@/components/document-editor/continue-chip-loader";
import { DocumentNotice } from "@/components/document-editor/document-notice";
import { EditorSurfaces } from "@/components/smart-toolbar/editor-surfaces";
import { PhoneMenuCells } from "@/components/smart-toolbar/phone/phone-menu-cells";
import { MainToolbarContent } from "@/components/document-editor/main-toolbar-content";
import {
  countToolbarCommit,
  useToolbarOffForTests,
} from "@/components/document-editor/toolbar-test-hooks";
import { generatePlaygroundContent } from "@/components/document-editor/playground-scenarios";
import { PLAYGROUND_ID } from "@/lib/constants";
import { markPlaygroundEditor } from "@/lib/editor-actions/playground";
import { onUiIntent } from "@/lib/editor-actions/ui-intents";
import {
  FilterBar,
  useHeadingFilter,
} from "@/components/tiptap-ui/heading-filter";
import { TocSidebar } from "@/components/toc-sidebar/toc-sidebar";
import { OutlinePanel } from "@/components/toc-sidebar/outline-panel";
import { useOutlineOpen } from "@/components/toc-sidebar/use-outline-open";
import { useIsBreakpoint } from "@/hooks/use-is-breakpoint";
import { useToolbarDensity } from "@/hooks/use-toolbar-density";
import { useYjsDocument } from "@/hooks/use-yjs-document";
import { SCROLL_CLEARANCE } from "@/lib/editor-scroll-clearance";
import { t } from "@/lib/i18n/t-core";
import type { LinkHost } from "@/lib/links/link-host-types";
import { PROSE_TYPING_ATTRIBUTES } from "@/lib/prose-typing";
import { createSchemaGuard, type SchemaGuardState } from "@/lib/schema-guard";
import type { CopyOutcome, CopyProgress } from "@/lib/tab-copy";
import { stylesApplied } from "@/lib/styles-applied";
import { setTheme } from "@/lib/theme";
import { EDITOR_FRAGMENT_NAME } from "@/lib/yjs-mark-migration";

import { useDocumentEditorEffects } from "./use-document-editor-effects";
import type { ImageStoreHost } from "./image-store-host";
import { useMediaFileUpload } from "./use-media-file-upload";
import { useToolbarFocusHandoff } from "./use-toolbar-focus-handoff";
import {
  type TocItemsStore,
  useTocItems,
  useTocItemsStore,
} from "./use-document-editor-ui-state";
import "@/components/document-editor/document-editor.scss";
import "@/extensions/text-style-marks/text-style-marks.scss";

interface DocumentEditorProps {
  documentId?: string;
  onTitleChange?: (title: string) => void;
  initialContent?: JSONContent;
  playgroundRegenerateTrigger?: number;
  /** The Playground tab's Regenerate, also run from the palette. */
  onPlaygroundRegenerate?: () => void;
  /**
   * View only: no local ProseMirror change reaches the document, plugin
   * writes on open included (WriteGate, details spec §1), and the schema
   * guard defers its Yjs repair until it clears. Reading mode sets it.
   */
  readOnly?: boolean;
  /**
   * Why `readOnly` is set: `"reading"` (reading mode) still allows
   * comments (comments design §6.2); any other reason, or none, blocks
   * them, so a host never makes a trashed document commentable by accident.
   */
  readOnlyReason?: string | null;
  /**
   * Document links (search-linking §4.1), from `createLinkHost`. Keep one
   * object for the editor's life: a new one rebuilds the extensions.
   */
  linkHost?: LinkHost;
  /**
   * The image store for library documents (P2.6b): `asset:` images and
   * stored uploads. Keep one object for the editor's life; the web sandbox
   * passes none and keeps inline images.
   */
  images?: ImageStoreHost;
  /**
   * The outline overlays the page instead of docking beside it. Decided
   * by the page frame (`PageFrame`, preferences design §5.9).
   */
  outlineOverlay?: boolean;
  /**
   * The connection and identity chip, chosen by the composition root (the
   * web sandbox passes `CollabStatusGroup`); shown only with a provider. The
   * editor never imports it: it reads `collab-session` (architecture §3.3).
   */
  statusChip?: ReactNode;
  /**
   * Host extensions (the `/s/` view's `SchemaFloor`, P4.3/P4.6). Keep one
   * array for the editor's life: a new one rebuilds the extensions. The
   * web sandbox and local documents pass none.
   */
  extensions?: readonly AnyExtension[];
  /**
   * Comments for a document that takes them (comments design §6.3): a
   * Local or library document, or a live share. Mounted only in a build
   * with `NEXT_PUBLIC_COMMENTS=on`. It may arrive after the editor (the
   * lineage loads later) and its role may change (a share turned view-only).
   */
  comments?: DocumentComments;
  /**
   * Copy to a new document (#431), offered when the server refuses the
   * document for its size: the host copies `doc`'s content into a new
   * document and opens it. Hosts that can't make one pass none.
   */
  onCopyToNewDocument?: (
    documentId: string,
    doc: Y.Doc,
    onProgress: (progress: CopyProgress) => void,
  ) => Promise<CopyOutcome>;
}

type DocumentEditorContentProps = DocumentEditorProps & {
  ydoc: Y.Doc;
  /** The session's one Awareness: carets and names, with or without a provider. */
  awareness: Awareness;
  /** Null for a document with no server (desktop Local): nothing dials out. */
  provider: HocuspocusProvider | null;
  documentId: string;
  /** Why the server refuses edits (size, deleted, outdated…), if it does. */
  rejectedReason: string | null;
  /** The server has confirmed this document; seeding waits for it. */
  serverSynced: boolean;
};

const getServerGuardState = (): SchemaGuardState => "ok";

/**
 * Comments (P4.10) in a build that has them: `NEXT_PUBLIC_COMMENTS=on`, or
 * dev for the test hook. The condition is constant at build time, so a
 * build without comments (the web sandbox) never bundles the mount: an
 * unused static import would keep `mountComments` in the editor chunk.
 */
const CommentsMount: typeof import("./comments-mount").CommentsMount | null =
  process.env.NEXT_PUBLIC_COMMENTS === "on" ||
  process.env.NODE_ENV !== "production"
    ? // eslint-disable-next-line @typescript-eslint/no-require-imports -- a static import can't be dropped by a build-time constant
      require("./comments-mount").CommentsMount
    : null;

/**
 * The comments to mount: the host's, or in dev the test hook's
 * (`window.__COMMENTS_TEST`), a Local document on the sandbox's editor.
 */
/** The dev hook's New dot record (`window.__COMMENTS_SEEN`), per page. */
const TEST_SEEN: NonNullable<DocumentComments["seen"]> = {
  read: () => window.__commentsSeenRecord ?? null,
  write: (record) => {
    window.__commentsSeenRecord = record;
  },
};

function commentsFor(comments?: DocumentComments): DocumentComments | null {
  if (process.env.NODE_ENV !== "production" && window.__COMMENTS_TEST) {
    return {
      lineage: "00000000-0000-4000-8000-000000000000",
      kind: "local",
      role: window.__COMMENTS_TEST === "view" ? "view" : "owner",
      feature: "on",
      seen: window.__COMMENTS_SEEN ? TEST_SEEN : undefined,
    };
  }
  return comments ?? null;
}

/**
 * The phone bar and its Aa sheet are one lazy chunk (contract A9): only
 * phones (< 768px) render it, so desktop never fetches it. Its menu cells
 * (`PhoneMenuCells`) come from here, out of the editor chunk. It renders
 * once its CSS applies, so Safari never shows it unstyled.
 */
const MobileToolbarContent = lazy(() =>
  import("@/components/document-editor/mobile-toolbar-content").then((module) =>
    stylesApplied().then(() => ({ default: module.MobileToolbarContent })),
  ),
);

/** The outline sidebar, re-rendered on its own when the items change. */
function DocumentOutline({
  tocStore,
  ...props
}: Omit<ComponentProps<typeof TocSidebar>, "items"> & {
  tocStore: TocItemsStore;
}) {
  const items = useTocItems(tocStore);
  return <TocSidebar items={items} {...props} />;
}

const EDITOR_PROPS = {
  attributes: {
    autocomplete: "off",
    // Phone keyboards (M19): autocorrect and capitalisation, per build.
    ...PROSE_TYPING_ATTRIBUTES,
    // A getter: Tiptap spreads these when it creates the view, after the
    // locale is set. This English is `check-editor-chunk-size`'s marker.
    get "aria-label"() {
      return t(
        "core.editor.area",
        "Main content area, start typing to enter text.",
      );
    },
    class: "document-editor",
  },
  // ProseMirror ignores CSS scroll-padding when it scrolls the caret, so keep
  // it clear of the sticky row, or of the phone bar and keyboard (live
  // getters: the object's identity never changes, so no `setOptions`).
  scrollMargin: SCROLL_CLEARANCE,
  scrollThreshold: SCROLL_CLEARANCE,
  // Markdown paste (E2): the rule and its worker are lazy chunks.
  clipboardTextParser: markdownTextParser,
  handlePaste: markdownPasteHandler,
};

function DocumentEditorContent({
  ydoc,
  awareness,
  provider,
  documentId,
  onTitleChange,
  initialContent,
  playgroundRegenerateTrigger,
  onPlaygroundRegenerate,
  readOnly,
  linkHost,
  images,
  extensions: hostExtensions,
  outlineOverlay = false,
  statusChip,
  rejectedReason,
  serverSynced,
  comments,
  readOnlyReason,
  onCopyToNewDocument,
}: DocumentEditorContentProps) {
  const isMobile = useIsBreakpoint();
  const toolbarRef = useRef<HTMLDivElement>(null);
  // Crossing 768px keeps focus in the toolbar that replaces the other.
  const setToolbarRef = useToolbarFocusHandoff(toolbarRef);
  const prevTitleRef = useRef("");
  const tocStore = useTocItemsStore();

  // Contract §5.2: D1's `view.outline` intent calls `setOutlineOpen`.
  // M6: remembered locally (`tinydocy-ui`), same name and signature.
  // Too narrow to dock, the outline is a transient overlay (A6).
  const [outlineOpen, setOutlineOpen, outlineView] =
    useOutlineOpen(outlineOverlay);
  const [foldedIds, setFoldedIds] = useState<Set<string>>(new Set());
  const [filterState, setFilterState] = useState<HeadingFilterCallbackState>({
    matchedSectionIds: new Set(),
    totalSections: 0,
    slugs: [],
    mode: "or",
  });

  // Freezes on unknown schema names, repairs misfits of known ones.
  const schemaGuard = useMemo(
    () => createSchemaGuard(ydoc.getXmlFragment(EDITOR_FRAGMENT_NAME)),
    [ydoc],
  );
  const guardState = useSyncExternalStore(
    schemaGuard.subscribe,
    schemaGuard.getState,
    getServerGuardState,
  );
  const reason = rejectedReason ?? (guardState === "ok" ? null : guardState);
  // The guard reads it when its repair timer fires, not when it binds.
  const writable = rejectedReason === null && !readOnly;
  const canWriteRef = useRef(writable);
  useEffect(() => {
    canWriteRef.current = writable;
    // A repair deferred while refused (offline budget) or read-only runs now.
    if (writable) schemaGuard.onWritable();
  }, [writable, schemaGuard]);
  // Read by the extensions, never their deps: WriteGate on every
  // transaction (from the first one on), UniqueID when it waits for a sync.
  const liveRef = useRef({ provider, readOnly });
  useEffect(() => {
    liveRef.current = { provider, readOnly };
  }, [provider, readOnly]);

  // `useEditor` compares its options on every render and, when any differ,
  // calls `editor.setOptions`: a full view update that also re-syncs the
  // whole document to Yjs. Keep every option stable between renders: the
  // deps hold the Awareness, never the provider, so attaching one later
  // keeps this array.
  const extensions = useMemo(
    () =>
      buildDocumentEditorExtensions({
        documentId,
        ydoc,
        awareness,
        getProvider: () => liveRef.current.provider,
        canWrite: () => !liveRef.current.readOnly,
        onFoldChange: setFoldedIds,
        onFilterChange: setFilterState,
        onTocUpdate: tocStore.set,
        onInvalidContent: schemaGuard.onInvalidContent,
        linkHost,
        images,
        hostExtensions,
      }),
    [
      documentId,
      ydoc,
      awareness,
      tocStore,
      schemaGuard,
      linkHost,
      images,
      hostExtensions,
    ],
  );

  const editor = useEditor({
    immediatelyRender: false,
    editorProps: EDITOR_PROPS,
    extensions,
    content: initialContent ?? DEFAULT_EDITOR_CONTENT,
    onUpdate: ({ editor: e, transaction }) => {
      // Only this visitor's own edits rename the tab: renders from the
      // offline copy or from other collaborators must not write titles.
      if (!onTitleChange || isChangeOrigin(transaction)) return;
      const title = e.state.doc.firstChild?.textContent || "Untitled";
      if (title === prevTitleRef.current) return;
      prevTitleRef.current = title;
      onTitleChange(title);
    },
  });

  useEffect(() => {
    if (!editor) return;
    return schemaGuard.bind({
      editor,
      canWrite: () => canWriteRef.current,
    });
  }, [editor, schemaGuard]);

  // Stop accepting input the server would drop or the schema can't hold.
  useEffect(() => {
    if (editor) editor.setEditable(reason === null && !readOnly);
  }, [editor, reason, readOnly]);

  const headingFilter = useHeadingFilter({
    editor,
    filterState,
    serverSynced,
  });

  // A heading pick closes the overlay; the editor already holds the
  // selection, so focus it now (Tiptap's focus() waits a frame).
  const closeOutline = outlineView.close;
  const closeOutlineOnPick = useCallback(() => {
    editor?.view.focus();
    closeOutline();
  }, [editor, closeOutline]);

  const handleToggleFold = useCallback(
    (id: string) => editor?.commands.toggleFold(id),
    [editor],
  );

  useDocumentEditorEffects({
    editor,
    ydoc,
    documentId,
    playgroundRegenerateTrigger,
    serverSynced,
    toggleFilterBar: headingFilter.toggleBar,
    generatePlaygroundContent,
    defaultContent: DEFAULT_EDITOR_CONTENT,
  });

  useMediaFileUpload(editor, documentId, images);
  // Inline images move into the image store once the editor is bound
  // (P2.6c), only while WriteGate and the schema guard allow writes.
  useEffect(
    () =>
      editor
        ? images?.watch(
            documentId,
            ydoc,
            () => canWriteRef.current && schemaGuard.getState() === "ok",
          )
        : undefined,
    [editor, images, documentId, ydoc, schemaGuard],
  );

  // D1 (contract §5.2): shell intents from registry actions and Alt+F10.
  const toggleFilterBar = headingFilter.toggleBar;
  useEffect(() => {
    if (!editor) return;
    return onUiIntent(editor, (intent) => {
      switch (intent.type) {
        case "toolbar.focus": {
          const bubble = document.querySelector<HTMLElement>(
            '[data-smart-bubble][data-state="open"] [role="toolbar"]',
          );
          // A bubble that cannot take focus falls back to the row (A6).
          return focusRovingItem(bubble) || focusRovingItem(toolbarRef.current);
        }
        case "outline.toggle":
          setOutlineOpen((open) => !open);
          return true;
        case "filter.toggle":
          toggleFilterBar();
          return true;
        case "theme.toggle":
          setTheme(
            document.documentElement.classList.contains("dark")
              ? "light"
              : "dark",
          );
          return true;
        default:
          return false;
      }
    });
  }, [editor, setOutlineOpen, toggleFilterBar]);

  // Palette › Regenerate Playground (the keyboard path to the tab's button):
  // offered only while this editor shows the Playground, and run through
  // the button's own callback.
  useEffect(() => {
    if (!editor || documentId !== PLAYGROUND_ID || !onPlaygroundRegenerate)
      return;
    const unmark = markPlaygroundEditor(editor);
    const off = onUiIntent(editor, (intent) => {
      if (intent.type !== "playground.regenerate") return false;
      onPlaygroundRegenerate();
      return true;
    });
    return () => {
      unmark();
      off();
    };
  }, [editor, documentId, onPlaygroundRegenerate]);

  // Esc on a toolbar item returns to the document with its selection.
  // `view.focus()` restores the selection at once; Tiptap's `focus()` waits
  // a frame, and a keystroke typed before it would land in the toolbar.
  const returnToEditor = useCallback(() => {
    editor?.view.focus();
  }, [editor]);

  const toolbarOff = useToolbarOffForTests();
  const density = useToolbarDensity();
  // Read each render: a desktop host learns the lineage after the content
  // loads, and a share's role can change (P4.11). `CommentsMount` remounts
  // the core only when the lineage changes; the role is read at each write.
  const mountedComments = CommentsMount ? commentsFor(comments) : null;

  return (
    <main className="document-editor-wrapper" data-nosnippet>
      <EditorContext.Provider value={{ editor }}>
        {/* Phones (< 768px) get the docked bar instead of the row (spec
            §4.7): one role="toolbar" either way, both reached by Alt+F10. */}
        {!toolbarOff && !isMobile && (
          <Toolbar
            ref={setToolbarRef}
            onEscape={returnToEditor}
            data-toolbar-density={density}
          >
            <Profiler id="toolbar" onRender={countToolbarCommit}>
              <MainToolbarContent
                onTocToggle={() => setOutlineOpen((open) => !open)}
                onFilterToggle={headingFilter.toggleBar}
                tocVisible={outlineOpen}
                outlineOverlay={outlineView.mode === "overlay"}
                filterActive={
                  headingFilter.isBarOpen || headingFilter.hasActiveFilters
                }
              />
            </Profiler>
          </Toolbar>
        )}
        {!toolbarOff && isMobile && (
          <Suspense fallback={null}>
            <Profiler id="toolbar" onRender={countToolbarCommit}>
              <MobileToolbarContent
                ref={setToolbarRef}
                editor={editor}
                onEscape={returnToEditor}
                menuCells={editor && <PhoneMenuCells editor={editor} />}
              />
            </Profiler>
          </Suspense>
        )}

        {!toolbarOff && <EditorSurfaces editor={editor} />}

        <FilterBar {...headingFilter} />

        <div className="editor-with-toc">
          {outlineOpen &&
            (!isMobile ||
              // Touch organise (M22): phones get the overlay too, from the
              // Aa sheet; read inline so a build without it drops this.
              (process.env.NEXT_PUBLIC_TOUCH_ORGANISE === "1" &&
                outlineView.mode === "overlay")) && (
              <OutlinePanel mode={outlineView.mode} onClose={outlineView.close}>
                <DocumentOutline
                  tocStore={tocStore}
                  editor={editor}
                  foldedIds={foldedIds}
                  onToggleFold={handleToggleFold}
                  onNavigate={
                    outlineView.mode === "overlay"
                      ? closeOutlineOnPick
                      : undefined
                  }
                  filteredIds={
                    headingFilter.hasActiveFilters
                      ? filterState.matchedSectionIds
                      : undefined
                  }
                  previewMatchIds={
                    headingFilter.query.trim().length > 0
                      ? filterState.matchedSectionIds
                      : undefined
                  }
                />
              </OutlinePanel>
            )}
          <EditorContent
            editor={editor}
            role="region"
            aria-label={t("core.editor.label", "Document editor")}
            className="document-editor-content"
            // The editor opens editable from the device copy before the
            // server answers; this marks the first real server sync.
            data-server-synced={serverSynced}
          />
          {headingFilter.hasActiveFilters &&
            filterState.matchedSectionIds.size === 0 && (
              <div className="flex flex-col items-center justify-center gap-3 py-12 px-4 text-muted-foreground text-sm text-center">
                <p className="m-0">
                  {t("core.filter.none", "No sections match your filter.")}
                </p>
                <button
                  type="button"
                  className="px-3 py-1.5 border border-border rounded-md bg-transparent text-foreground text-[0.8125rem] cursor-pointer transition-colors hover:bg-muted"
                  onClick={headingFilter.clearAllFilters}
                >
                  {t("core.filter.clear", "Clear filters")}
                </button>
              </div>
            )}
        </div>

        {CommentsMount && editor && mountedComments && (
          <CommentsMount
            editor={editor}
            ydoc={ydoc}
            comments={mountedComments}
            readOnlyReason={
              reason ?? (readOnly ? (readOnlyReason ?? "read-only") : null)
            }
          />
        )}
        {reason && (
          <DocumentNotice
            reason={reason}
            onCopy={
              onCopyToNewDocument &&
              ((onProgress) =>
                onCopyToNewDocument(documentId, ydoc, onProgress))
            }
          />
        )}
        {/* Spec M15, lazy on idle (the contract's continue amendment). */}
        {!toolbarOff && editor && (
          <ContinueChipLoader
            editor={editor}
            documentName={documentId}
            serverSynced={serverSynced}
            rejectedReason={rejectedReason}
          />
        )}
        {/* Its connection state opens the shared socket: only with a provider. */}
        {provider && statusChip}
      </EditorContext.Provider>
    </main>
  );
}

export function DocumentEditor(props: DocumentEditorProps = {}) {
  const docId = props.documentId ?? "default";
  const { ydoc, awareness, provider, synced, serverSynced, rejectedReason } =
    useYjsDocument(docId);

  if (!synced || !ydoc || !awareness) {
    return (
      <>
        {/* Refused with no device copy: explain instead of loading forever. */}
        {rejectedReason && <DocumentNotice reason={rejectedReason} />}
        <SkeletonEditorBody>
          <SkeletonDocument />
        </SkeletonEditorBody>
      </>
    );
  }

  return (
    // Every prop passes through as given; new ones need no plumbing here.
    <DocumentEditorContent
      {...props}
      ydoc={ydoc}
      awareness={awareness}
      provider={provider}
      documentId={docId}
      rejectedReason={rejectedReason}
      serverSynced={serverSynced}
    />
  );
}
