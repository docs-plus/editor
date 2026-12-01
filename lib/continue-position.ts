import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";

import { isShareNamespace } from "@/lib/sharing/share-name";

/**
 * "Continue where you left off" (spec M15), lazy chunk only. Remembers,
 * per document and on this device only, the section the writer's caret was
 * in: the section heading's `data-toc-id`, a random id the document already
 * carries, never its text. Never Yjs, the server, URLs or analytics.
 *
 * Not in `STORAGE_KEYS` (pinned by the contract test), like the folds'
 * `tinydocy-folds-<id>`. View state, so "Forget my choices" keeps it. Every
 * storage call sits in try/catch and every read re-validates.
 *
 * Imports nothing from the editor chunk: a module both chunks import is
 * split out of the editor group and costs it bytes (the contract's continue
 * amendment).
 */

import {
  CONTINUE_STORAGE_KEY,
  PREFS_VERSION,
  UI_STORAGE_KEY,
} from "@/lib/prefs/keys";

export { CONTINUE_STORAGE_KEY };
export const CONTINUE_MAX_DOCS = 30;
export const CONTINUE_MAX_AGE_DAYS = 14;
/** Sections whose heading is one of the first top-level blocks are skipped. */
export const CONTINUE_MIN_BLOCK = 3;

const VERSION = 1;
const MAX_AGE_MS = CONTINUE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
const MAX_PAYLOAD_CHARS = 16 * 1024;
const MAX_ID_LENGTH = 64;

/** `REMEMBER_CHOICES_ENABLED`, read here so this chunk skips its module. */
const ENABLED = process.env.NEXT_PUBLIC_REMEMBER_CHOICES !== "0";

export interface ContinueEntry {
  /** The section heading's `data-toc-id`. */
  id: string;
  /** When it was recorded (epoch ms). */
  at: number;
}

type Entries = Map<string, ContinueEntry>;

function isEntry(value: unknown): value is ContinueEntry {
  if (typeof value !== "object" || value === null) return false;
  const { id, at } = value as Record<string, unknown>;
  return (
    typeof id === "string" &&
    id.length > 0 &&
    id.length <= MAX_ID_LENGTH &&
    typeof at === "number" &&
    Number.isFinite(at)
  );
}

/** The stored entries younger than 14 days; anything malformed is dropped. */
function load(now: number): Entries {
  const entries: Entries = new Map();
  let parsed: unknown;
  try {
    const raw = localStorage.getItem(CONTINUE_STORAGE_KEY);
    if (!raw || raw.length > MAX_PAYLOAD_CHARS) return entries;
    parsed = JSON.parse(raw);
  } catch {
    return entries;
  }
  if (typeof parsed !== "object" || parsed === null) return entries;
  const { v, docs } = parsed as Record<string, unknown>;
  if (v !== VERSION || typeof docs !== "object" || docs === null) {
    return entries;
  }
  for (const name of Object.keys(docs)) {
    if (name === "__proto__") continue;
    const entry = (docs as Record<string, unknown>)[name];
    if (isEntry(entry) && now - entry.at < MAX_AGE_MS) {
      entries.set(name, { id: entry.id, at: entry.at });
    }
  }
  return entries;
}

function save(entries: Entries): void {
  const newest = [...entries]
    .sort(([, a], [, b]) => b.at - a.at)
    .slice(0, CONTINUE_MAX_DOCS);
  try {
    if (newest.length === 0) {
      localStorage.removeItem(CONTINUE_STORAGE_KEY);
      return;
    }
    localStorage.setItem(
      CONTINUE_STORAGE_KEY,
      JSON.stringify({ v: VERSION, docs: Object.fromEntries(newest) }),
    );
  } catch {
    // Storage full or unavailable: nothing to continue next time.
  }
}

let killSwitchCleared = false;

/** The last `tinydocy-ui` string read, and what it said. */
let uiCache: { raw: string | null; off: boolean } | null = null;

/**
 * The `rememberPlace` preference (preferences design §2.1 row 18, default
 * on), read straight from its `tinydocy-ui` slot: this chunk imports only
 * the dependency-free `lib/prefs/keys`, never the schema. The parse is
 * cached by the raw string. Turning it off already deleted the stored
 * places.
 */
function rememberPlaceOff(): boolean {
  let raw: string | null;
  try {
    raw = localStorage.getItem(UI_STORAGE_KEY);
  } catch {
    return false;
  }
  if (uiCache?.raw === raw) return uiCache.off;
  let off = false;
  if (raw && raw.length <= MAX_PAYLOAD_CHARS * 4) {
    try {
      const payload = JSON.parse(raw) as {
        v?: unknown;
        slots?: { rememberPlace?: { last?: unknown } };
      } | null;
      off =
        payload?.v === PREFS_VERSION &&
        payload.slots?.rememberPlace?.last === false;
    } catch {
      // Not JSON: nothing turned it off.
    }
  }
  uiCache = { raw, off };
  return off;
}

/** Under the kill switch, removes what an earlier build stored, once. */
function enabled(): boolean {
  if (ENABLED) return !rememberPlaceOff();
  if (!killSwitchCleared) {
    killSwitchCleared = true;
    try {
      localStorage.removeItem(CONTINUE_STORAGE_KEY);
    } catch {
      // Unavailable storage holds nothing to clear.
    }
  }
  return false;
}

export function readContinueEntry(
  documentName: string,
  now = Date.now(),
): ContinueEntry | null {
  if (!enabled()) return null;
  return load(now).get(documentName) ?? null;
}

export function writeContinueEntry(
  documentName: string,
  id: string,
  now = Date.now(),
): void {
  // The `/s/` view stores nothing about a share on this device (P4.3).
  if (!enabled() || isShareNamespace(documentName)) return;
  const entries = load(now);
  entries.set(documentName, { id, at: now });
  save(entries);
}

export function deleteContinueEntry(documentName: string): void {
  if (!enabled()) return;
  const entries = load(Date.now());
  if (entries.delete(documentName)) save(entries);
}

const LABEL_MAX = 40;
/**
 * Control and format characters (bidi controls, zero-width, BOM, soft
 * hyphen) and the letters that render blank (Hangul fillers, braille
 * blank). Combining marks stay: many scripts need them, and the label's
 * `truncate` clips any stacked marks.
 */
const UNSAFE_LABEL_CHARS = /[\p{Cc}\p{Cf}\u115f\u1160\u2800\u3164\uffa0]/gu;

/**
 * A heading's text as the chip shows it. Anyone can write a heading, so
 * characters that could hide, reorder or spoof the chip's text or Go's
 * accessible name are dropped and whitespace collapses; then the first 40
 * code points, with an ellipsis. Empty when nothing visible is left.
 */
export function sectionLabel(text: string): string {
  // A bounded prefix first: a heading can be as long as a document.
  const chars = Array.from(
    text
      .slice(0, LABEL_MAX * 8)
      .replace(UNSAFE_LABEL_CHARS, "")
      .replace(/\s+/g, " ")
      .trim(),
  );
  if (chars.length <= LABEL_MAX) return chars.join("");
  return `${chars
    .slice(0, LABEL_MAX - 1)
    .join("")
    .trimEnd()}…`;
}

/**
 * The section `pos` is in: the nearest heading at or before it, other than
 * the title. Null when there is none, or when that heading is one of the
 * first `CONTINUE_MIN_BLOCK` top-level blocks (the writer is near the top).
 */
export function sectionHeadingAt(
  doc: PMNode,
  pos: number,
): { id: string; index: number } | null {
  const last = Math.min(doc.resolve(pos).index(0), doc.childCount - 1);
  for (let index = last; index >= 1; index--) {
    const node = doc.child(index);
    if (node.type.name !== "heading") continue;
    const id = node.attrs["data-toc-id"];
    if (typeof id !== "string" || id.length === 0) continue;
    return index >= CONTINUE_MIN_BLOCK ? { id, index } : null;
  }
  return null;
}

/**
 * Records the caret's section when the writer leaves the text: on editor
 * blur, and on `visibilitychange` (hidden), `pagehide` and the returned
 * release (a tab switch unmounts the chip) while the editor has focus.
 *
 * Only a place the writer chose counts: nothing is recorded until their
 * first selection or edit (or the text already has focus at install). Transactions nobody typed do not count: remote
 * ones (`isRemote`), appended ones (heading ids) and those kept out of
 * history (the seed). So opening a document, dismissing the chip (which
 * focuses the text where it was) and leaving keeps the old entry. A caret
 * near the top deletes it. The transaction listener goes at that first
 * selection or edit, so there is no work per keystroke. The release is
 * idempotent.
 */
export function installContinueRecorder(
  editor: Editor,
  documentName: string,
  isRemote: (transaction: Transaction) => boolean,
): () => void {
  // Focus before the chunk loaded came from the writer: nothing else
  // focuses the text that early (Go and Dismiss live in this chunk).
  let armed = editor.view.hasFocus();
  let lastWritten: string | null | undefined;

  const onTransaction = ({ transaction: tr }: { transaction: Transaction }) => {
    if (!tr.selectionSet && !tr.docChanged) return;
    if (
      isRemote(tr) ||
      tr.getMeta("appendedTransaction") ||
      tr.getMeta("addToHistory") === false
    ) {
      return;
    }
    armed = true;
    editor.off("transaction", onTransaction);
  };
  const record = () => {
    if (!armed || editor.isDestroyed) return;
    const { doc, selection } = editor.state;
    const id = sectionHeadingAt(doc, selection.head)?.id ?? null;
    if (id === lastWritten) return;
    lastWritten = id;
    if (id) writeContinueEntry(documentName, id);
    else deleteContinueEntry(documentName);
  };
  const recordIfFocused = () => {
    if (!editor.isDestroyed && editor.view.hasFocus()) record();
  };
  const onVisibility = () => {
    if (document.visibilityState === "hidden") recordIfFocused();
  };

  if (!armed) editor.on("transaction", onTransaction);
  editor.on("blur", record);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", recordIfFocused);

  let released = false;
  return () => {
    if (released) return;
    released = true;
    recordIfFocused();
    editor.off("transaction", onTransaction);
    editor.off("blur", record);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pagehide", recordIfFocused);
  };
}
