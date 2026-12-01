"use client";

import type { Editor } from "@tiptap/react";
import { type ReactNode, useEffect, useId, useState } from "react";

import { ThemeToggle } from "@/components/document-editor/theme-toggle";
import { ActionButton } from "@/components/smart-toolbar/action-button";
import { ColorPanel } from "@/components/smart-toolbar/color/color-panel";
import { useSlotTarget } from "@/components/smart-toolbar/context-slot/use-slot-target";
import { FontSizeStepper } from "@/components/smart-toolbar/font-size-stepper";
import { PaintFormatButton } from "@/components/smart-toolbar/formats/paint-format-button";
import { SheetFormats } from "@/components/smart-toolbar/formats/sheet-formats";
import { useCommentOffered } from "@/components/smart-toolbar/phone-selection-cells";
import {
  SEND_COPY_ICONS,
  sendCopyLabel,
  sendCopyNote,
  sendCopySection,
} from "@/components/smart-toolbar/send-copy-ui";
import { useActionView } from "@/hooks/use-editor-context";
import { announceLater } from "@/lib/announce-later";
import { CODE_LANGUAGES } from "@/lib/code-language";
import { editorActions } from "@/lib/editor-actions";
// Installs Block and Document's checks and runs (P2.12) in the registry.
import { prefetchDownload } from "@/lib/editor-actions/document-actions-body";
import { runAction } from "@/lib/editor-actions/registry";
import type { ContextKind } from "@/lib/editor-actions/types";
import { ChevronRightIcon, FileTextIcon } from "@/lib/icons";
import {
  requestSendCopy,
  SEND_COPY_ITEMS,
  type SendCopyKind,
} from "@/lib/platform/send-copy";
import { PAGE_LOAD_FAILED } from "@/lib/prefs/page-copy";
import type { RecentColor } from "@/lib/remembered-choice";
import { isMac } from "@/lib/shortcuts";
// Installs the per-item lift behind the text styles (spec §7.2) in the
// registry, keeping it out of the editor chunk (`core/blocks.ts`).
import "@/lib/editor-actions/style-lift";

import { PlaceRow } from "./place-row";

/**
 * Style (spec §13.1): Text and H1–H3, More headings ▸ (H4–H6), then the
 * lists and Quote. The title's own reason ("Title is always H1.") locks
 * them.
 */
const STYLE_IDS = [
  "style.paragraph",
  "style.heading1",
  "style.heading2",
  "style.heading3",
] as const;
const MORE_HEADING_IDS = [
  "style.heading4",
  "style.heading5",
  "style.heading6",
] as const;
const BLOCK_IDS = ["list.bullet", "list.ordered", "list.task", "insert.quote"];
/** Block (details spec E4: menu only, so phones lose nothing). */
const BLOCK_MOVE_IDS = ["block.moveUp", "block.moveDown", "block.duplicate"];
/**
 * Document (E3, P2.10, E6): each opens over the page or saves a file, so
 * the sheet closes first. Download is the web's only (the desktop session
 * refuses downloads until managed export, P2.8); folded at build time.
 */
const DOCUMENT_IDS = [
  // Touch organise (phones and tablets §2, M22): the outline on phones.
  ...(process.env.NEXT_PUBLIC_TOUCH_ORGANISE === "1" ? ["view.outline"] : []),
  ...(process.env.NEXT_PUBLIC_APP_TARGET === "desktop"
    ? ["document.wordCount", "document.linksToThis", "document.print"]
    : [
        "document.wordCount",
        "document.downloadTinydoc",
        "document.downloadMarkdown",
        "document.print",
      ]),
];
const ALIGN_IDS = [
  "align.left",
  "align.center",
  "align.right",
  "align.justify",
];
/**
 * The ⋯ items (spec §4.7), plus underline and strikethrough, which the old
 * phone row had and the bar has no cell for. Ids not registered yet render
 * nothing (`ActionButton`).
 */
const MORE_IDS = [
  "history.redo",
  "indent.outdent",
  "mark.underline",
  "mark.strike",
  "mark.superscript",
  "mark.subscript",
  "mark.inlineCode",
  "format.clear",
  "memory.forget",
];

/**
 * The slot cell's tools by context, named like the cell (the row's T3
 * stand-in). Kept here: importing them from the row's slot modules would
 * split those into a shared chunk of the editor group (contract A9).
 */
const SLOT_TOOLS: Partial<
  Record<ContextKind, { label: string; ids: readonly string[] }>
> = {
  heading: {
    label: "Section tools",
    ids: ["section.fold", "section.moveUp", "section.moveDown"],
  },
  code: { label: "Code block tools", ids: ["code.copy"] },
  mermaid: { label: "Diagram tools", ids: ["mermaid.copySource"] },
  table: {
    label: "Table tools",
    ids: [
      "table.addRowBefore",
      "table.addRowAfter",
      "table.deleteRow",
      "table.addColumnBefore",
      "table.addColumnAfter",
      "table.deleteColumn",
      "table.toggleHeaderRow",
      "table.mergeOrSplit",
    ],
  },
  media: { label: "Media tools", ids: ["media.options"] },
};

const LANGUAGE_ACTION: Partial<
  Record<ContextKind, "code.language" | "mermaid.language">
> = { code: "code.language", mermaid: "mermaid.language" };

function Section({
  title,
  children,
  className = "st-sheet-section",
}: {
  title: string;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <section className={className} aria-labelledby={id}>
      <h3 id={id} className="st-sheet-heading">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** A row of `variant="phone"` action buttons with their labels. */
function PhoneActions({
  ids,
  editor,
}: {
  ids: readonly string[];
  editor: Editor;
}) {
  return ids.map((id) => (
    <ActionButton key={id} id={id} editor={editor} variant="phone" showLabel />
  ));
}

/**
 * Style first (spec §13.1, F16): the current style is pressed
 * (`aria-pressed`, the registry's `isActive`). H4–H6 sit behind More
 * headings, a disclosure that starts open when the current style is one
 * of them, so the pressed row is in view; once toggled, it stays as the
 * writer left it.
 */
/**
 * More headings wears Heading 4's registry icon, in the same slot as the
 * rows' icons, so its label starts where theirs do.
 */
function MoreHeadingsIcon() {
  const Icon = editorActions.get(MORE_HEADING_IDS[0])?.icon;
  return Icon ? (
    <Icon className="size-3.5 shrink-0" aria-hidden="true" />
  ) : null;
}

function StyleSection({ editor }: { editor: Editor }) {
  const h4 = useActionView("style.heading4", editor);
  const h5 = useActionView("style.heading5", editor);
  const h6 = useActionView("style.heading6", editor);
  const deep = Boolean(h4?.active || h5?.active || h6?.active);
  // Follows the current style until the writer toggles it; then theirs.
  const [more, setMore] = useState<boolean | null>(null);
  const open = more ?? deep;
  const moreId = useId();
  return (
    <Section title="Style">
      <div className="st-sheet-list">
        <PhoneActions ids={STYLE_IDS} editor={editor} />
        <button
          type="button"
          className="st-sheet-disclosure"
          aria-expanded={open}
          aria-controls={moreId}
          onClick={() => setMore(!open)}
        >
          <MoreHeadingsIcon />
          <span>More headings</span>
          <ChevronRightIcon
            aria-hidden="true"
            className="st-sheet-disclosure-chevron rtl:-scale-x-100"
          />
        </button>
        <div id={moreId} className="contents" hidden={!open}>
          {open ? (
            <PhoneActions ids={MORE_HEADING_IDS} editor={editor} />
          ) : null}
        </div>
        <PhoneActions ids={BLOCK_IDS} editor={editor} />
      </div>
    </Section>
  );
}

/**
 * Link opens the Hyperlink extension's own popover over the document, so
 * the sheet closes first: the editor is `inert` while it is open, and the
 * popover would open behind it. The capture handler runs before the
 * button's own click, which then acts on the live editor; that close
 * leaves focus in the popover instead of returning it to Aa.
 */
function LinkRow({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  return (
    <div className="contents" onClickCapture={onClose}>
      <ActionButton id="mark.link" editor={editor} variant="phone" showLabel />
    </div>
  );
}

/**
 * The language picker as a native select: the phone's own list picker,
 * one 44px control, named by its label. A pick runs the registry action.
 */
function LanguageSelect({
  id,
  editor,
}: {
  id: "code.language" | "mermaid.language";
  editor: Editor;
}) {
  const view = useActionView(id, editor);
  const action = editorActions.get(id);
  if (!view || !action) return null;
  const current = CODE_LANGUAGES.find((option) => option.label === view.value);
  return (
    <label className="st-sheet-select">
      <span>
        {id === "code.language" ? "Code language" : "Diagram language"}
      </span>
      <select
        value={current?.value ?? "plaintext"}
        disabled={view.enabled !== true}
        onChange={(event) => runAction(editor, action, event.target.value)}
      >
        {CODE_LANGUAGES.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * Below 360px the bar has no room for the context slot cell, so the sheet
 * carries its tools (shown by `phone.scss` only there), named like the
 * cell ("Section tools", "Table tools"…). Media options opens the kit's
 * toolbar over the page, so it closes the sheet first, like Link.
 */
function SlotSection({
  editor,
  onClose,
}: {
  editor: Editor;
  onClose: () => void;
}) {
  const { kind, headingId } = useSlotTarget(editor);
  const tools = SLOT_TOOLS[kind];
  const language = LANGUAGE_ACTION[kind];
  if (!tools) return null;
  return (
    <Section title={tools.label} className="st-sheet-section st-sheet-slot">
      {language ? <LanguageSelect id={language} editor={editor} /> : null}
      <div
        className="st-sheet-list"
        onClickCapture={kind === "media" ? onClose : undefined}
      >
        {tools.ids.map((id) => (
          <ActionButton
            key={id}
            id={id}
            editor={editor}
            variant="phone"
            showLabel
            arg={kind === "heading" ? headingId : undefined}
          />
        ))}
      </div>
    </Section>
  );
}

/**
 * Where the selection cells' 🖌 went (phones design §5.5, M26): in a
 * document that takes comments, 💬 Comment has its cell, so Paint format
 * is here. Arming it closes the sheet, so the next tap paints.
 */
function SelectionSection({
  editor,
  onClose,
}: {
  editor: Editor;
  onClose: () => void;
}) {
  if (!useCommentOffered(editor)) return null;
  return (
    <Section title="Selection">
      <div className="st-sheet-grid" onClickCapture={onClose}>
        <PaintFormatButton editor={editor} phone />
      </div>
    </Section>
  );
}

/**
 * Page (preferences design §4.3): the Page panel (text size, spacing,
 * reading mode) as a sheet of its own, from the Page popover's lazy chunk.
 * It opens once this sheet has closed and handed focus back to Aa, and
 * returns it there.
 */
function PageRow({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      className="st-sheet-disclosure"
      aria-haspopup="dialog"
      onClick={(event) => {
        const sheet = event.currentTarget.closest(
          '[data-slot="sheet-content"]',
        );
        onClose();
        const open = () =>
          import("@/components/prefs/page-popover/page-host").then(
            ({ openPage }) => openPage({ kind: "sheet" }, sheet),
            () =>
              announceLater(PAGE_LOAD_FAILED, {
                action: { label: "Retry", run: open },
              }),
          );
        open();
      }}
    >
      <FileTextIcon className="size-3.5 shrink-0" aria-hidden="true" />
      <span>Page</span>
      <ChevronRightIcon
        aria-hidden="true"
        className="st-sheet-disclosure-chevron rtl:-scale-x-100"
      />
    </button>
  );
}

/**
 * Body of the phone "Text format" sheet (spec §4.7, design pass §6, §13.1):
 * Style first (used more than colour, F16), then Colours, the slot's
 * tools (below 360px), Your formats, Size, Align, Block (move up, move
 * down, duplicate), More (Redo below 404px, Outdent, underline,
 * strikethrough, clear formatting, Link, Theme, Page) and Document (Word
 * count, Download as .tinydoc and .md on the web, Print), then Send a copy
 * on desktop (P2.8+: the ⋯ submenu's exports and copy). Every formatting control is a registry action (`ActionButton`,
 * `FontSizeStepper` over `size.*`, `ColorPanel` over `color.*`), so the
 * reasons (title, headings, code, read-only) and `aria-pressed` states are
 * the row's. Part of the phone bar's lazy chunk (contract A9).
 */
export function FormatSheetBody({
  editor,
  recent,
  onClose,
  removing = false,
}: {
  editor: Editor;
  /** Opened for `formats.remove`: Your formats shows its Remove list. */
  removing?: boolean;
  /** Closes the sheet (before an action that opens a popover over the page). */
  onClose: () => void;
  /** M3, read by the bar (ready before the sheet opens); frozen while open. */
  recent: readonly RecentColor[];
}) {
  // Download's chunk on idle, so the Document section works offline.
  useEffect(prefetchDownload, []);
  return (
    <div className="st-sheet-body">
      {/* The sandbox's place on a phone (M21); the flag is read inline, so
          a build without the library drops it. */}
      {process.env.NEXT_PUBLIC_LIBRARY === "1" ? <PlaceRow /> : null}
      <StyleSection editor={editor} />
      {/* A pick keeps the sheet open: writers try colours (O4). */}
      <Section title="Colours">
        <ColorPanel
          editor={editor}
          recent={recent}
          focusKind="text"
          focusOnMount={false}
          layout="grid"
          caption="current"
        />
      </Section>
      <SlotSection editor={editor} onClose={onClose} />
      <SelectionSection editor={editor} onClose={onClose} />
      <Section title="Your formats">
        <SheetFormats editor={editor} onClose={onClose} removing={removing} />
      </Section>
      <Section title="Size">
        <FontSizeStepper editor={editor} />
      </Section>
      <Section title="Align">
        <div className="st-sheet-grid">
          {ALIGN_IDS.map((id) => (
            <ActionButton key={id} id={id} editor={editor} variant="phone" />
          ))}
        </div>
      </Section>
      <Section title="Block">
        <div className="st-sheet-list">
          {BLOCK_MOVE_IDS.map((id) => (
            <ActionButton
              key={id}
              id={id}
              editor={editor}
              variant="phone"
              showLabel
            />
          ))}
        </div>
      </Section>
      <Section title="More">
        <div className="st-sheet-list">
          {MORE_IDS.map((id) => (
            <ActionButton
              key={id}
              id={id}
              editor={editor}
              variant="phone"
              showLabel
            />
          ))}
          <LinkRow editor={editor} onClose={onClose} />
          <ThemeToggle cycle />
          <PageRow onClose={onClose} />
        </div>
      </Section>
      <Section title="Document">
        <div className="st-sheet-list" onClickCapture={onClose}>
          {DOCUMENT_IDS.map((id) => (
            <ActionButton
              key={id}
              id={id}
              editor={editor}
              variant="phone"
              showLabel
            />
          ))}
        </div>
      </Section>
      {process.env.NEXT_PUBLIC_APP_TARGET === "desktop" ? (
        <Section title={sendCopySection()}>
          <div className="st-sheet-list" onClickCapture={onClose}>
            {[...SEND_COPY_ITEMS, ...(isMac() ? (["share"] as const) : [])].map(
              (kind: SendCopyKind) => {
                const Icon = SEND_COPY_ICONS[kind];
                return (
                  <button
                    key={kind}
                    type="button"
                    className="st-sheet-disclosure"
                    data-action-id={`document.sendCopy.${kind}`}
                    onClick={() => requestSendCopy(kind)}
                  >
                    <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{sendCopyLabel(kind)}</span>
                  </button>
                );
              },
            )}
          </div>
          <p className="px-1 pt-2 text-xs text-muted-foreground">
            {sendCopyNote()}
          </p>
        </Section>
      ) : null}
    </div>
  );
}
