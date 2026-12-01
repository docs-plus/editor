"use client";

/**
 * Linked from (search-linking §5, SL-8; LK4): the documents that link to
 * this one, after the last block, collapsed to one row by default
 * ("Linked from 3 documents"). Expanded, each row is a source section: its
 * title in bold, "› Heading", then up to two lines of `context` with the
 * link text in bold; activating a row opens the source at that section.
 *
 * - Rows come from the derived `links` rows (`BacklinkSource`), which the
 *   derive queue keeps for documents never opened in this session (LK4a).
 * - Read on mount, then throttled on index changes (a `derive.put` in
 *   any window changes its source document): reads stay at least
 *   {@link LINKED_FROM_REFRESH_MS} apart, and a change is read at most that
 *   long after it arrives, so a derive drain (one change a second from
 *   `index-fanout.ts`) neither re-reads constantly nor starves the list.
 * - The count is the storage's, uncapped; the rows stop at the cap
 *   (`MAX_BACKLINKS`, a part chosen by the storage's index order) with a
 *   note saying so.
 * - Hidden when nothing links here; links from this document to itself
 *   don't count (the storage leaves them out).
 * - A region labelled by its `h2` whose toggle is a `button[aria-expanded]`
 *   in the normal Tab order, and an F6 stop (`data-region`). Expanding is
 *   instant.
 * - Links to This Document (⋯, the palette, the word count's row) sends
 *   `REVEAL_LINKED_FROM`: the section expands, scrolls to the top and
 *   focuses its first row. `data-count` tells those surfaces the count.
 */
import "./linked-from.css";

import { useEffect, useId, useMemo, useRef, useState } from "react";

import { ChevronDownIcon, ChevronRightIcon, FileTextIcon } from "@/lib/icons";
import { REVEAL_LINKED_FROM } from "@/lib/links/linked-from-events";
import type {
  Backlink,
  BacklinkPage,
  BacklinkSource,
} from "@/lib/platform/backlinks";
import type {
  DocumentEntry,
  LibraryIndex,
} from "@/lib/platform/document-index";

/** The least time between two Linked from reads (§5 Freshness). */
export const LINKED_FROM_REFRESH_MS = 1_000;

export interface LinkedFromProps {
  readonly index: LibraryIndex;
  readonly source: BacklinkSource;
  /** The document shown above. */
  readonly docId: string;
  /** Opens a source document at a section (null: its top). */
  onOpen(docId: string, tocId: string | null, title: string): void;
  /** Tests shorten the refresh. */
  readonly refreshMs?: number;
}

/** One row: a section of a source document that links here. */
export interface LinkedFromRow {
  readonly key: string;
  readonly srcDocId: string;
  readonly title: string;
  readonly tocId: string | null;
  readonly heading: string | null;
  readonly context: string;
  /** The link texts in this section, to set in bold within `context`. */
  readonly texts: readonly string[];
}

const UNTITLED = "Untitled";

const EMPTY: BacklinkPage = { links: [], documents: 0, capped: false };

const count = new Intl.NumberFormat("en-GB");

function sectionHeading(link: Backlink): string | null {
  const heading = link.srcHeading?.trim();
  return heading && heading !== link.srcTitle.trim() ? heading : null;
}

/**
 * Groups links by source section, in the source order the index gave
 * (most recently opened first), and drops links from `selfId`.
 */
export function linkedFromRows(
  links: readonly Backlink[],
  selfId: string,
): { rows: LinkedFromRow[]; documents: number } {
  const rows = new Map<string, LinkedFromRow & { texts: string[] }>();
  const documents = new Set<string>();
  for (const link of links) {
    if (link.srcDocId === selfId) continue;
    documents.add(link.srcDocId);
    const key = `${link.srcDocId}\u0000${link.srcTocId ?? ""}`;
    const row = rows.get(key);
    if (row) {
      if (link.text && !row.texts.includes(link.text))
        row.texts.push(link.text);
      continue;
    }
    rows.set(key, {
      key,
      srcDocId: link.srcDocId,
      title: link.srcTitle.trim() || UNTITLED,
      tocId: link.srcTocId,
      // The title section's heading is the title itself: say it once.
      heading: sectionHeading(link),
      context: link.context || link.text,
      texts: link.text ? [link.text] : [],
    });
  }
  return { rows: [...rows.values()], documents: documents.size };
}

/** `context` with each link text in bold (first match of each). */
function Context({ text, bold }: { text: string; bold: readonly string[] }) {
  const parts: (string | { b: string })[] = [];
  const marks = bold
    .map((needle) => ({ needle, at: needle ? text.indexOf(needle) : -1 }))
    .filter((mark) => mark.at >= 0)
    .sort((a, b) => a.at - b.at);
  let pos = 0;
  for (const { needle, at } of marks) {
    if (at < pos) continue; // overlaps an earlier match
    parts.push(text.slice(pos, at), { b: needle });
    pos = at + needle.length;
  }
  parts.push(text.slice(pos));
  return (
    <bdi dir="auto">
      {parts.map((part, i) =>
        typeof part === "string" ? (
          part
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: static split
          <b key={i}>{part.b}</b>
        ),
      )}
    </bdi>
  );
}

function linkKeyOf(index: LibraryIndex, docId: string): string | null {
  const snapshot = index.snapshot();
  const find = (list: readonly DocumentEntry[] | undefined) =>
    list?.find((doc) => doc.id === docId);
  return (find(snapshot.items) ?? find(snapshot.trashed))?.linkKey ?? null;
}

/** The section, live: hidden until something links here. */
export function LinkedFrom({
  index,
  source,
  docId,
  onOpen,
  refreshMs = LINKED_FROM_REFRESH_MS,
}: LinkedFromProps) {
  const headingId = useId();
  const listId = useId();
  const [page, setPage] = useState<BacklinkPage>(EMPTY);
  const [expanded, setExpanded] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  /** Bumped by Links to This Document; the effect below reveals. */
  const [reveal, setReveal] = useState(0);

  useEffect(() => {
    const onReveal = () => {
      setExpanded(true);
      setReveal((n) => n + 1);
    };
    window.addEventListener(REVEAL_LINKED_FROM, onReveal);
    return () => window.removeEventListener(REVEAL_LINKED_FROM, onReveal);
  }, []);

  // Once expanded: the section at the top, focus on its first row (or
  // the toggle when the list is empty).
  useEffect(() => {
    if (reveal === 0) return;
    const section = sectionRef.current;
    if (!section) return;
    section.scrollIntoView({ block: "start" });
    const first =
      section.querySelector<HTMLElement>(".linked-from-row") ??
      section.querySelector<HTMLElement>(".linked-from-toggle");
    first?.focus({ preventScroll: true });
  }, [reveal]);
  const [linkKey, setLinkKey] = useState(() => linkKeyOf(index, docId));

  // A different document starts collapsed and empty.
  useEffect(() => {
    setExpanded(false);
    setPage(EMPTY);
    setLinkKey(linkKeyOf(index, docId));
  }, [index, docId]);

  useEffect(() => {
    let alive = true;
    let asked = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastRead = Number.NEGATIVE_INFINITY;
    const read = () => {
      timer = undefined;
      lastRead = performance.now();
      const key = linkKeyOf(index, docId);
      setLinkKey(key);
      if (!key) return;
      const mine = ++asked;
      source.backlinks(key).then(
        (next) => {
          // Only the newest answer counts.
          if (alive && mine === asked) setPage(next);
        },
        () => {
          // A refused or failed read keeps what is shown; the next change
          // reads again.
        },
      );
    };
    read();
    const off = index.subscribe(() => {
      // Throttled: one read pending at a time, never sooner than
      // `refreshMs` after the last, never later than that after a change.
      if (timer !== undefined) return;
      const wait = Math.max(0, lastRead + refreshMs - performance.now());
      timer = setTimeout(read, Math.min(wait, refreshMs));
    });
    return () => {
      alive = false;
      clearTimeout(timer);
      off();
    };
  }, [index, source, docId, refreshMs]);

  const rows = useMemo(
    () => linkedFromRows(page.links, docId).rows,
    [page.links, docId],
  );
  const { documents } = page;

  if (!linkKey || documents === 0) return null;
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  const label = `Linked from ${count.format(documents)} ${documents === 1 ? "document" : "documents"}`;
  return (
    <section
      className="linked-from"
      id="linked-from"
      aria-labelledby={headingId}
      data-region=""
      data-testid="linked-from"
      data-count={documents}
      ref={sectionRef}
    >
      <h2 id={headingId} className="linked-from-heading">
        <button
          type="button"
          className="linked-from-toggle"
          aria-expanded={expanded}
          aria-controls={listId}
          data-region-entry=""
          onClick={() => setExpanded((open) => !open)}
        >
          <Chevron aria-hidden="true" className="linked-from-chevron" />
          {label}
        </button>
      </h2>
      <ul id={listId} className="linked-from-list" hidden={!expanded}>
        {rows.map((row) => (
          <li key={row.key}>
            <button
              type="button"
              role="link"
              className="linked-from-row"
              onClick={() => onOpen(row.srcDocId, row.tocId, row.title)}
            >
              <span className="linked-from-source">
                <FileTextIcon aria-hidden="true" />
                <b>
                  <bdi dir="auto">{row.title}</bdi>
                </b>
                {row.heading ? (
                  <span className="linked-from-section">
                    <span aria-hidden="true">›</span>
                    <span className="linked-from-sr">, </span>
                    <bdi dir="auto">{row.heading}</bdi>
                  </span>
                ) : null}
              </span>
              {row.context ? (
                <span className="linked-from-context">
                  <Context text={row.context} bold={row.texts} />
                </span>
              ) : null}
            </button>
          </li>
        ))}
        {page.capped ? (
          <li className="linked-from-capped">
            Showing {count.format(page.links.length)} of the links.
          </li>
        ) : null}
      </ul>
    </section>
  );
}
