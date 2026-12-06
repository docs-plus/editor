"use client";

/**
 * The action palette (spec §4.4, M11). Lazy chunk: loaded on the first
 * Alt+/ by `CommandPaletteHost`. Mounted only while open, so each open
 * takes a fresh snapshot of the context and Recent and nothing lingers
 * after close. It never captures or rebuilds the selection: ProseMirror
 * keeps it while focus is in the dialog (a NodeSelection or CellSelection
 * stays one), and y-tiptap remaps it across remote edits.
 */
import type { Editor } from "@tiptap/core";
import { defaultFilter } from "cmdk";
import {
  lazy,
  type RefObject,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { openShortcutSheet } from "@/components/shortcut-sheet/open-shortcut-sheet";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
  useCommandState,
} from "@/components/ui/command";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { editorActions } from "@/lib/editor-actions";
import {
  ariaKeyShortcuts,
  formatKeyCombo,
} from "@/lib/editor-actions/key-combo";
import { loadPrefsActions } from "@/lib/editor-actions/prefs-actions";
import { runAction } from "@/lib/editor-actions/registry";
import type { AnyAction } from "@/lib/editor-actions/types";
import {
  formatsSaveAction,
  getV11Engine,
  loadV11Engine,
} from "@/lib/editor-actions/v11-actions";
import { computeContext } from "@/lib/editor-context/snapshot";
import { loadFormatter, t } from "@/lib/i18n/format";
import { requestTemplateAction } from "@/lib/templates/events";
import "./command-palette.scss";
import { isMac } from "@/lib/shortcuts";

import { FormatPreview } from "../formats/format-preview";
import { CheckIcon } from "../lazy-menu";
import { readPaletteRecent, rememberPaletteRecent } from "./palette-recent";
import {
  buildPaletteSections,
  type PaletteItem,
  paletteHeading,
  recentKeyOf,
  SHORTCUT_SHEET_ITEM,
} from "./palette-sections";
import type { PaletteMode } from "./palette-store";
// Installs the per-item lift behind the text styles (spec §7.2) in the
// registry, keeping it out of the editor chunk (`core/blocks.ts`).
import "@/lib/editor-actions/style-lift";
// Installs Block and Document's checks and runs (P2.12) in the registry.
import "@/lib/editor-actions/document-actions-body";
// The page and view preferences (preferences design §4.5) come from
// `prefs-actions.ts` (`usePrefsActions`), listed after the registry's.

export interface CommandPaletteProps {
  editor: Editor;
  mode: PaletteMode;
  onClose: () => void;
  /**
   * What the writer typed while this chunk loaded (#476): the search (or
   * the Save view's name) starts with it. Taken once, when the field can
   * take keys itself: that ends the host's hold, which until then keeps
   * every key typed meanwhile, Enter included.
   */
  takeTypedAhead: () => string;
  /**
   * Opens "Remove a format ▸" (the Save view's link at the cap); true when
   * a listener took it. From the host, so this chunk imports no UI intents.
   */
  onRemoveFormat: () => boolean;
}

/**
 * The Save view (design pass §7): its own chunk, fetched when it opens. A
 * failure reaches the host's boundary, which closes the palette and says
 * so.
 */
const SaveFormatForm = lazy(() =>
  import("./save-format-form").then((module) => ({
    default: module.SaveFormatForm,
  })),
);

/**
 * cmdk's scorer over the label and keywords first, the item key (an action
 * id) last, so "repeat" ranks Repeat formatting over Copy formatting
 * (`repeat.copy`), which still matches.
 */
const labelFirst = (value: string, search: string, keywords?: string[]) =>
  defaultFilter(keywords?.join(" ") ?? "", search, [value]);

/** Pause after the last keystroke before the result count is announced. */
const STATUS_DELAY_MS = 300;

function resultStatus(count: number): string {
  return t(
    "palette.status.count",
    "{count, plural, =0 {No matching actions} one {# action} other {# actions}}",
    { count },
  );
}

/**
 * Polite live region for search results (WCAG 4.1.3). Rendered for the
 * palette's whole life (a region inserted with its text is often not
 * read), empty until the search changes, then debounced so each keystroke
 * does not interrupt. cmdk's `CommandEmpty` mounts only with no results
 * and is not announced, and with no match the input loses its
 * `aria-activedescendant`, so this is the only feedback. It also reads
 * `notice` (why a row cannot run) at once. Inside the dialog: a modal
 * dialog hides `body`'s other children from assistive tech.
 */
function ResultStatus({ notice }: { notice: string }) {
  const search = useCommandState((state) => state.search);
  const count = useCommandState((state) => state.filtered.count);
  const [message, setMessage] = useState("");
  const searched = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (!searched.current && search === "") return;
    searched.current = true;
    timer.current = setTimeout(
      () => setMessage(resultStatus(count)),
      STATUS_DELAY_MS,
    );
    return () => clearTimeout(timer.current);
  }, [search, count]);
  // A pending count would talk over the reason.
  useEffect(() => {
    if (!notice) return;
    clearTimeout(timer.current);
    setMessage(notice);
  }, [notice]);
  return (
    <div role="status" aria-live="polite" className="sr-only">
      {message}
    </div>
  );
}

/**
 * Whether E's engine is installed. The host tries to load it before this
 * chunk; if that failed (offline), each open tries again.
 */
function useEngineReady(): boolean {
  const [ready, setReady] = useState(() => getV11Engine() !== null);
  useEffect(() => {
    if (ready) return;
    let live = true;
    loadV11Engine().then(
      () => live && setReady(true),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [ready]);
  return ready;
}

/**
 * The page and view preferences (`prefs-actions.ts`). Their store is the
 * one `PageFrame` loads on idle, so they are usually there at once; until
 * then (or offline) the palette lists the registry's actions alone.
 */
let loadedPrefs: readonly AnyAction[] = [];
function usePrefsActions(): readonly AnyAction[] {
  const [actions, setActions] = useState(loadedPrefs);
  useEffect(() => {
    if (actions.length > 0) return;
    let live = true;
    loadPrefsActions().then(
      (loaded) => {
        loadedPrefs = loaded;
        if (live) setActions(loaded);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [actions]);
  return actions;
}

/**
 * The rows for this open. `engineReady` is only a revision: when a late
 * engine lands, E's "still loading" rows are read again as real ones.
 */
function readSections(
  editor: Editor,
  _engineReady: boolean,
  prefs: readonly AnyAction[],
) {
  return buildPaletteSections({
    ctx: computeContext(editor),
    actions: [...editorActions.list(), ...prefs],
    recentKeys: readPaletteRecent(),
  });
}

/**
 * The row's leading `size-4` slot: a saved format's or colour's chip, else
 * the registry icon (design pass §8). Empty slots keep the labels aligned.
 */
function Lead({ item }: { item: PaletteItem }) {
  const Icon = item.icon;
  const { swatch, bundle } = item;
  return (
    <span aria-hidden="true" className="flex size-4 shrink-0 items-center">
      {bundle ? (
        <span className="st-chip">
          {/* i18n-ignore: a glyph that samples the format */}
          <FormatPreview bundle={bundle}>A</FormatPreview>
        </span>
      ) : swatch ? (
        <span
          className={`st-chip st-chip--${swatch.kind}`}
          data-token={swatch.token ?? "none"}
        >
          {
            // i18n-ignore: a glyph that samples the colour
            swatch.kind === "text" ? "A" : null
          }
        </span>
      ) : Icon ? (
        <Icon />
      ) : null}
    </span>
  );
}

/**
 * One option. An unavailable one keeps its label at full contrast, with
 * its reason as a muted second line and no shortcut (design pass §8).
 */
function PaletteRow({
  item,
  mac,
  onSelect,
}: {
  item: PaletteItem;
  mac: boolean;
  onSelect: () => void;
}) {
  const reason = item.disabledReason;
  const second = reason ?? item.detail;
  const shortcut = reason ? undefined : item.shortcut;
  return (
    <CommandItem
      value={item.key}
      keywords={[item.label, ...item.keywords]}
      data-action-id={item.actionId}
      data-unavailable={reason ? "" : undefined}
      // The glyph is hidden; the option announces the keys.
      aria-keyshortcuts={shortcut ? ariaKeyShortcuts(shortcut, mac) : undefined}
      className={second ? "min-h-12" : "min-h-8"}
      onSelect={onSelect}
    >
      <Lead item={item} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate">
          <bdi>{item.label}</bdi>
          {/* cmdk forces aria-disabled="false" on items it keeps
              navigable (spec §6.5), so the state is part of the name. */}
          {item.current ? (
            <span className="sr-only">
              {t("palette.row.current", ", current")}
            </span>
          ) : null}
          {reason ? (
            <span className="sr-only">
              {t("palette.row.unavailable", ", unavailable")}
            </span>
          ) : null}
        </span>
        {second ? (
          <span className="truncate text-xs text-muted-foreground in-data-[selected=true]:text-foreground/70">
            <bdi>{second}</bdi>
          </span>
        ) : null}
      </span>
      {item.current ? (
        <CheckIcon aria-hidden="true" data-current="" className="ml-auto" />
      ) : null}
      {shortcut ? (
        <CommandShortcut
          aria-hidden="true"
          className={item.current ? "ml-0" : undefined}
        >
          {formatKeyCombo(shortcut, mac)}
        </CommandShortcut>
      ) : null}
    </CommandItem>
  );
}

/**
 * Puts what was typed while the chunk loaded in the search (#476), as a
 * keystroke would: the input's value, then an `input` event, so cmdk
 * filters and highlights the best match itself. Taken in the frame's
 * animation callbacks, outside React's commit (where cmdk would pick its
 * highlight before the list is filtered) and still before the palette is
 * first painted; the host holds every key until then, so the text comes
 * first and anything already in the field follows it. The search stays
 * uncontrolled: a controlled one filters a render later, and an Enter
 * typed right after a query then ran the row highlighted before it.
 */
function TypedAhead({
  take,
  input,
  onDone,
}: {
  take: () => string;
  input: RefObject<HTMLInputElement | null>;
  onDone: () => void;
}) {
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      const text = take();
      const field = input.current;
      if (field && text) {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set?.call(field, text + field.value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      }
      onDone();
    });
    return () => cancelAnimationFrame(frame);
  }, [take, input, onDone]);
  return null;
}

/**
 * The ICU engine this chunk's plurals need (#404: one chunk the lazy
 * surfaces share); the host waits for it before the first render.
 */
export { loadFormatter };

export function CommandPalette({
  editor,
  mode,
  onClose,
  takeTypedAhead,
  onRemoveFormat,
}: CommandPaletteProps) {
  const [view, setView] = useState<PaletteMode>(mode);
  // The list's search only once: never again on the way back from Save.
  const [typedSearch, setTypedSearch] = useState(mode === "actions");
  const searchInput = useRef<HTMLInputElement>(null);
  const typedSearchDone = useCallback(() => setTypedSearch(false), []);
  const [notice, setNotice] = useState("");
  const mac = useMemo(() => isMac(), []);
  const engineReady = useEngineReady();
  const prefs = usePrefsActions();
  const sections = useMemo(
    () => readSections(editor, engineReady, prefs),
    [editor, engineReady, prefs],
  );
  // cmdk highlights its first item on open; make that one Enter can run.
  const firstRunnable = useMemo(
    () =>
      sections
        .flatMap((section) => section.items)
        .find((item) => !item.disabledReason)?.key,
    [sections],
  );

  // Controlled highlight. cmdk 1.1.1 only re-points the input's
  // aria-activedescendant when it moves the highlight itself, so a value
  // set from props (the first runnable item on open) left it empty;
  // `patches/cmdk@1.1.1.patch` re-syncs it on mount and on every `value`
  // change (WCAG 4.1.2, `palette.spec.ts`).
  const [value, setValue] = useState(firstRunnable ?? "");

  const close = () => {
    onClose();
    if (!editor.isDestroyed) editor.view.focus();
  };

  const select = (item: PaletteItem) => {
    if (item.disabledReason) {
      // A trailing no-break space toggles, so the same reason is read again.
      const text = t("palette.notice", "{label}: {reason}", {
        label: item.label,
        reason: item.disabledReason,
      });
      setNotice((last) => (last === text ? `${text}\u00a0` : text));
      return;
    }
    if (item.actionId === "template.new" || item.actionId === "template.save") {
      close();
      requestTemplateAction(item.actionId === "template.new" ? "new" : "save");
      return;
    }
    if (item.actionId === SHORTCUT_SHEET_ITEM.actionId) {
      close();
      rememberPaletteRecent(recentKeyOf(item));
      openShortcutSheet();
      return;
    }
    if (item.actionId === formatsSaveAction.id && item.arg === undefined) {
      setView("save-format");
      return;
    }
    const action =
      editorActions.get(item.actionId) ??
      prefs.find(({ id }) => id === item.actionId);
    close();
    if (!action || editor.isDestroyed) return;
    if (runAction(editor, action, item.arg)) {
      rememberPaletteRecent(recentKeyOf(item));
    }
  };

  const save = (name: string) => {
    if (!runAction(editor, formatsSaveAction, name)) return false;
    // The action announced "Saved format ‘X’" (or "Replaced…") already.
    rememberPaletteRecent(formatsSaveAction.id);
    close();
    return true;
  };

  return (
    <Dialog
      open
      onOpenChange={(open, details) => {
        if (open) return;
        // Esc in the save view goes back to the list; Esc there closes.
        if (details.reason === "escape-key" && view === "save-format") {
          details.cancel();
          setView("actions");
          return;
        }
        close();
      }}
    >
      <DialogContent
        data-command-palette=""
        showCloseButton={false}
        // The shared ring is a box-shadow, which forced colours drop: give
        // the popup a real edge there (spec §4.5).
        className="top-[20%] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-lg forced-colors:border forced-colors:border-[CanvasText]"
        finalFocus={false}
      >
        {view === "save-format" ? null : (
          <DialogTitle className="sr-only">
            {t("palette.title", "All actions")}
          </DialogTitle>
        )}
        {view === "save-format" ? (
          <Suspense fallback={<div className="h-80" />}>
            <SaveFormatForm
              editor={editor}
              takeTypedAhead={
                mode === "save-format" ? takeTypedAhead : undefined
              }
              onClose={close}
              onSave={save}
              onRemoveFormat={onRemoveFormat}
            />
          </Suspense>
        ) : (
          <Command
            loop
            label={t("palette.search", "Search actions")}
            value={value}
            onValueChange={setValue}
            filter={labelFirst}
          >
            {/* Back from the save view: focus returns here. */}
            <CommandInput
              autoFocus
              ref={searchInput}
              placeholder={t("palette.placeholder", "Search actions…")}
            />
            <ResultStatus notice={notice} />
            <CommandList label={t("palette.list", "Actions")}>
              <CommandEmpty>
                {t("palette.empty", "No matching actions.")}
              </CommandEmpty>
              {sections.map((section) => (
                <CommandGroup
                  key={section.heading}
                  heading={paletteHeading(section.heading)}
                >
                  {section.items.map((item) => (
                    <PaletteRow
                      key={item.key}
                      item={item}
                      mac={mac}
                      onSelect={() => select(item)}
                    />
                  ))}
                </CommandGroup>
              ))}
            </CommandList>
            {typedSearch ? (
              <TypedAhead
                take={takeTypedAhead}
                input={searchInput}
                onDone={typedSearchDone}
              />
            ) : null}
          </Command>
        )}
      </DialogContent>
    </Dialog>
  );
}
