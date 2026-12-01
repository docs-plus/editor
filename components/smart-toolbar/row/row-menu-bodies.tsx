"use client";

import type { Editor } from "@tiptap/react";
import { type ReactNode, useEffect, useId, useState } from "react";

import {
  DropdownMenuCheckboxItem,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuReason,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { useActionView } from "@/hooks/use-editor-context";
import { useToolbarDensity } from "@/hooks/use-toolbar-density";
import { announceLater } from "@/lib/announce-later";
import { editorActions } from "@/lib/editor-actions";
// Installs Block and Document's checks and runs (P2.12) in the registry,
// keeping the block-move engine out of the editor chunk.
import { prefetchDownload } from "@/lib/editor-actions/document-actions-body";
import { runAction } from "@/lib/editor-actions/registry";
import {
  FileDownIcon,
  HistoryIcon,
  ShareIcon,
  SquareCheckIcon,
  SquareIcon,
} from "@/lib/icons";
import { VERSION_HISTORY_EVENT } from "@/lib/platform/doc-versions";
import {
  requestSendCopy,
  SEND_COPY_ITEMS,
  SEND_COPY_NOTE,
  type SendCopyKind,
} from "@/lib/platform/send-copy";
import {
  PAGE_LOAD_FAILED,
  WIDTH_LABELS,
  WIDTH_ORDER,
} from "@/lib/prefs/page-copy";
import type { PageWidth } from "@/lib/prefs/schema";
import { isMac } from "@/lib/shortcuts";
import {
  readThemePreference,
  setTheme,
  THEME_PREFERENCES,
  type ThemePreference,
} from "@/lib/theme";

import { lazySurface } from "../lazy-surface";
import { SEND_COPY_ICONS } from "../send-copy-icons";
import { ActionMenuItem, ActionRadioItem } from "./menu-items";

/*
 * The row menus' items (menu chunk, `menu-bodies.ts`); their triggers are
 * `style-menu.tsx`, `align-menu.tsx` and `overflow-menu.tsx`.
 */

const STYLE_IDS = [
  ["style.paragraph", "paragraph"],
  ["style.heading1", "heading-1"],
  ["style.heading2", "heading-2"],
  ["style.heading3", "heading-3"],
  ["style.heading4", "heading-4"],
  ["style.heading5", "heading-5"],
  ["style.heading6", "heading-6"],
] as const;

/** Your formats (design pass §4): a lazy chunk, fetched on first open. */
const StyleFormats = lazySurface(() =>
  import("../formats/style-formats").then((module) => module.StyleFormats),
);

/** Text style ▾: the `style.*` actions, then Your formats. */
export function StyleMenuItems({
  editor,
  value,
  onPicked,
  removing,
}: {
  editor: Editor;
  /** The radio value of the current style ("heading-2"), or "". */
  value: string;
  onPicked: () => void;
  /** Opened at "Remove a format ▸" (the `formats.remove` intent). */
  removing: boolean;
}) {
  return (
    <>
      <DropdownMenuRadioGroup value={value}>
        {STYLE_IDS.map(([id, style]) => (
          <ActionRadioItem
            key={id}
            id={id}
            value={style}
            editor={editor}
            onPicked={onPicked}
          />
        ))}
      </DropdownMenuRadioGroup>
      <StyleFormats editor={editor} onPicked={onPicked} removing={removing} />
    </>
  );
}

const ALIGNS = ["left", "center", "right", "justify"] as const;
const DIRECTIONS = ["auto", "ltr", "rtl"] as const;

/**
 * Align ▾ (and the T3 ¶ menu's first group): the `align.*` actions, with
 * their icons and shortcuts like Outdent and Indent beside them in ¶, then
 * the block's text direction (`dir.*`, P2.13).
 */
export function AlignMenuItems({
  editor,
  value,
  onPicked,
}: {
  editor: Editor;
  value: string;
  onPicked: () => void;
}) {
  const direction = useActionView("dir.auto", editor)?.value ?? "auto";
  return (
    <>
      <DropdownMenuRadioGroup value={value}>
        {ALIGNS.map((align) => (
          <ActionRadioItem
            key={align}
            id={`align.${align}`}
            value={align}
            editor={editor}
            onPicked={onPicked}
            decorated
          />
        ))}
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <MenuGroup label="Text direction">
        <DropdownMenuRadioGroup value={direction}>
          {DIRECTIONS.map((dir) => (
            <ActionRadioItem
              key={dir}
              id={`dir.${dir}`}
              value={dir}
              editor={editor}
              onPicked={onPicked}
              decorated
            />
          ))}
        </DropdownMenuRadioGroup>
      </MenuGroup>
    </>
  );
}

/** Text group: toggles as checkbox items, then plain commands (spec §9.2). */
const TOGGLES = ["mark.superscript", "mark.subscript", "mark.inlineCode"];
const TEXT_COMMANDS = ["format.clear", "repeat.copy"];
/** Block (details spec E4, menu only in v1) and Document (E3, E6). */
const BLOCK_IDS = ["block.moveUp", "block.moveDown", "block.duplicate"];
/**
 * Download ▸ (P2.10): the web only. The desktop app's session refuses
 * downloads until managed export (P2.8); folded at build time.
 */
const DOWNLOADS =
  process.env.NEXT_PUBLIC_APP_TARGET === "desktop"
    ? []
    : ([
        ["document.downloadTinydoc", "TinyDocy document (.tinydoc)"],
        ["document.downloadMarkdown", "Markdown (.md)"],
      ] as const);

const THEME_LABELS: Record<ThemePreference, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

/**
 * Appearance ▸ System, Light, Dark (F3), at every width. The row button
 * and the phone sheet only flip Light and Dark; System lives here until the
 * Settings dialog (W13). Read when the submenu opens, so a change made by
 * the row button or the OS listener is never stale. Inset and icon-less,
 * like Simplified toolbar.
 */
function AppearanceMenu() {
  const [value, setValue] = useState<ThemePreference>("system");
  return (
    <DropdownMenuSub
      onOpenChange={(open) => {
        if (open) setValue(readThemePreference());
      }}
    >
      <DropdownMenuSubTrigger inset>
        <span>Appearance</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-32">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            const preference = next as ThemePreference;
            setValue(preference);
            setTheme(preference);
          }}
        >
          {THEME_PREFERENCES.map((preference) => (
            <DropdownMenuRadioItem
              key={preference}
              value={preference}
              closeOnClick
            >
              {THEME_LABELS[preference]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/**
 * The page controls' lazy chunk (`components/prefs/page-popover`): the
 * Page popover and the prefs store's page write path, which Page width
 * uses too. One chunk, fetched when ⋯ opens: the menu chunk carries none
 * of the store, and Page… opens at once.
 */
const loadPageControls = () =>
  import("@/components/prefs/page-popover/page-host");

/**
 * View › Page width ▸ (bubble design §9.1, preferences design §4.5): the
 * app-wide width in the sandbox, this document's on a library host, at
 * once (§2.1 rows 7, 8). In `classic` no
 * width is checked; a pick leaves it for Default, with Undo on the pill.
 * Read when the submenu opens, like Appearance.
 */
function PageWidthMenu() {
  const [value, setValue] = useState<PageWidth | null>(null);
  // Fetched as ⋯ opens, so the submenu's first open has it.
  useEffect(() => {
    loadPageControls().catch(() => undefined);
  }, []);
  return (
    <DropdownMenuSub
      onOpenChange={(open) => {
        if (!open) return;
        loadPageControls().then(
          ({ shownPageWidth }) => setValue(shownPageWidth()),
          () => undefined,
        );
      }}
    >
      <DropdownMenuSubTrigger inset>
        <span>Page width</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-32">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            const width = next as PageWidth;
            setValue(width);
            loadPageControls().then(
              ({ choosePageWidth }) => choosePageWidth(width),
              () => announceLater(PAGE_LOAD_FAILED),
            );
          }}
        >
          {WIDTH_ORDER.map((width) => (
            <DropdownMenuRadioItem key={width} value={width} closeOnClick>
              {WIDTH_LABELS[width]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** ⋯ while its menu is open: the popover's anchor and focus return. */
const MORE_TRIGGER =
  '[data-toolbar-group="more"] [aria-haspopup="menu"][aria-expanded="true"]';

/**
 * Page… (preferences design §4.3, §4.5): the Page popover beside ⋯, once
 * this menu has closed and handed focus back to ⋯. Like Appearance, it
 * leaves focus on ⋯ (no `onPicked`), and the popover returns it there.
 */
function PageMenuItem({ editor }: { editor: Editor }) {
  return (
    <DropdownMenuItem
      inset
      aria-haspopup="dialog"
      onClick={(event) => {
        const menu = event.currentTarget.closest('[role="menu"]');
        const anchor = document.querySelector<HTMLElement>(MORE_TRIGGER);
        const toggleOutline = () => {
          const action = editorActions.get("view.outline");
          if (action) runAction(editor, action);
        };
        const open = () =>
          loadPageControls().then(
            ({ openPage }) =>
              openPage(
                anchor
                  ? { kind: "popover", anchor, editor, toggleOutline }
                  : { kind: "sheet" },
                menu,
              ),
            () =>
              announceLater(PAGE_LOAD_FAILED, {
                action: { label: "Retry", run: open },
              }),
          );
        open();
      }}
    >
      Page…
    </DropdownMenuItem>
  );
}

/** Hides the base check: Simplified toolbar draws its own box in the icon slot. */
const OWN_BOX = "*:data-[slot=dropdown-menu-checkbox-item-indicator]:hidden";

const SIMPLE_TOOLBAR = "view.simpleToolbar";

/**
 * Simplified toolbar (A15). Checked from the remembered density, which an
 * action's `isActive` may not read (contract §3.1). Its box (☐ or ☑) sits
 * in the 16 px icon slot, in place of the base check. Like Theme, it leaves focus on ⋯ (no `onPicked`), and
 * closes first so the row never collapses under an open menu.
 */
function DensityMenuItem({ editor }: { editor: Editor }) {
  const density = useToolbarDensity();
  const view = useActionView(SIMPLE_TOOLBAR, editor);
  const reasonId = useId();
  const action = editorActions.get(SIMPLE_TOOLBAR);
  if (!action || !view) return null;
  const reason = view.enabled === true ? undefined : view.enabled.reason;
  return (
    <DropdownMenuCheckboxItem
      className={OWN_BOX}
      checked={density === "simple"}
      closeOnClick
      disabled={reason !== undefined}
      aria-describedby={reason ? reasonId : undefined}
      data-action-id={SIMPLE_TOOLBAR}
      onClick={() => runAction(editor, action)}
    >
      {density === "simple" ? (
        <SquareCheckIcon aria-hidden="true" />
      ) : (
        <SquareIcon aria-hidden="true" />
      )}
      <span>{action.label}</span>
      {reason ? (
        <DropdownMenuReason id={reasonId} className="ps-5.5">
          {reason}
        </DropdownMenuReason>
      ) : null}
    </DropdownMenuCheckboxItem>
  );
}

/**
 * Document › Download ▸ (P2.10): the open document as a file, made in the
 * page. Each item is its registry action, named by the format. Its chunk
 * is fetched on idle once ⋯ opens, so a download works offline.
 */
function DownloadMenu({
  editor,
  onPicked,
}: {
  editor: Editor;
  onPicked: () => void;
}) {
  useEffect(() => {
    if (DOWNLOADS.length > 0) prefetchDownload();
  }, []);
  if (DOWNLOADS.length === 0) return null;
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <FileDownIcon aria-hidden="true" />
        <span>Download</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-52">
        {DOWNLOADS.map(([id, label]) => (
          <ActionMenuItem
            key={id}
            id={id}
            editor={editor}
            label={label}
            onPicked={onPicked}
          />
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** A labelled group (spec §9.2): `role="group"` with a visible heading. */
function MenuGroup({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      {children}
    </DropdownMenuGroup>
  );
}

const hasAction = (id: string) => editorActions.has(id);

/**
 * Version History… (P4.8), desktop only: folded away on the web. The
 * desktop shell opens the dialog for the document on screen.
 */
function VersionHistoryMenuItem({ onPicked }: { onPicked: () => void }) {
  return (
    <DropdownMenuItem
      className="pe-8"
      data-action-id="document.versionHistory"
      onClick={() => {
        onPicked();
        window.dispatchEvent(new Event(VERSION_HISTORY_EVENT));
      }}
    >
      <HistoryIcon aria-hidden="true" />
      <span dir="auto">Version History…</span>
    </DropdownMenuItem>
  );
}

/**
 * Send a Copy ▸ (P2.8+; details spec §8.1), desktop only: folded away on
 * the web, which has Download ▸. Each item asks the desktop shell (a
 * window event) to export, copy or share the document on screen; Print
 * runs the registry's action. Share… (the macOS Share menu) is offered on
 * a Mac only. The note says a copy is a snapshot.
 */
function SendCopyMenu({
  editor,
  onPicked,
}: {
  editor: Editor;
  onPicked: () => void;
}) {
  const send = (kind: SendCopyKind) => {
    onPicked();
    requestSendCopy(kind);
  };
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-action-id="document.sendCopy">
        <ShareIcon aria-hidden="true" />
        <span>Send a Copy</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-60">
        {SEND_COPY_ITEMS.map(([kind, label]) => {
          const Icon = SEND_COPY_ICONS[kind];
          return (
            <DropdownMenuItem
              key={kind}
              data-action-id={`document.sendCopy.${kind}`}
              onClick={() => send(kind)}
            >
              <Icon aria-hidden="true" />
              <span>{label}</span>
            </DropdownMenuItem>
          );
        })}
        <ActionMenuItem
          id="document.print"
          editor={editor}
          label="Print or Save as PDF…"
          onPicked={onPicked}
        />
        {isMac() ? (
          <DropdownMenuItem
            data-action-id="document.sendCopy.share"
            onClick={() => send("share")}
          >
            <ShareIcon aria-hidden="true" />
            <span>Share…</span>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="max-w-60 text-xs font-normal text-muted-foreground">
          {SEND_COPY_NOTE}
        </DropdownMenuLabel>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/**
 * Touch tablets whose row has no room for Redo (owner decision 2026-11-22,
 * option b): the same query as the rule in `app/globals.css` that hides it
 * from the row, so Redo is in exactly one place. Read when the menu opens
 * (the body mounts then): a hidden menu item would still take ↑ ↓ focus.
 */
export const TOUCH_ROW_REDO_IN_MORE =
  "(min-width: 768px) and (max-width: 847.98px) and (pointer: coarse)";

const redoInMore = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia(TOUCH_ROW_REDO_IN_MORE).matches;

/**
 * ⋯ More formatting (spec §9.2): Text (superscript, subscript, inline code,
 * clear formatting, paint format), Block (move up, move down, duplicate),
 * View (Page width, Page…, Simplified toolbar, Appearance), Document (Word
 * count, Download ▸ on the web, Print…, then Send a Copy ▸ and Version
 * History… on desktop), Help (All actions…), then Forget my choices on its
 * own. Every row keeps
 * the 16 px leading slot, so the labels line up. On a touch tablet whose
 * row hides Redo, Redo leads, on its own (`TOUCH_ROW_REDO_IN_MORE`).
 */
export function OverflowMenuItems({
  editor,
  onPicked,
}: {
  editor: Editor;
  onPicked: () => void;
}) {
  const plain = (id: string) => (
    <ActionMenuItem
      key={id}
      id={id}
      editor={editor}
      checkColumn
      onPicked={onPicked}
    />
  );
  return (
    <>
      {redoInMore() ? (
        <>
          {plain("history.redo")}
          <DropdownMenuSeparator />
        </>
      ) : null}
      <MenuGroup label="Text">
        {TOGGLES.map((id) => (
          <ActionMenuItem
            key={id}
            id={id}
            editor={editor}
            checkbox
            onPicked={onPicked}
          />
        ))}
        {TEXT_COMMANDS.filter(hasAction).map(plain)}
      </MenuGroup>
      <DropdownMenuSeparator />
      <MenuGroup label="Block">{BLOCK_IDS.map(plain)}</MenuGroup>
      <DropdownMenuSeparator />
      <MenuGroup label="View">
        <PageWidthMenu />
        <PageMenuItem editor={editor} />
        <DensityMenuItem editor={editor} />
        <AppearanceMenu />
      </MenuGroup>
      <DropdownMenuSeparator />
      <MenuGroup label="Document">
        {plain("document.wordCount")}
        <DownloadMenu editor={editor} onPicked={onPicked} />
        {plain("document.print")}
        {process.env.NEXT_PUBLIC_APP_TARGET === "desktop" ? (
          <>
            <SendCopyMenu editor={editor} onPicked={onPicked} />
            <VersionHistoryMenuItem onPicked={onPicked} />
          </>
        ) : null}
      </MenuGroup>
      {hasAction("palette.open") ? (
        <>
          <DropdownMenuSeparator />
          <MenuGroup label="Help">{plain("palette.open")}</MenuGroup>
        </>
      ) : null}
      {hasAction("memory.forget") ? (
        <>
          <DropdownMenuSeparator />
          {plain("memory.forget")}
        </>
      ) : null}
    </>
  );
}
