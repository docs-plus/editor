"use client";

/**
 * Quick Open (⌘O / Ctrl+O; UX §4.3, search-linking §3.3–3.7, §8, D24):
 * titles, tags and folder names only, never document text, through the
 * shared normalizer. Empty query: the 8 most recent. `tag:` and `in:`
 * become removable chips once a space follows them, and autocomplete tag
 * and folder names while typed; Backspace at the start removes the last
 * chip. No match: a Create row (words only) and the sentence that says
 * what search looks at. Enter opens, ⌘Enter opens in a new tab, ⌥⌘Enter
 * (Shift+Enter off macOS) in a new window, Esc closes and returns focus.
 * On a phone it is a full-screen sheet with the field at the top, riding
 * the keyboard (phones and tablets §4.5, M21).
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";

import {
  Command,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  CloseIcon,
  FilePlusIcon,
  FileTextIcon,
  FolderIcon,
  TagIcon,
  TrashIcon,
} from "@/lib/icons";
import { folderPath, indexFolders } from "@/lib/library/folder-rules";
import { openTarget } from "@/lib/library/library-keys";
import {
  type QuickOpenLibrary,
  quickOpenQuery,
  type Range,
  searchDocuments,
} from "@/lib/library/quick-open-search";
import { nameCollator } from "@/lib/library/tree-rows";
import { normalizeSearchText } from "@/lib/search/normalize";
import {
  formatOperator,
  type PendingOperator,
  parseQuery,
  pendingOperator,
  type QueryOperator,
  takeOperators,
} from "@/lib/search/query";
import { isMac } from "@/lib/shortcuts";

import { useLibrary } from "./library-context";
import { LibrarySurface } from "./library-surface";

const CREATE = "\u0000create";
const SUGGESTION = "\u0000op:";
/** "5 documents" is said once results settle, not per keystroke. */
const SETTLE_MS = 500;
const SUGGESTION_LIMIT = 8;

interface Suggestion {
  readonly operator: QueryOperator;
  /** As listed: the tag, the folder path, or Trash. */
  readonly label: string;
}

/** Tag names, folder paths or Trash for the `tag:` / `in:` being typed. */
export function operatorSuggestions(
  library: QuickOpenLibrary,
  pending: PendingOperator,
): Suggestion[] {
  const prefix = normalizeSearchText(pending.prefix);
  // Names that start with what was typed first, then the rest.
  const rank = (name: string) => {
    const at = normalizeSearchText(name).indexOf(prefix);
    return at < 0 ? -1 : at === 0 ? 0 : 1;
  };
  const pick = <T,>(items: readonly T[], name: (item: T) => string) =>
    items
      .map((item) => ({ item, rank: rank(name(item)) }))
      .filter((entry) => entry.rank >= 0)
      .sort(
        (a, b) =>
          a.rank - b.rank || nameCollator.compare(name(a.item), name(b.item)),
      )
      .slice(0, SUGGESTION_LIMIT)
      .map((entry) => entry.item);
  if (pending.kind === "tag") {
    return pick(library.tags ?? [], (tag) => tag.name).map((tag) => ({
      operator: { kind: "tag", value: tag.name },
      label: tag.name,
    }));
  }
  const folders = indexFolders(library.folders);
  const found: Suggestion[] = pick(
    library.folders,
    (folder) => folder.name,
  ).map((folder) => {
    const names = folderPath(folders, folder.id).map((entry) => entry.name);
    return {
      operator: { kind: "in", segments: names },
      label: names.join(" › "),
    };
  });
  if ("trash".startsWith(prefix)) {
    found.push({ operator: { kind: "trash" }, label: "Trash" });
  }
  return found;
}

function operatorLabel(operator: QueryOperator): string {
  return operator.kind === "trash"
    ? "In Trash"
    : operator.kind === "tag"
      ? `Tag: ${operator.value}`
      : `In: ${operator.segments.join(" › ")}`;
}

/** `text` with `ranges` in <mark> (bold, never colour alone). */
export function Highlighted({
  text,
  ranges,
}: {
  text: string;
  ranges: readonly Range[];
}) {
  if (ranges.length === 0) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) parts.push(text.slice(at, start));
    parts.push(<mark key={start}>{text.slice(start, end)}</mark>);
    at = end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

/**
 * The query's words: the operator being typed narrows nothing until it is
 * picked or ended. Its own parse, so `pending` (passed on to the
 * suggestions) never feeds the results' memo.
 */
function typedWords(query: string): string {
  const pending = pendingOperator(query);
  return pending ? query.slice(0, pending.start) : query;
}

export function QuickOpen({ onClose }: { onClose: (opened: boolean) => void }) {
  const { snapshot, actions, index, phone } = useLibrary();
  const [query, setQuery] = useState("");
  const [chips, setChips] = useState<readonly QueryOperator[]>([]);
  const [value, setValue] = useState("");
  const [spoken, setSpoken] = useState("");
  const statusId = useId();
  const pending = pendingOperator(query);
  const words = typedWords(query);
  // Chips go to the compiler as they are, never re-parsed from text: a
  // tag `5" screws` or a folder "A/B" stays whole.
  const results = useMemo(
    () => searchDocuments(snapshot, quickOpenQuery(chips, words)),
    [snapshot, chips, words],
  );
  // Tags and folders are few: no memo needed.
  const suggestions = pending ? operatorSuggestions(snapshot, pending) : [];
  const searching = chips.length > 0 || words.trim() !== "";
  // Create only from words: a title is never "tag:finance".
  const createTitle =
    chips.length === 0 && parseQuery(words).operators.length === 0
      ? words.trim()
      : "";
  const libraryEmpty = snapshot.items.length === 0;

  useEffect(() => {
    const timer = setTimeout(() => {
      if (!searching) setSpoken("");
      else if (results.length === 0) setSpoken("No documents match.");
      else
        setSpoken(
          `${results.length} ${results.length === 1 ? "document" : "documents"}`,
        );
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [results, searching]);

  const open = (id: string, target: ReturnType<typeof openTarget>) => {
    onClose(true);
    actions.open(id, target);
  };

  const create = (target: ReturnType<typeof openTarget>) => {
    const entry = index.create({ title: createTitle, folderId: null });
    if (!entry) return;
    onClose(true);
    actions.open(entry.id, target);
  };

  const choose = (suggestion: Suggestion) => {
    setChips((current) => [...current, suggestion.operator]);
    setQuery((current) => {
      const at = pendingOperator(current)?.start ?? current.length;
      return current.slice(0, at);
    });
  };

  const run = (selected: string, target: ReturnType<typeof openTarget>) => {
    if (selected === CREATE) create(target);
    else if (selected.startsWith(SUGGESTION)) {
      const suggestion = suggestions[Number(selected.slice(SUGGESTION.length))];
      if (suggestion) choose(suggestion);
    } else if (selected) open(selected, target);
  };

  const inputRef = useRef<HTMLInputElement>(null);
  const removeChip = (at: number) => {
    setChips((current) => current.filter((_, k) => k !== at));
    // The chip's button goes with it: focus returns to the field.
    inputRef.current?.focus();
  };

  const mac = isMac();
  return (
    <LibrarySurface
      phone={phone}
      kind="full"
      title={phone ? "Search" : "Quick Open"}
      titleHidden
      className="lib-dialog lib-quick-open"
      onClose={() => onClose(false)}
    >
      <Command
        shouldFilter={false}
        loop
        value={value}
        onValueChange={setValue}
        label="Quick Open"
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          const target = openTarget(event, mac);
          if (target === "current") return;
          event.preventDefault();
          event.stopPropagation();
          run(value, target);
        }}
      >
        <CommandInput
          ref={inputRef}
          value={query}
          onValueChange={(next) => {
            const taken = takeOperators(next);
            if (taken.operators.length > 0) {
              setChips((current) => [...current, ...taken.operators]);
            }
            setQuery(taken.text);
          }}
          onKeyDown={(event) => {
            const input = event.currentTarget;
            if (
              event.key === "Backspace" &&
              chips.length > 0 &&
              input.selectionStart === 0 &&
              input.selectionEnd === 0
            ) {
              event.preventDefault();
              removeChip(chips.length - 1);
            }
          }}
          placeholder="Search titles, tags and folders"
          enterKeyHint="search"
          aria-describedby={statusId}
        />
        {chips.length > 0 ? (
          <ul className="lib-chips lib-qo-chips" aria-label="Search filters">
            {chips.map((chip, at) => (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: chips repeat
                key={at}
                className="lib-tag-chip lib-tag-chip-filter"
              >
                <bdi dir="auto">{operatorLabel(chip)}</bdi>
                <button
                  type="button"
                  aria-label={`Remove filter ${formatOperator(chip)}`}
                  onClick={() => removeChip(at)}
                >
                  <CloseIcon aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <CommandList className="lib-qo-list">
          {suggestions.map((suggestion, at) => (
            <CommandItem
              // By value: the folder "A/B" and the path A › B differ.
              key={JSON.stringify(suggestion.operator)}
              value={`${SUGGESTION}${at}`}
              onSelect={() => choose(suggestion)}
              className="lib-qo-row"
            >
              {suggestion.operator.kind === "tag" ? (
                <TagIcon aria-hidden="true" />
              ) : suggestion.operator.kind === "trash" ? (
                <TrashIcon aria-hidden="true" />
              ) : (
                <FolderIcon aria-hidden="true" />
              )}
              <span className="lib-qo-title">
                <span className="sr-only">
                  {suggestion.operator.kind === "tag" ? "Tag " : "In "}
                </span>
                <bdi dir="auto">{suggestion.label}</bdi>
              </span>
            </CommandItem>
          ))}
          {results.map((result) => (
            <CommandItem
              key={result.id}
              value={result.id}
              onSelect={() => open(result.id, "current")}
              className="lib-qo-row"
            >
              <FileTextIcon aria-hidden="true" />
              <span className="lib-qo-title">
                <bdi dir="auto">
                  <Highlighted
                    text={result.title}
                    ranges={result.titleRanges}
                  />
                </bdi>
              </span>
              <ResultPlace result={result} />
            </CommandItem>
          ))}
          {searching && results.length === 0 && !pending ? (
            <>
              {createTitle ? (
                <CommandItem
                  value={CREATE}
                  onSelect={() => create("current")}
                  className="lib-qo-row"
                >
                  <FilePlusIcon aria-hidden="true" />
                  <span className="lib-qo-title">
                    Create “<bdi dir="auto">{createTitle}</bdi>”
                  </span>
                </CommandItem>
              ) : (
                <p className="lib-qo-note">No documents match.</p>
              )}
              <p className="lib-qo-note">
                Search looks at titles, tags and folders, not inside documents.
              </p>
            </>
          ) : null}
          {!searching && libraryEmpty ? (
            <p className="lib-qo-note">
              No documents yet. Type a title to create one.
            </p>
          ) : null}
        </CommandList>
        {/* Key hints: a phone has no keys to hint at. */}
        {phone ? null : (
          <div className="lib-qo-foot" aria-hidden="true">
            <span>
              <kbd dir="ltr">↵</kbd> Open
            </span>
            <span>
              <kbd dir="ltr">{mac ? "⌘↵" : "Ctrl+↵"}</kbd> New tab
            </span>
            <span>
              <kbd dir="ltr">{mac ? "⌥⌘↵" : "Shift+↵"}</kbd> New window
            </span>
            <span className="lib-qo-foot-end">
              <kbd dir="ltr">esc</kbd> Close
            </span>
          </div>
        )}
      </Command>
      <p id={statusId} className="sr-only" aria-live="polite">
        {spoken}
      </p>
    </LibrarySurface>
  );
}

/**
 * The row's second column (§8): "In Trash", the matching tag, or the
 * folder path. The accessible name reads "Q4 plan, tagged Finance" or
 * "Q4 plan, in Library › Work › Q4".
 */
function ResultPlace({
  result,
}: {
  result: ReturnType<typeof searchDocuments>[number];
}) {
  if (result.inTrash) {
    return (
      <>
        <span className="sr-only">, </span>
        <span className="lib-qo-path">In Trash</span>
      </>
    );
  }
  if (result.tag) {
    return (
      <>
        <span className="sr-only">, </span>
        <span className="lib-qo-path">
          tagged{" "}
          <bdi dir="auto">
            <Highlighted text={result.tag.name} ranges={result.tag.ranges} />
          </bdi>
        </span>
      </>
    );
  }
  return (
    <>
      <span className="sr-only">, in </span>
      <span className="lib-qo-path">
        {["Library", ...result.path].map((name, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: path segments repeat
          <span key={at}>
            {at > 0 ? " › " : ""}
            <bdi dir="auto">
              <Highlighted
                text={name}
                ranges={at > 0 ? (result.pathRanges[at - 1] ?? []) : []}
              />
            </bdi>
          </span>
        ))}
      </span>
    </>
  );
}
