# TinyDocy: search and links between documents

> **Owner answers (plan v7, 2026-11-16)**, which this revision applies:
> - **D24 (Q1):** **search in v1 covers titles, tags, folder names and document properties (dates, Local/Live, template kind), not document body text** ("contents search is heavy"). Removed from v1: FTS5 and `search.sqlite`, the web `text` store, MiniSearch and FlexSearch, the renderer text extractor and its background pass, the "In documents" group and the separate Search view. Full-text body search moves to **Later (owner: not planned)**. §3 is rewritten to this scope; the old full-text design survives only as the probe evidence in Appendix A.
> - **D25 (Q2):** links between documents ship in v1, **LK1–LK5 as designed**; **LK3 `[[` is the first to cut** (D30).
> - **D23:** LK1's `linkHost` pass-through is a **60 B gz** line and LK3's `[[` a **120 B gz** line in the single editor-chunk ledger (details §1 rule 5). LK3 measures `slash-trigger` first.
> - **D30:** the pre-approved cut order puts LK3 first, LK4's hover preview fourth, backlinks sixth and links seventh (keeping the `link_key` seam).
> - **Staff integration review:** one P2.6/W2 schema amendment adds `docs.link_key` (UNIQUE; **`NOT NULL`, minted at insert, since plan v8: S16, D40**), `docs.kind` and `import_sources(doc_id, relative_path, source_app)`. Duplicate, New from Template and `.tinydoc` import always get a new `link_key`. Search, backlinks and the ⌘K picker skip `kind='template'`. Import keeps wikilinks as text and records relative paths; **LK5 adds a one-time "Link imported notes"** (§4.9).
> - **Plan v8 (D40, D41):** `link_key` is minted when the document is inserted, never lazily (S16), so two synced devices can't mint different keys later. Only a backup-zip or `library.json` restore keeps it (S8c). The editor-chunk ledger gains D41's conditional phone line (≈1,580–1,660 B in all); LK1 and LK3 keep their lines.
> - **Q3: call (v8):** (a), links never resolve for collaborators in v1. The owner can reverse this.

> **Approved by the owner, 2026-11-22 ("Approve Q4–Q10"): Q4–Q10 are decided as their first, recommended options, with two updates from the UX and security re-review: Q4's "Not available" copy leads with "This document isn't on this device." and never puts default focus on [Remove Link]; Q10 is superseded by format 2's `doc_headings` (offline data-model revision), so closed documents' headings come from the derived table with no document load. The "Proposed (2026-11-22)" blocks below are the approved text where they differ from the original.** LK1 linking-UX review. Head of Engineering, senior staff, UI and accessibility review of LK1 (`claude/feat-lk1-doc-links`), with a clickable prototype: [`docs/design/2026-11-22-document-links-prototype.html`](../../design/2026-11-22-document-links-prototype.html), screenshots in `docs/design/2026-11-22-document-links/`. The sections it touches keep their current text, with the proposal beside it marked **Proposed (2026-11-22)**. Owner questions **Q4–Q10** (§11) carry the decisions; the first option is the recommendation.
> - **Q4: Deleted vs Not in your library.** After a purge the resolver can't tell them apart. Recommended **(b)**: one **Not available** state, `FileQuestion`, "This links to a document that isn't in your library. It may have been deleted." [Remove Link]. No schema; leaks nothing. (a) adds a `deleted_keys` table to P2.6, trimmed after 90 days.
> - **Q5: In Trash glyph.** Recommended `FileMinus` (keeps the file shape for every state; `Trash2` mid-sentence reads as a delete button). Confirm on the screenshots.
> - **Q6: `here#` links use `Hash`**, not `FileText`.
> - **Q7: a document-link preview** for a plain click or Mod-K while editing: title, "› Heading", the folder path, [Open] [Copy Link] [Remove Link]. It never shows the href or key and has no Edit. The alternative, the stock popover, shows `tinydocy:doc/<key>`.
> - **Q8: the production link host is wired in LK2** (no PR row owns it today). Back, focus-after-follow and the arrival announcement become LK2 exit criteria.
> - **Q9: the `links` table is created in the P2.6 amendment**, not an LK4 migration. `context` (160 characters) stays as an explicit local-only exception to D24.
> - **Q10: headings of closed documents (§4.2, §4.5).** v1 links to whole closed documents and to headings of the open one; ⇥ on a closed document loads its outline lazily (`loadOutline(docId)`, 150 ms budget, a "Loading headings…" row). The alternative is whole-document links only.
> - **Not a decision, a finding (prototype probe):** a line can break between the link icon and the first word when the icon is `display: inline-block` (the package default): 18–28% of widths in headless Chromium, LTR and RTL. An inline, `white-space: nowrap` icon span with a word joiner (U+2060) after the svg, and the gap on the svg, never split in 402 widths (§4.6).

- **Status:** revised for plan v7, 2026-11-16 (was a proposal for owner review). Nothing here is built. **§4.2a Smart chips was approved by the owner on 2026-11-22 (C1–C9 as recommended).**
- **Amends:** architecture **D-A8** and UX spec §4.3, both updated in plan v7 to D24's metadata scope.
- **Builds on:**
  - [plan v7](2026-11-15-desktop-local-first-design.md) (D0–D32)
  - [architecture](2026-11-15-desktop-architecture.md): renderer owns the Y.Doc, storage worker in main, §5.3 tables, `jobs.ts`
  - [details spec](2026-11-15-desktop-documents-and-editor-details.md): Quick Open (E9), Find (E1, P2.11), tags (D7), §6.3 lists, §1 rules
  - [UX spec](2026-11-15-desktop-ux-design.md): §4.3 Quick Open, §4.6 keyboard map
  - [web library](2026-11-16-web-library-design.md): IndexedDB, one writer tab per document, the `md` cache
  - [comments](2026-11-16-comments-design.md) and [image store](2026-11-16-image-store-design.md): the `asset:` ref pattern and the copy rules
  - [onboarding, templates and import](2026-11-16-onboarding-templates-import-design.md): adopts §4.9 here, with the v7 change that IM1 keeps links as text and LK5 links them afterwards
- **Code read:**
  - `extensions/table-of-contents/` (`toc-id-plugin.ts`, `fast-table-of-contents.ts`)
  - `lib/heading-navigation.ts` (`goToHeading`)
  - `components/document-editor/document-editor-config.ts` (Hyperlink setup)
  - `@docs.plus/extension-hyperlink` 2.3.0 typings
  - `extensions/slash-trigger/`
  - `lib/shortcuts.ts`
- **Probes run for the first version of this document (2026-11-16):** Node 26.13.1, whose `node:sqlite` bundles SQLite 3.54.1 with FTS5. They measured full-text search, which D24 takes out of v1. The method and numbers are kept in Appendix A as evidence if full-text search is ever reopened; nothing in v1 depends on them.

---

## 0. Summary

| # | Decision | Why |
|---|---|---|
| SL-1 | **Search in v1 is metadata search** (D24): titles, tags, folder names and document properties (created and modified dates, Local/Live, template kind). **Never document body text.** | Owner decision: "contents search is heavy". Metadata is already in the index the renderer holds, so v1 search needs no new storage, no extractor and no background pass. |
| SL-2 | **One normalizer for every match** (`lib/search/normalize.ts`): NFC, strip diacritics (Latin accents, Arabic harakat, Hebrew points, tatweel), fold Arabic ي/ك to Persian ی/ک, and fold Persian and Arabic-Indic digits to ASCII. `Intl.Segmenter` **only if titles need it** (§3.2). | Accent- and case-insensitive matching in Quick Open, list filters and the ⌘K picker, the same on desktop and the web. |
| SL-3 | **Metadata operators:** `tag:`, `in:folder`, `is:live`. A small compiler (`lib/search/query.ts`) turns them into filters over the index snapshot. | Bear and Obsidian users expect operators. These three cover what metadata can answer. |
| SL-4 | **One search surface: Quick Open (⌘O)**, plus the list filter (⌘F when a list has focus, P2.7b). No "In documents" group, no Search view, no new key. ⌘⇧F stays the heading filter, scoped to the editor. | UX §4.3 already says "one search surface". |
| SL-5 | **Templates are never search results** (`kind='template'` is skipped), and neither are they backlink sources or ⌘K picker targets. | Templates are a separate list (onboarding §3). |
| SL-6 | **Document links are ordinary `hyperlink` marks** with `href="tinydocy:doc/<link_key>"`, plus an optional `#<data-toc-id>`. `link_key` is a **random 128-bit key per document**, stored in `docs.link_key`. It is never the local id, the lineage or a share id. Same-document heading links are `tinydocy:here#<data-toc-id>`. | The Y.Doc travels to the server and to collaborators when shared. A random key tells them nothing and can't be correlated with ids the server knows. No schema change, no new mark, and the extension already has `protocols`, `isAllowedUri`, `navigate`, `linkIcon` and `hovercard`. |
| SL-7 | **Link text is static.** Renaming a document never rewrites other documents. The hovercard shows the current title and offers **Use Current Title**. | The worker can't edit closed documents (it never parses Yjs), and rewriting a shared document would publish a private title. |
| SL-8 | **Backlinks** need a list of each document's outgoing links. With the text pass gone (D24), a **links-only pass** in the renderer (`lib/links/extract-links.ts`) emits them on idle and close, into a derived **`links` table** (desktop) or store (web), **outside any search index**. They show in a **Linked from** section after the last block, collapsed. **Unlinked mentions and a graph view: later.** | Kept for D25, not for search. It reads only `hyperlink` attributes, never body text, and has no background backfill (§5). |
| SL-9 | **Inserting a link:** ⌘K Link gains a **Documents** section (lazy popover, 0 eager bytes). Typing `[[` opens the same picker (LK3, 120 B gz ledger line, cut first). | The editor chunk is governed by the D23 ledger. |

**v1 vs later at a glance**

| v1 (Gate 5) | Later |
|---|---|
| Metadata search, desktop and web library: titles, tags, folder names, properties; operators `tag:`, `in:`, `is:live`; accent-, case- and digit-insensitive | **Full-text body search (owner: not planned):** FTS5, a web text index, In documents, a Search view, `"phrases"`, `-exclude`, search in comments |
| Quick Open over metadata; the list filter (⌘F in a list) | Search and replace across documents (request #4) |
| Document and heading links: ⌘K Documents, Copy Link to Heading, `tinydocy:here#` links, hovercard, broken states | `[[` if LK3 is cut (D30); block links; embeds or transclusion |
| Linked from section, Links to This Document | Unlinked mentions (they need body search); local graph |
| Export rewriting; "Link imported notes" for imported wikilinks | Links resolving for collaborators who hold the same document (Q3) |

---

## 1. What exists today

| Fact | Where | Consequence |
|---|---|---|
| Heading ids are `crypto.randomUUID()`, kept unique, mirrored to `id`. No `getId` is configured, so they aren't slugs. Empty headings have none. | `toc-id-plugin.ts:46`, `fast-table-of-contents.ts:74`, `document-editor-config.ts:238` | A heading link survives edits to the heading's text, section moves and folding. It reveals nothing. It breaks only when the heading is deleted, or emptied and retyped. |
| `goToHeading(editor, id, block)` unfolds, places the caret, scrolls one frame later, and returns false when the heading is gone | `lib/heading-navigation.ts` | Heading-link navigation reuses it unchanged. |
| The Hyperlink mark has attributes `href, target, rel, class, title, image`, and options `protocols`, `isAllowedUri`, `navigate(href, {newTab})`, `linkIcon` (sync), `hovercard { fetchMetadata, shouldShow, render }`, and BYO popovers | extension-hyperlink `dist/index.d.ts` | Document links need no new mark and no upstream change. The hovercard is off today. |
| ⌘O is Quick Open, titles only, ≤ 16 ms from the renderer's index snapshot. ⌘⇧F is the heading filter. ⌥⌘F is Replace. ⌘K is Link. | UX §4.3, §4.6 | v7: metadata search (tags, folders, properties) joins Quick Open (D24). No separate search surface. |
| `docs.snippet` and `title` ride on appends. The `.md` mirror and the web `md` cache come from the renderer on idle and close. | architecture §5.1, §5.4; web library §2.2 | The links-only pass for backlinks (§5) follows the same rule. |
| The editor chunk is governed by one ledger (D23, ≈1,540 B gz; ≈1,580–1,660 B after D41): LK1's `linkHost` has 60 B gz and LK3's `[[` 120 B gz. `slash-trigger` must stay under 1,000 B gz with its host. | details §1 rule 5; AGENTS.md | Everything here is lazy or host-supplied, except those two measured lines. |
| `docs.lineage` is sent to the server for shares (`shares.lineage`). P2.5's deep link is `tinydocy://local/<uuid>`. | plan §6, P2.5 | Neither may appear in a document link. |

---

## 2. Prior art

| Product | Search | Links and backlinks | What we take |
|---|---|---|---|
| **Obsidian** | ⌘⇧F search pane. `file:`, `path:`, `content:`, `tag:`, `line:`, `block:`, `section:`, `task:`, `match-case:`, quotes, `-`, `OR`, `/regex/`. Sort by name or time. | `[[` autocomplete, `[[Note#Heading]]`, `[[Note#^block]]`, `[[Note\|alias]]`, links to missing notes create them, optional auto-update on rename. Backlinks pane with linked and unlinked mentions, optionally at the bottom of the note. Page preview on hover, needing ⌘ while editing. | `section:`-level hits (our rows are sections), quotes and `-`, heading links, backlinks at the end, ⌘-hover preview in the editor |
| **Notion** | ⌘K/⌘P search with filters: Title only, Created by, Teamspace, Date | `@`, `[[` or `+` to link a page. Backlinks are "created automatically every time you @-mention a page", shown under the title as "{#} backlinks". | `[[` as the trigger, filters as chips |
| **Bear** | `"phrase"`, `-word`, `OR`, `#tag`, `@title`, `@today`, `@untagged`, `@code`, `@backlinks`, `@wikilinks` | Wikilinks, backlinks | Operator style, `@title` = our title group |
| **Apple Notes** (iOS 17+) | Notes-list search | Add Link searches note titles as you type | ⌘K with a document search, not a new dialog |
| **Logseq / Roam** | Global search | Linked references at the page bottom. Unlinked references start collapsed, and users ask for a filter and a link-all action. | Collapsed Linked from section; unlinked mentions later, with a Link action |
| **Google Docs** | Drive search | The link dialog lists bookmarks in the document | Headings of this document in the ⌘K picker |

Sources in §13. **v7:** the search columns are background for later full-text search (D24); v1 takes only the operator style (`tag:`, Notion's filters as chips) for metadata.

---

## 3. Search: metadata only (D24)

### 3.1 Scope

- **Searched,** in library documents on desktop and in the web library:
  - the **title** (the first heading, as the index already stores it)
  - **tags** (D7)
  - **folder names**, and the folder path a document sits in
  - **document properties:** created and modified dates, Local or Live, and template kind
- **Not searched in v1:**
  - **document body text**, including headings below the title, table cells, code and captions (D24). Find (⌘F, P2.11) searches inside the open document.
  - comments
  - templates (`kind='template'`): they live in their own list (onboarding §3)
  - the public sandbox: it keeps Quick Open over tab titles, and nothing changes there
- **Trash:** excluded unless `in:trash` is used. A trashed document still shows in Quick Open when nothing else matches (UX §4.3).

### 3.2 The normalizer (`lib/search/normalize.ts`, shared)

One pure function, versioned as `NORMALIZER_VERSION`, applied to every indexed string and every query term:

1. `normalize("NFC")`, then lower case.
2. Strip diacritics: Latin combining marks (so "Café" matches `cafe`), Arabic harakat and Quranic marks (U+064B–U+065F, U+0670, U+06D6–U+06ED), Hebrew points and cantillation (U+0591–U+05C7), and tatweel (U+0640).
3. Fold Arabic ي → ی and ك → ک. Persian and Arabic keyboards type different code points for the same letter, so a title pasted from an Arabic source would otherwise never match a Persian query.
4. Fold Persian (U+06F0–U+06F9) and Arabic-Indic (U+0660–U+0669) digits to ASCII, so "۱۴۰۳" and "1403" match.
5. ZWNJ (U+200C) is kept inside words and treated as a separator only between query terms.

- **`Intl.Segmenter` only if titles need it.** Titles are short, and Quick Open already matches word prefixes, then substrings (UX §4.3), which finds 東京 inside 東京都の計画 without segmenting. If testers report misses in CJK or Thai titles, word segmentation joins step 5. Baseline since April 2024 (Firefox 125).
- **The matcher** stays the one in UX §4.3: word-prefix matches first, then substring, ties to the most recently opened. Matched characters are bold, mapped back to the original string, so "Café" keeps its accent on screen.
- **Right-to-left:** every row renders the title in `<bdi dir="auto">` (languages design §4.6).

### 3.3 Query operators (`lib/search/query.ts`, shared)

| Input | Meaning |
|---|---|
| `budget plan` | titles, tags or folder names containing every word, each as a prefix |
| `tag:finance`, `tag:"two words"` | has this tag (D7) |
| `in:Drafts`, `in:"Work/Q4"` | in this folder or below it |
| `in:trash` | include Trash |
| `is:live` | shared or joined documents (Live milestone) |

- **The compiler** tokenizes the string, normalizes each term (§3.2) and returns a filter over the index snapshot. It never builds SQL from user text; on desktop the `index.searchTitles` fallback binds terms as parameters.
- **Unknown operators** (`foo:bar`) are matched as plain text.
- **Only filters, no words:** lists the matching documents sorted by Modified.
- **Property test:** 50,000 random strings, including quotes, colons, parentheses and RTL marks. The compiler never throws.
- **Later, with metadata only:** `before:` / `after:` on dates, `is:pinned`. With body text: phrases and `-exclude` (not planned).
- **As built (SR1, `feat/sr1-search-operators`):** `lib/search/query.ts` (`parseQuery`, `compileQuery`, `formatOperator`, and `takeOperators` / `pendingOperator` for chips). Operator names ignore case; `in:"trash"` (quoted) is a folder named trash; `tag:` and `in:` with nothing after the colon are words; quotes around plain words are dropped (no phrases) and a value never holds a quote; `in:"Work/Q4"` needs those folders next to each other on the path, anywhere along it. `tag:` matches the whole tag name (normalized), so `tag:fin` alone matches nothing while autocomplete offers "finance". `is:live` stays plain text until the index knows which documents are live (Live milestone). The list filter applies `tag:` and `in:` to its own list (in the Trash too) and ignores `in:trash`; its sort stays the one the list shows.

### 3.4 Where it runs

| | Desktop | Web library |
|---|---|---|
| Source | The renderer's index snapshot (`DocumentIndex`), which already holds titles, folders, tags and properties | The library's index in memory, from the IndexedDB `docs`, `folders` and `doc_tags` stores (W2) |
| Large libraries | `index.searchTitles` in the worker above 5,000 documents (UX §3.2), matching normalized `title`, folder names and tags | the same filter over the in-memory index |
| New storage | none | none |

No extractor, no background pass, no `search.sqlite` and no `text` store. Search is current the moment the index is: a rename, tag or move shows up on the next keystroke.

### 3.5 Performance targets (exit criteria for SR1)

| Measure | 1,000 docs | 10,000 docs |
|---|---|---|
| Quick Open, keystroke to paint | ≤ 16 ms (UX §3.2) | ≤ 16 ms, or the `searchTitles` fallback |
| List filter, keystroke to paint | ≤ 100 ms (P2.7b) | ≤ 100 ms |

### 3.6 UI

**Quick Open (⌘O)** keeps the UX §4.3 layout. Additions:
- A row whose match is in a **tag or folder name** rather than the title shows the matching tag or the folder path with the match bold.
- Operators show as removable chips in the field, with `tag:` autocompleting tag names. *(As built: an operator becomes a chip once a space follows it or it is picked from the autocomplete, which lists tags for `tag:` and folder paths plus Trash for `in:`; Backspace at the start of the field removes the last chip; a word matching a tag shows "tagged finance" in the row.)*
- The no-match line reads: "Search looks at titles, tags and folders, not inside documents."
- There is no "In documents" group and no "All results" (⇧↵).

**List filter** (P2.7b): ⌘F when a list or the tree has focus opens the filter bar. It uses the same normalizer and operators, limited to the current list.

**Web library:** the same components, with no sandbox change.

### 3.7 Privacy

- Nothing new is stored: search reads the index that already exists.
- Queries are never sent anywhere and never logged; diagnostics report counts and timings only.
- Collaborators see nothing of your library's titles, tags or folders.

### 3.8 Removed from v1 by D24 (for the record)

The first version of this document designed full-text search: a renderer text extractor and a background backfill, FTS5 in a separate `search.sqlite`, a web `text` store with MiniSearch (FlexSearch as fallback), an "In documents" group in Quick Open, a Search view with snippets, phrase and exclusion operators, and FTS5 and `Intl.Segmenter` checks in the D-A12 smoke test and the S2 spike. All of it is out of v1 and listed under Later (owner: not planned). The probes that measured it are in Appendix A.

---

## 4. Links between documents

### 4.1 Storage

| Link | `href` | Resolves |
|---|---|---|
| To a document | `tinydocy:doc/<link_key>` | in your library, by `docs.link_key` |
| To a heading in another document | `tinydocy:doc/<link_key>#<data-toc-id>` | the document, then `goToHeading` |
| To a heading in this document | `tinydocy:here#<data-toc-id>` | in whatever copy you have open: duplicates, sent copies, shared and joined copies, everywhere |

**`link_key`:**
- 32 lowercase hex characters (128 random bits), created with the document.
- Stored in `docs.link_key` (UNIQUE, **`NOT NULL`**). **Added by the v7 P2.6/W2 schema amendment** (plan D-A5), next to `lineage`, so no migration is needed. **Minted at insert, never lazily** (v8, S16): every create, import and template path writes it in the same operation that inserts the row.
- **Always a new key** for Duplicate, New from Template and `.tinydoc` import (staff integration review), so a copy never answers links meant for its original.
- **Templates** (`kind='template'`) are never link targets: the ⌘K picker skips them.
- **Never derived from** `id`, `lineage` or a share id. A collaborator who sees it learns nothing, and the server can't join it to `shares.lineage`.
- **Carried by** Export all (`library.json`), so moving a library desktop → web through the backup zip keeps links working. *(v7: a single `.tinydoc` import always gets a new key, so the `TINYDOC2` header no longer needs to carry one.)*
- **Collision:** an import whose `link_key` already exists here gets a new key, and links to it then resolve to the existing document (§4.9).

**Why a mark and not a node.** Notion-style mentions are atomic nodes whose label updates from the title. We don't do that:
- The label update is a write into every linking document, which the worker can't make.
- In a shared document, that write would publish the new title to collaborators.
- A mark keeps the text editable, copy-pasteable and undoable like any link. It needs no schema bump.
- *(Approved 2026-11-22, C1: §4.2a adds a smart chip node next to the mark. It keeps both reasons above, because the chip's title is resolved only when it renders and never written.)*

**Parsing:**
- A strict regex in `lib/links/doc-link.ts`: `^tinydocy:(doc/[0-9a-f]{32}|here)(#[0-9a-f-]{36})?$`. Anything else is not a document link.
- The host passes the Hyperlink extension **no `protocols`**, only an `isAllowedUri` that accepts `tinydocy:` only when it parses (and web links only for `https`, `http` and `mailto`). `protocols` would only teach linkify the scheme, so typed `tinydocy:` text would autolink; it never does.
- A `tinydocy:` href that doesn't parse is either a **later form** (`classifyDocLink`: lowercase `tinydocy:`, a kind this version doesn't know such as `folder` or `board`, then optionally `/`, `#` or `?` and printable ASCII) or **invalid** (a known kind that doesn't parse, odd case, `tinydocy://…`, stray whitespace or bidi characters). §4.6 shows them differently.
- `navigate(href)` intercepts every document link. It is **never** passed to `window.open` or `shell.openExternal`.
- These options come from the host through one prop (`linkHost`), with a no-op default. That is a pass-through in the editor chunk, measured in LK1 against its **60 B gz ledger line** (D23), and its logic is lazy.

### 4.2 Inserting a link

**⌘K Link (LK2).** A host-supplied `createHyperlink` popover wraps the default one:

```text
┌───────────────────────────────────────────┐
│ ⌕  q4 bu                                   │  ← URL or a title
├─ Documents ───────────────────────────────┤
│ ▸ Q4 budget              Library › Finance │
│   Q4 budget › Travel                       │  ← headings of the top match
│   Q4 budget › Approvals                    │
├─ In this document ────────────────────────┤
│   Budget assumptions                       │
├───────────────────────────────────────────┤
│ ↵ Link   ⇥ Headings   esc Cancel           │
└───────────────────────────────────────────┘
```

- **Typing a URL** behaves exactly as today.
- **Typing anything else** lists documents by title, with the Quick Open matcher and the shared normalizer (§3.2), and the headings of this document. Templates are never listed.
- **⇥ on a document** lists its headings:
  - from the live outline store, for this document
  - **for closed documents: source not decided (v7).** The search index that held them is removed by D24. The options are to load that one document on ⇥ and read its outline (no stored index, a measured cost per ⇥), or to offer only whole-document links to closed documents in v1. LK2 measures the first and the owner or LK2's reviewer picks.

  > **Proposed (2026-11-22), pending owner approval (Q10):**
  > - Headings appear only after **⇥** (or → in a left-to-right interface, ← in a right-to-left one) on a document row, never automatically under the top match. Shift+⇥ or the opposite arrow goes back.
  > - For a closed document, ⇥ calls a lazy `loadOutline(docId)` with a **150 ms budget**. Until it answers, the list shows one row, "Loading headings…" (`role=status`). The first row of the heading step is **Whole document**.
  > - If Q10 goes the other way (whole documents only), document rows show no chevron, the footer drops "⇥ Headings", and ⇥ on a closed document shows "Headings are listed only for this document."
  > - Rows reuse Quick Open's row: the title with the match in bold, then the folder path collapsed from the start ("… › Finance", the full path in the tooltip). The input is a `combobox` with `aria-activedescendant`; rows are `option`s.

- **With a selection,** the selection becomes the link text. **Without one,** it inserts:
  - the document's title
  - "Title › Heading" for a heading in another document
  - "Heading" for one in this document
- **This is one undo step.**
- **The first time a document link is inserted, a one-time hint:** "Link text is part of the document. If you share it, people see the text but can't open your documents."

**`[[` (LK3, cut first).** Typing `[[` in a paragraph opens the same picker inline:
- The query is ordinary text, as in the "/" menu.
- Enter replaces `[[query` with the link.
- Esc leaves the typed text.
- Typing `]]` closes it without linking.
- `#` inside the query switches to headings. `[[#` shows headings of this document.
- It never triggers in code blocks, inline code, or titles.
- **Budget gate:** implement it as a second trigger string inside `slash-trigger.ts` (same state shape, plus a `kind`). **LK3 first measures `slash-trigger` as it is on `main`.** Ship only if the eager cost fits its **120 B gz ledger line** (D23) and `slash-trigger` + `SlashMenuHost` stays under 1,000 B gz. Otherwise ⌘K and the "/" item cover it. LK3 is first in both cut orders: the ledger's (D23) and the schedule's (D30).

**Other ways in:**
- "/" menu item **Link to Document** (opens the ⌘K picker)
- Outline context menu **Copy Link to Heading**
- Document ⋯ and the file tree's context menu **Copy Link to Document**, which copies `tinydocy:doc/<key>` for pasting into another document
- **Pasting** document links: they arrive as HTML (copied links, LK2). Pasted or typed `tinydocy:` text never autolinks (§4.1).
- Dragging a document from the sidebar into the text is **later**

### 4.2a Smart chips

> **Status: approved by the owner, 2026-11-22 ("I approve those smart-chips"): C1–C9 as recommended.** Nothing here is built yet; LK2 builds it after LK1 (#154) merges. The decisions are in the table at the end of this section.
> - **Polish round (2026-11-22):** one refinement pass on the approved design, accessibility first. C1–C9 are unchanged. It reconciles the states with the approved linking decisions Q4–Q7 (#163): one **Not available** state, `FileMinus` for In Trash, `Hash` for `here#`, and a card that is the Q7 preview. §4.6, §7 and §8 on this branch still show the text from before Q4; #163 owns those hunks, and this section follows its approved text.
> - **Chip colour and corner (2026-11-22):** the owner asked for chip colour as an app preference the user can change, and for a less round corner. The corner is `--radius-sm` (owner, 2026-11-22). The colour preference is **C10**, approved by the owner on 2026-11-22 ("approve"): see [Chip colour (preference)](#chip-colour-preference).
> - **Prototype:** [`docs/design/2026-11-22-smart-chips-prototype.html`](../../design/2026-11-22-smart-chips-prototype.html). It is self-contained (lucide 0.469.0 is its only dependency) and has an Accessibility panel that shows each element's role, name and state. Its default scene is 15 px at leading 1.15, the tightest line the app ships. A Chip colour control in its toolbar switches every scene live.
> - **Screenshots:** [`docs/design/2026-11-22-smart-chips/`](../../design/2026-11-22-smart-chips/): 67 numbered headless captures (01–53 and 58–67 in Chromium, 54–57 in Firefox and WebKit) and 12 before/after pairs (`p01`–`p11` from the polish round, `p12` for the corner).
>   - 01–57 and `p01`–`p11` predate C10: they show the pill corner and the Neutral fill.
>   - 58–67 and `p12-radius-after` show the `--radius-sm` corner, with Blue (the default) unless the caption names another colour.
> - **Facts checked on `main` (903b5c8) and LK1's branch:**
>   - `CLIENT_SCHEMA = 2`, `SCHEMA_FLOOR = 2`, and `DOC_MIGRATIONS` is empty, so `DOC_SCHEMA` is 0.
>   - `createSchemaGuard` sits in `document-editor.tsx`, so it covers every session type.
>   - The hyperlink extension binds `Alt-Enter` and exports `openPreviewPopover` and `focusPreviewFromKeyboard`.
>   - LK1's `LinkHost` has no `extensions` field yet, and `lib/links/` exists only on `claude/feat-lk1-doc-links` (#154).
>   - The desktop spec (its "Schema floor for shares" row and P4.2 (d)) already requires `CLIENT_SCHEMA` 3 for share documents from day one.

**What it is.** A smart chip is an inline pill, as in Google Docs. It shows a document's icon and its **current** title, and updates when the document is renamed. Broken or missing targets get their own state. You can insert one from the "/" menu, from the ⌘K picker, by pasting a `tinydocy:` link, or by converting an existing link.

**Model: an inline atom node, `docChip { href, label }`, supplied by the host chunk.**
- The title is resolved when the chip renders, from LK1's `resolve.ts` snapshot. **No code path ever writes a title into Yjs.**
- `label` is the title at insert time. It is the fallback for collaborators, unresolved chips and exports.
- **Rejected: a mark with CSS or a decoration showing the live title.** Showing a live title over stored text hides real characters. The caret, IME, Find and the accessible name would then disagree with the screen, which fails the accessibility priority.
- **Amends §4.1, SL-6 and SL-7** (decision C1) and keeps both of their reasons: renames write nothing, and nothing new is published.

**Where chips exist: library documents only** (desktop, the web library, and later `share:*`).
- The sandbox editor has no host, so it never knows `docChip`.
- The sandbox Hocus never allowlists `docChip` for sandbox names, and `SCHEMA_NODE_NAMES` stays unchanged. A hostile update therefore can't freeze `playground`: ingress refuses it with `schema_rejected`.
- Shares get `docChip` through the share schema floor at `CLIENT_SCHEMA` 3, which is already planned (desktop spec, P4.2 (d)): share documents accept only the nodes and marks that `minDesktopSchema` knows. P4.2f-1's per-kind root allowlist is unaffected, because a chip lives in the `default` root.
- **Rollout order** follows the schema rollout runbook (`textColor`, `fontSize`): clients learn the name first, and the server allows it later, here in P4.2.

**v1 scope**

| v1 | Later |
|---|---|
| Chips for whole documents and `here#` headings | Chips for headings in other documents, which wait for the open question in §4.2 |
| Inserting from ⌘K, "/" (through the picker), paste, and conversion both ways | `[[` (LK3, still first to cut), an `@` trigger, documents listed inline in "/" |
| Every §4.6 state, offline | Dragging from the sidebar |
| Library only; the sandbox renders nothing new | Web-address chips (host only, never fetched automatically), people and date chips, Find matching chip titles |

#### Node

- `docChip`: `inline`, `group: "inline"`, `atom: true`, `selectable: false`, `draggable: false`, `marks: ""` (C9).
- **Attributes:**
  - `href` must pass `parseDocLink` and is at most 256 B.
  - `label` is clamped to 200 code points at a grapheme boundary (`Intl.Segmenter`), so an emoji or a letter and its ZWNJ (U+200C) are never split. Bidi control characters are stripped; ZWNJ is kept.
- **Never allowed** in the title (blocked in `can()`, on insertion and on paste), in code blocks or in inline code.
- **`renderText` and `leafText` give the label.** Test this: the outline, the snippet and the tab title all read it.
- **Selection model: `selectable: false`.**
  - One arrow press passes the chip.
  - Typing can never replace a chip that only looked focused.
  - So there is no NodeSelection ring, no "Enter on a selected chip" rule and no Enter guard.
- **Click, tap and selection (polish M7):**
  - `.doc-chip { user-select: none; -webkit-touch-callout: none }`, so a tap or a drag never selects the title's characters.
  - A `handleClickOn` collapses the selection to the nearer side of the chip (RTL-aware), then opens the card.
  - Selection endpoints that fall inside a chip resolve to include it.
  - A long-press only selects. It never opens the card or navigates.
  - The chip plugin adds a `Decoration.node` with the class `is-in-selection` to every chip inside the selection: the selection fill, and under forced colours Highlight with HighlightText (the icon too).

#### What is displayed

- The text is `resolveDocLink(href, snapshot).title`, set with `textContent`. It falls back to `label`, then to "Document".
  - A resolved title that is empty shows the existing "Untitled". An unknown target still shows "Document".
- For `here#` chips, the text is the live heading text from the outline store. If that heading is gone, the chip shows its `label` (polish M13).
- **Renames repaint the chip's DOM only.** Never dispatch a transaction for one.
- **One registry and one index subscription per host,** coalesced with rAF.
  - Write to the DOM only when the state or the title changes.
  - Remove the chip from the registry in `destroy()`.
- Use vanilla DOM node views, never `ReactNodeViewRenderer`.

#### DOM

```html
<span class="doc-chip" role="link" contenteditable="false" data-link-state="resolves">
  <span class="doc-chip-icon" aria-hidden="true"><svg focusable="false">…</svg>&#x2060;</span><bdi dir="auto">Q4 budget</bdi><span class="doc-chip-suffix" lang="en">, document</span>
</span>
```

- **No `href` in the editor DOM,** so `tinydocy:` never reaches the browser or an OS handler.
- **The name comes from the DOM text.** There is no `aria-label` and no `title` attribute.
- **The suffix carries `lang`,** the interface language, because it is interface copy; the title keeps its own direction in `<bdi dir="auto">`.
- **Tab stops:** no `tabindex` while editing; `tabindex="0"` when not editable (reading mode or read-only).
- **Re-run `parseDocLink` on every render.** Anything that fails renders in the `unknown_form` state and never navigates.
- **Prototype findings (Chromium, headless, 2026-11-22). They change the package's markup in three places:**
  1. **The icon and U+2060 share one `aria-hidden` wrapper.** With U+2060 as a bare child of the chip, Chromium kept it in the accessible name, as a leading invisible character.
  2. **The icon is out of flow.** An in-flow `<svg>` is an atomic inline, and Chromium allows a line break after it even before U+2060. The icon was then stranded at the end of a line with its title on the next.
     - `.doc-chip-icon` is a `position: relative` inline that reserves the icon's width with `padding-inline-end: 1.25em`.
     - The `<svg>` is `position: absolute` at `inset-inline-start: 0`.
     - Measured: no stranded icon at 14, 16, 20, 24 or 32 px, in LTR or RTL, across 56 widths (Chromium, Firefox and WebKit).
  3. **The suffix is inline** (polish M6): `.doc-chip-suffix { font-size: 0; line-height: 0; white-space: nowrap }`. The name is "Q4 budget, document".
     - The polish review found that the earlier out-of-flow `.sr-only` suffix breaks IME composition after a chip in Chromium and Electron. It also made Chromium compute "Q4 budget , document".
     - Measured in the prototype: the exact name in Chromium's native accessibility tree (CDP `Accessibility.getFullAXTree`), and Playwright's computed name (`ariaSnapshot`) in all three engines. WebKit's native tree is not checked yet: if WebKit in the real editor drops a zero-size suffix from the name, fall back to an inline-block 1 px `clip-path` suffix.

#### States

LK1's `DASHED_LINK_STATES` drives both links and chips.

| State | Icon | Border | Text | Hidden suffix (the name is "Text" + suffix) |
|---|---|---|---|---|
| resolves | FileText | solid | title, or `label` | ", document" ("Q4 budget, document") |
| pending (`!snapshot.ready`) | FileText | solid | `label` | ", document" |
| `here` | Hash | solid | heading, or `label` when the heading is gone | ", section" |
| in_trash | FileMinus | solid | title | ", document, in Trash" |
| not_available (**Not available**; replaces deleted and not_in_library) | FileQuestion, `currentColor` | dashed | `label`, or "Document" | ", document, not in your library" |
| unknown_form | FileQuestion | dashed | `label` or "Link" | ", needs a newer version of TinyDocy" |

- **Not available card:** heading "Not available"; copy "This document isn't on this device. It may have been deleted."; no title, no key; [Remove Link] when editable.
- The not_available suffix matches the approved link-icon name ("Not in your library"), so a link and a chip pointing at the same target read the same.
- **A `here#` chip whose heading is gone** uses the approved "Heading gone" semantics: Hash, solid border, its `label`. A follow goes to the top of the document with the existing pill ("The section this link pointed to was removed."), announced. It is never a silent no-op, and there is no dashed state for it.
- **Pending:** a follow queues until the snapshot is ready, then opens. The pending card shows only [Copy Link] in its first group.
- None of these ever shows a `link_key`, and no state icon is red: state is never shown by colour alone.
- The pending state never flashes a dashed border, and a cold start announces nothing.
- Card copy and actions follow §8 as amended by Q4 and Q7 (#163). On a chip, **Remove Link** leaves the `label` as plain text.
- **Cascade to LK1 (outside this document):** drop `deleted` and `purgedKeys`, rename the state key to `not_available`, use `FileMinus` for `in_trash` and `Hash` for `here`.

#### Visual

- **The line box never grows.** The chip is `display: inline`.
  - The prototype measured a line with a chip, and a line with a dashed chip, against a plain line at 14, 15, 16, 20, 24 and 32 px and at leading 1.15, 1.6 and 1.8.
  - In all 18 combinations, all three lines had the same height, in Chromium, Firefox and WebKit.
- **Paint fits the line** (polish M11). Without it, at 15/1.15 a chip fragment painted 20 px on a 17.25 px line and overlapped the lines above and below.
  ```css
  @supports (text-box: trim-both cap alphabetic) {
    .doc-chip { text-box: trim-both cap alphabetic; padding-block: .06em .22em }
    .doc-chip:dir(rtl) { padding-block-end: .30em }
  }
  ```
  - Outside `@supports`, `padding-block` stays 0. Under `@media print` the trim and the padding are reset.
  - Measured: every fragment's `getClientRects()` height is at most the line height + 0.5 px at 15/1.15 in a paragraph, an h1 and a list item (16.75 px on 17.25 px), and also at 14/1.15, 24/1.15 and 16/1.6, in headings, lists, tables and quotes, in Chromium, Firefox and WebKit.
- **Sizes are in em.**
  - The icon is 1em.
  - `padding-inline` is 0.3em at the start and 0.45em at the end.
  - The border is `max(1px, .0625em)`.
- **Shape:** `border-radius: var(--radius-sm)`, the app's small radius (`calc(var(--radius) * 0.6)`, 0.27rem, about 4.3 px), not a pill (owner, 2026-11-22: the pill looked too round).
  - It is in rem, so it stays about 4.3 px at every text size: subtly rounded at 15 px, nearly square at 32 px.
  - With `box-decoration-break: slice`, a wrapped title rounds only the first fragment's start corners and the last fragment's end corners. The breaks stay square (`p12-radius-after`).
- **Colour:** an opaque fill, a border and a tinted icon and text from the chip colour preference (C10, [below](#chip-colour-preference)). Blue is the default. Neutral is the approved look: the `--secondary` fill, `--foreground` text and a `--muted-foreground` border.
- `font-weight: inherit`, so a chip in a heading is as bold as the heading.
- **Hover and active:** `--doc-chip-hover` and `--doc-chip-active` fills, and `--doc-chip-border-strong` (`--foreground`) for the open state below.
- **Wrapping:** titles wrap rather than truncate: `box-decoration-break: slice` (Firefox drew three whole pills for one chip with `clone`) and `overflow-wrap: anywhere`. `bdi { word-break: keep-all }` keeps CJK titles from breaking between every character. Only logical properties are used.
- **Two chips side by side** get `margin-inline-start: .25em` on the second, through a plugin class (`is-after-chip`). A `.doc-chip + .doc-chip` selector would also match chips with text between them, because ProseMirror's text nodes are bare text.
- **Tokens** are `--doc-chip-*` in the lazy `lib/links/doc-links.css`, never `--tt-*`.
- **Focus:** a 2 px `--focus-ring` outline with `outline-offset: 2px` on `:focus-visible`. While the chip's card is open, the chip uses `--doc-chip-border-strong` and the active fill, not a ring.
- **Selection:** `is-in-selection` (above) paints the selection fill and replaces the chip colour.
  - The text and icon go Neutral (`--muted-foreground` icon), and the border becomes `--foreground`.
  - A chip's fill differs from the selection fill by only about 1.3:1 in every colour (Neutral included; in dark, the Blue fill #1c2c41 against the selection #203b68 is 1.27:1). The strong border is what shows a selected chip.
- **Forced colours:**
  - Canvas fill, with LinkText text and border.
  - Broken states switch to dashed CanvasText.
  - The ring and the open state use Highlight.
  - A chip in the selection is Highlight with HighlightText text, border and icon.
  - Every chip colour collapses to these system colours: the colour mapping sits inside `@media (forced-colors: none)`.
- **Reduced motion:** no transitions.
- **Print:** the chip becomes plain title text.
- **Reflow at 320 px (WCAG 1.4.10, polish M10):**
  - The card is `min(22rem, 100vw - 16px)` wide, and the picker `min(460px, 100vw - 16px)`.
  - The card becomes a bottom sheet by width (`max-width: 30rem`), not by device.
  - The sheet has a 44 px Close button and `aria-modal="true"`, the editor behind it is `inert`, and it is positioned from `visualViewport`, so the on-screen keyboard never covers it.

#### Chip colour (preference)

> **C10: approved by the owner, 2026-11-22 ("approve").** The owner, 2026-11-22: "for smart chips, it would be good to come up with color (but let's control the chips color in prefrence of the app and let user to change it)".

**What it is**
- **One app setting, per device: Chip colour.** The choices are Neutral, **Blue** (the default), Green, Amber, Rose and Teal.
  - There is no purple or indigo (house rule).
  - Blue is the default because a soft blue tint says "this is a link to a document". Its hue (255) is the text link's (`--link`, 258), so chips and text links read as one family.
- **Local only.**
  - It lives in the prefs store: `tinydocy-ui` slot `chipColor` on the web, `prefs.chipColor` on desktop.
  - It is never in Yjs, a `.tinydoc` or an export, and never shared, so every reader sees their own choice.
  - Under `NEXT_PUBLIC_REMEMBER_CHOICES=0` it applies for the page session only, like every page setting.
- **Only where chips exist:** desktop and the web library. The sandbox has no chips, so it never shows the setting.
- **Out of scope: a colour per chip or per document.** One global setting keeps chips simple and writes nothing to Yjs. A per-chip colour would be a stored attribute and need marks-style contrast checks (C9).

**How it applies**
- **The boot script sets `data-chip-color` on `<html>` before first paint,** and only when the choice isn't Blue.
  - No attribute means Blue, as for #161's other attributes (no attribute means the default). Blocked storage and the kill switch also give Blue.
  - Nothing flashes: chips render only after the host chunk, and its CSS carries the mapping.
- **The lazy `lib/links/doc-links.css` maps the attribute to the tokens,** in light and dark: `--doc-chip-bg`, `--doc-chip-fg`, `--doc-chip-border`, `--doc-chip-icon`, `--doc-chip-hover` and `--doc-chip-active`.
  - Blue sits on `:root` and `.dark`. Each other colour has its own `[data-chip-color]` rule, and Blue has one too.
  - The attribute selector works on any element, so each swatch in the control renders its own colour.
  - The mapping sits inside `@media (forced-colors: none)`, so forced colours always get the system colours.
- **Changing it re-applies through the prefs runtime** (`lib/prefs/runtime.ts`), in this tab and in other tabs. Chips repaint through CSS alone: no node-view work and no transaction.

```css
@media (forced-colors: none) {
  :root, [data-chip-color="blue"] { --doc-chip-bg: oklch(0.958 0.03 255); --doc-chip-fg: oklch(0.4 0.13 255); /* … */ }
  .dark, .dark[data-chip-color="blue"], .dark [data-chip-color="blue"] { --doc-chip-bg: oklch(0.29 0.045 255); /* … */ }
  [data-chip-color="green"] { /* light */ }
  .dark[data-chip-color="green"], .dark [data-chip-color="green"] { /* dark */ }
  /* neutral, amber, rose and teal the same way */
}
```

**Tokens**
- **The border keeps Neutral's lightness** (L 0.556 light, 0.708 dark), so its contrast against the page and the highlights stays close to Neutral's. The fill stays near `--secondary` (about L 0.96 light, 0.29 dark).
- **The text is lighter than Neutral's,** so it can carry the tint: L 0.4 against Neutral's 0.145 in light, and 0.92 against 0.985 in dark. The icon sits at L 0.5 and 0.76.
  - This is the one trade-off: text contrast falls from 14.74 to 6.45–7.10 in light (10.37 to 8.19–8.23 in dark). It stays above AA (4.5) and below AAA (7) for some colours in light.
  - Anyone who wants the strongest text picks Neutral, and increased contrast raises the border.
- **Measured** with WCAG 2.x contrast after `oklchToHex` (`tests/helpers/css-tokens.ts`).
  - Page is `--background`, plus `--card` where it differs: in dark, `--card` gives the lower ratio.
  - **Hl** is the worst of the 10 `HIGHLIGHT_PALETTE` entries in that theme.
  - **More** is increased contrast (`data-contrast="more"`, #161): the border and icon take the chip's own text colour, measured against the page.

| Colour | Theme | Fill (`bg`) | Text (`fg`) | Border | Icon | Hover | Active | Text on bg / hover / active (worst) ≥4.5 | Border on page ≥3 | Border on fill ≥3 | Icon on fill ≥3 | Focus ring on fill ≥3 | Border on Hl ≥3 | More: text on page ≥4.5 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Neutral | light | `oklch(0.967 0.001 286.375)` #f4f4f5 | `oklch(0.145 0 0)` #0a0a0a | `oklch(0.556 0 0)` #737373 | `oklch(0.556 0 0)` #737373 | `oklch(0.93 0.002 286)` #e8e8e9 | `oklch(0.9 0.003 286)` #dedee0 | 14.74 | 4.74 | 4.31 | 3.53 | 7.11 | 3.28 (red) | 19.80 |
| Neutral | dark | `oklch(0.274 0.006 286.033)` #27272a | `oklch(0.985 0 0)` #fafafa | `oklch(0.708 0 0)` #a1a1a1 | `oklch(0.708 0 0)` #a1a1a1 | `oklch(0.32 0.006 286)` #323236 | `oklch(0.36 0.006 286)` #3d3d40 | 10.37 | 6.94 | 5.76 | 4.19 | 10.05 | 3.21 (yellow) | 17.18 |
| **Blue** | light | `oklch(0.958 0.03 255)` #e4f3ff | `oklch(0.4 0.13 255)` #02468b | `oklch(0.556 0.12 255)` #3f75b8 | `oklch(0.5 0.12 255)` #2e64a6 | `oklch(0.93 0.042 255)` #d6eaff | `oklch(0.9 0.05 255)` #c8e0ff | 6.91 | 4.72 | 4.17 | 4.46 | 6.91 | 3.26 (red) | 9.33 |
| **Blue** | dark | `oklch(0.29 0.045 255)` #1c2c41 | `oklch(0.92 0.05 255)` #cfe7ff | `oklch(0.708 0.1 255)` #76a4de | `oklch(0.76 0.1 255)` #85b4f0 | `oklch(0.33 0.053 255)` #223650 | `oklch(0.37 0.057 255)` #2b415d | 8.19 | 6.95 | 5.47 | 4.85 | 9.53 | 3.21 (yellow) | 14.11 |
| Green | light | `oklch(0.958 0.035 152)` #e1f8e6 | `oklch(0.4 0.1 152)` #0a562b | `oklch(0.556 0.1 152)` #418456 | `oklch(0.5 0.1 152)` #2f7346 | `oklch(0.93 0.047 152)` #d2f2d9 | `oklch(0.9 0.055 152)` #c4e9cc | 6.67 | 4.51 | 4.03 | 4.34 | 6.98 | 3.12 (red) | 8.83 |
| Green | dark | `oklch(0.29 0.04 152)` #1b3121 | `oklch(0.92 0.06 152)` #c8f1d1 | `oklch(0.708 0.1 152)` #6fb382 | `oklch(0.76 0.1 152)` #7fc492 | `oklch(0.33 0.048 152)` #213d29 | `oklch(0.37 0.052 152)` #2a4832 | 8.19 | 7.21 | 5.60 | 4.93 | 9.40 | 3.34 (yellow) | 14.48 |
| Amber | light | `oklch(0.958 0.045 70)` #ffedd1 | `oklch(0.4 0.09 70)` #663d00 | `oklch(0.556 0.11 70)` #9c661b | `oklch(0.5 0.11 70)` #8a5600 | `oklch(0.93 0.057 70)` #ffe2bf | `oklch(0.9 0.065 70)` #fbd7b0 | 6.92 | 4.85 | 4.22 | 4.53 | 6.80 | 3.35 (red) | 9.41 |
| Amber | dark | `oklch(0.29 0.04 70)` #382814 | `oklch(0.92 0.06 70)` #ffdeba | `oklch(0.708 0.1 70)` #c99658 | `oklch(0.76 0.1 70)` #daa668 | `oklch(0.33 0.048 70)` #453118 | `oklch(0.37 0.052 70)` #513b20 | 8.22 | 6.82 | 5.39 | 4.83 | 9.56 | 3.15 (yellow) | 14.01 |
| Rose | light | `oklch(0.958 0.025 12)` #ffebed | `oklch(0.4 0.12 12)` #7b2436 | `oklch(0.556 0.11 12)` #a95662 | `oklch(0.5 0.11 12)` #974552 | `oklch(0.93 0.037 12)` #ffdee1 | `oklch(0.9 0.045 12)` #fad2d6 | 7.10 | 5.01 | 4.38 | 4.64 | 6.83 | 3.46 (red) | 9.78 |
| Rose | dark | `oklch(0.29 0.04 12)` #3d2326 | `oklch(0.92 0.05 12)` #ffd8dc | `oklch(0.708 0.09 12)` #d28992 | `oklch(0.76 0.09 12)` #e499a2 | `oklch(0.33 0.048 12)` #4b2b2f | `oklch(0.37 0.052 12)` #583438 | 8.20 | 6.60 | 5.27 | 4.78 | 9.66 | 3.05 (yellow) | 13.75 |
| Teal | light | `oklch(0.958 0.03 192)` #dbf8f6 | `oklch(0.4 0.09 192)` #005654 | `oklch(0.556 0.09 192)` #188481 | `oklch(0.5 0.09 192)` #007370 | `oklch(0.93 0.042 192)` #c9f1ef | `oklch(0.9 0.05 192)` #b9e9e6 | 6.45 | 4.51 | 4.03 | 4.30 | 6.98 | 3.12 (red) | 8.54 |
| Teal | dark | `oklch(0.29 0.04 192)` #0e3230 | `oklch(0.92 0.05 192)` #bff0ed | `oklch(0.708 0.08 192)` #60b1ae | `oklch(0.76 0.08 192)` #70c2be | `oklch(0.33 0.048 192)` #103d3c | `oklch(0.37 0.052 192)` #174847 | 8.23 | 7.17 | 5.53 | 4.94 | 9.34 | 3.32 (yellow) | 14.43 |

- **Pairs that don't depend on the colour:**
  - The open state's `--doc-chip-border-strong` (`--foreground`) on every active fill: at least 14.38 in light and 9.71 in dark.
  - The selection (`--tt-selection-color` over the page: #c6dafc light, #203b68 dark):
    - `--foreground` on it, which is the selected chip's text and border: 13.99 light, 10.66 dark;
    - `--muted-foreground`, the selected chip's icon: 3.35 light, 4.31 dark;
    - a chip's own fill against the selection fill: only 1.23–1.29 light and 1.24–1.34 dark, Neutral included. The fill change alone doesn't show the selection, so the selected chip also takes a `--foreground` border.
  - The focus ring on the page: 7.81 light, 13.36 dark.
- **The thinnest margins:**
  - the border on highlights, 3.05–3.46 (Rose on dark yellow is the lowest);
  - `--muted-foreground` (a selected chip's icon) on the light selection, 3.35;
  - Neutral's icon on its fill, 3.53.

  The worst text figure is 6.45 (Teal, light). LK2's test pins each pair at its floor.
- Some hex values have a 00 or ff channel: those oklch values fall just outside sRGB and are clamped. `oklchToHex` clamps the same way, so the table and the test agree.

**States in every colour** (colour is never the only state signal)
- **Document, pending and section:** the tint, with FileText or Hash and the hidden suffix. Pending looks like Document, so nothing flashes.
- **In Trash:** the tint, because it still opens. FileMinus and ", in Trash" carry the state.
- **Not available and unknown_form:** always the Neutral fill, text, icon and a dashed Neutral border, whatever the colour (`--doc-chip-broken-bg`, `-fg`, `-border` and `-hover`, theme tokens only). The tint means "a link you can follow". The dash, FileQuestion and the words carry the state.
- **Hover and open:** the colour's hover and active fills. The open chip also takes `--doc-chip-border-strong`. A broken chip uses the broken hover fill for both.
- **Focus (reading mode):** unchanged, the 2 px `--focus-ring`, offset 2 px.
- **Selection:** the selection fill, Neutral text and icon, and a `--foreground` border (above).
- **Forced colours:** every colour gives the system colours already specified. The control's swatches then look alike, and their visible names carry the choice.
- **Next to highlights:** chips take no marks (C9). Every border keeps at least 3:1 against every highlight in its theme (table), so a Blue chip beside a blue highlight still has its edge.
- **Print:** plain title text, as before.

**The control**
- **Its home is Settings › Page** (W13 on the web, P2.9b on desktop), with palette entries "Chip colour: Neutral" … "Chip colour: Teal" in the lazy `lib/editor-actions/prefs-actions.ts`.
- **Until then it lives in ⋯.** #161 has no settings surface: its own changelog says the Page popover, the palette entries and Settings arrive with P2.9c-2 and W13. The control starts in ⋯'s view-settings section, beside Appearance:
  - "Chip colour ▸" opens a submenu of six `menuitemradio` items. Each has an 18 px swatch, the name and a check on the current one; Blue reads "Blue (default)". A muted line below says "Only you see it, on this device."
  - A radiogroup can't sit inside `role="menu"`, and the menu owns the arrow keys, so ⋯ uses menu radio items, as Appearance does: ↑ ↓ move, ↵ or Space picks, ← (→ in RTL) or Esc goes back. Picking repaints every chip at once.
  - **The item is gated in code, not by intent.** The host chunk registers a `view.chipColor` action through the action registry, as it does `insert.docLink`. `OverflowMenuItems` (the lazy ⋯ chunk) renders the submenu only when `editorActions.has("view.chipColor")`, as it already does for commands. A hostless editor never registers it, so the sandbox's ⋯ is unchanged and the editor chunk adds 0 B.
- **The Settings form:**
  - A `role="radiogroup"` labelled "Chip colour" and described by "The colour of links shown as chips. Only you see it, on this device."
  - Six `role="radio"` buttons with a roving tabindex, so the group is one Tab stop. ← → ↑ ↓ move the choice and apply it at once (APG radio group, RTL-aware), and Home and End go to the first and last.
  - **Swatch:** 24 px, a mini chip (the colour's fill and border, its FileText icon, `--radius-sm`), with the visible name under it.
  - **Checked:** a 2 px `--foreground` ring outside a 2 px gap, plus the name in bold and `aria-checked`, never colour alone.
  - **Tooltip on hover and focus:** the name, "Blue (default)" or "Neutral: no tint". It is `aria-hidden`, because the name is already visible.
  - **Targets:** each option is about 56 × 48 px. At 30rem or narrower the group becomes a vertical list of 44 px rows (swatch and name) with no tooltip.
- **Live preview:** next to the group, one sentence with a live chip and a Not available chip ("Budget numbers live in [Q4 budget] and the old plan in [Vendor contracts]."). It is decorative (`aria-hidden`), because the page's own chips change too.
- **Prototype:** the scenes "Chip colours (C10)" (the grid), "Chip colour setting" and "Chip colour in ⋯ (until Settings)".

**Bytes**
- **Editor chunk: +0 B.**
  - The mapping is CSS in the lazy `doc-links.css`.
  - The schema entry is in `lib/prefs/schema.ts`. The lazy prefs runtime and the server-side boot-script generator read it; the editor chunk never imports it.
  - The ⋯ item and the Settings row are lazy chunks.
- **The inline boot script grows** in every HTML response: about 150 B raw (counted from the line below) and about 70 B gzipped (estimated). #161's PR states the measured total.
- **`doc-links.css`** grows by about 4.1 KB raw and 0.6 KB gzipped, measured on the prototype's generated mapping rewritten to the app's selectors. It loads with the host chunk.

**Amends on merge: #161 (the prefs schema).** Whichever of #161 and LK2 merges second applies these:
- **`lib/prefs/schema.ts`:**
  - Add `CHIP_COLORS = ["neutral", "blue", "green", "amber", "rose", "teal"] as const`, `type ChipColor` and `isChipColor = oneOf(CHIP_COLORS)`.
  - Add `chipColor: ChipColor` to `WebPrefs`, and `chipColor: "blue"` to `PREF_DEFAULTS`.
  - Add `"chipColor"` to `PREF_SLOTS`, and to `CHOICE_SLOTS` in `remembered-choice`.
  - `parsePrefs` reads it with `isChipColor`; anything else reads `"blue"`.
  - Add `"data-chip-color"` to `PREF_ATTRIBUTES`. `prefsAttributes` emits it only when the value isn't `"blue"`.
- **`lib/prefs/boot-script.ts`:** interpolate `CHIP_COLORS` and add `if(C.indexOf(s.chipColor)>=0&&s.chipColor!=="blue")f("data-chip-color",s.chipColor)`.
  - `PREFS_VERSION` stays 1: a new slot is additive, and an older build ignores it.
- **Desktop:** `prefs.chipColor` in `meta('prefs')`, validated in main through `parsePrefs`.
- **Tests:**
  - The `boot-script.test.ts` parity table gains rows for no slot, each colour, an invalid value and the kill switch.
  - `schema.test.ts` and `apply.test.ts` cover the attribute.
- **Preferences design §2.1:** a new row 27, and the counts.
  - Group B, `chipColor`, "Chip colour".
  - A radio group of swatches: Neutral · **Blue** · Green · Amber · Rose · Teal.
  - Scope D. Desktop and the web library only.
  - Where: S Page, ⋯ (until W13), K.
  - Storage: `prefs.chipColor` and `ui.chipColor`.
  - Applied: boot sets `data-chip-color`. R=0: ses.
  - PR: #161 (schema) and LK2 (CSS and control).

**New `token-contrast.test.ts` pairs** (each colour × light and dark, read from `doc-links.css`):
1. `--doc-chip-fg` on `--doc-chip-bg`, `--doc-chip-hover` and `--doc-chip-active`: at least 4.5.
2. `--doc-chip-border` on `--background` and `--card`: at least 3.
3. `--doc-chip-border` on `--doc-chip-bg`: at least 3.
4. `--doc-chip-icon` on `--doc-chip-bg` and `--doc-chip-active`: at least 3.
5. `--focus-ring` on `--doc-chip-bg`: at least 3.
6. `--doc-chip-border` on every `HIGHLIGHT_PALETTE` entry: at least 3. This replaces the three named highlight pairs, which covered Neutral only.
7. `--doc-chip-border-strong` on `--doc-chip-active`: at least 3.
8. Increased contrast: `--doc-chip-fg` on `--background`, `--card` and `--doc-chip-bg`: at least 4.5. Under `more`, the border is the text colour.
9. Once, for every colour: `--foreground` on the selection fill (at least 4.5; it is the selected chip's text and border) and `--muted-foreground` on it (at least 3).

Broken states use the Neutral values, which pairs 1–5 already cover for Neutral.

#### Keys and pointer

| Input | Result |
|---|---|
| ← or → | Passes the chip in one press, in LTR and RTL paragraphs. |
| ⇧ + arrow | Extends the selection over the whole chip. |
| Backspace or Delete | Removes the chip in one press. One undo step, and it is announced. |
| ⌥↵ next to the chip (the one before the caret first, then the one after), or with a selection that holds exactly one chip | Follows the link through LK1's `navigate`. On a broken chip it opens the card instead, with focus on its first action, or on the card itself (`tabindex=-1`, labelled and described) when there is no Open action. |
| ⌘K next to the chip | Opens the card, with focus on its first action, or on the card itself (`tabindex=-1`, labelled and described) when there is no Open action. |
| Plain click or tap while editing | Collapses the selection to the nearer side of the chip, then opens the card (a bottom sheet at 30rem or narrower). A long-press only selects. |
| ⌘-click | Opens in this tab. |
| ⌘⇧-click or middle click | Opens in a new tab. |
| Reading mode or read-only | A click, or Enter on the focused chip, opens it. |
| Reading mode or read-only: ⌘K, ⇧F10 or the ContextMenu key on a focused chip | Opens the preview (WCAG 2.1.1). Esc and Back return focus to that chip. |
| Esc | Closes the card and returns focus to `view.dom`, with the selection unchanged (reading mode: to the chip). |
| ⌘[ (Back) | Returns with the caret after the chip (reading mode: focus on the chip). |

- **Default focus never lands on Remove Link** (approved Q4). In particular, ⌥↵ then ↵ on a Not available chip leaves the document unchanged.
- Act on click, never on pointer-down.
- **The card is the Q7 document preview** (a custom render): it never shows the href or key and has no Edit. Its dialog names follow §7: "Link to Q4 budget", "Link to Launch checklist, in Trash", "Link not available", "Link to section Risks".
  - It takes the approved preview's layout: `min(22rem, 100vw - 16px)` wide, 6 px padding, 14/1.4 text, an 18 px state icon, the title (600) with "› Heading", the folder path and the 2-line snippet, then rows of borderless 30 px actions.
  - It meets WCAG 1.4.13: it can be hovered, dismissed with Esc, and persists.
- **Card actions:**
  - The first group holds the ways to open: Open, Open in New Tab and Copy Link. A section chip shows Go to Section instead of the Open actions, a trashed one shows Open and Restore, and a pending one shows only Copy Link.
  - A second group, editable only, holds Turn into Link and Remove Link.
  - A document link's card offers **Turn into Chip** instead. The chip's `label` is the link's text, so nothing new is written.
  - When the card re-renders (Restore, a rename), focus returns to the same action by its id, or to the first Open action if that action is gone.
  - If the chip disappears while its card is open (undo, a collaborator), the card closes, focus goes to `view.dom` at the mapped caret, and nothing is announced.
- **In a Live (shared) document,** Turn into Link asks for consent the first time, because it writes the current title into the document:
  - Title: "Write this title into the document?"
  - Body: "A text link keeps its text in the document. This document is Live, so people you share it with will see “Q4 budget”."
  - Buttons: [Cancel] [Turn into Link], with focus on Cancel.

#### Inserting

- **⌘K picker:**
  - A real `<input role="combobox" aria-expanded="true">` with `aria-activedescendant` into a listbox, grouped as Documents and In this document.
  - The footer hint (and any Insert as reason) is the combobox's `aria-describedby`. Modifier glyphs come from `lib/shortcuts.ts`, per platform.
  - The active row is `--accent` plus a 2 px inset `--focus-ring` ring, never colour alone, with no RTL-specific rule.
  - The count is announced by the picker's own polite status, debounced to 400 ms.
  - Templates and trashed documents are never listed.
  - **Insert as** (C4): a visible footer radio group, "Insert as: Chip | Link text". Each radio is at least 28 px tall (`min-block-size: 28px`).
    - With no selection it defaults to Chip; with a selection, to Link text.
    - ⇧↵ inserts the other form.
    - Chip is `aria-disabled`, with a visible reason, in three cases: in the title ("Chips can't go in the title."), for a web address ("Web addresses insert as link text."), and for a heading in another document ("Headings in other documents insert as link text.").
  - ⇥ on a document lists its headings (§4.2). In v1, those insert as link text.
  - **An inserted chip is followed by a space** in the same undo step, unless one is already there.
- **"/" Link to Document** (C6):
  - The bubble session registers `insert.docLink` through the action registry, and O12's Suggested section picks it up through `INSERT_KIND_CHOICE`.
  - It opens the picker, prefilled with any words typed after the item's name ("/link q4" prefills "q4").
  - Removing the trigger and inserting the chip are one undo step, which needs a keep-trigger option on `runSlashPick`.
  - LK2 does not edit `components/smart-toolbar/slash/`.
- **Paste** (C5):
  - A lone `tinydocy:doc/…` link pasted with a collapsed selection becomes a chip in two transactions.
    1. A link whose text is the resolved title, or "Document" when it doesn't resolve. The href is never written as text.
    2. The chip, whose `label` is step 1's text.
  - So the first ⌘Z leaves a plain link.
  - While the library is pending, the paste waits up to 1 s for the local index, so the label is not stored empty.
  - Pasting over a selection makes a link, and ⌘⇧V pastes raw text.
  - The parse rule reads only `href`, and ignores pasted titles when the target resolves.
  - The first time, a pill says "Pasted as a chip. ⌘Z keeps it as a link." and offers [Keep as Link]. The first announcement carries the same hint: "Pasted link to Q4 budget. Undo keeps it as a link."
- **Undo granularity (polish M5):** call `undoManager.stopCapturing()` between paste steps 1 and 2, after step 2, and around every picker insert, conversion, Remove Link and Backspace on a chip. Without it, Yjs merges changes made within its capture timeout (500 ms), so ⌘Z after a paste would remove the whole paste, and ⌘Z after typing right behind a new chip would take the chip with it.
- **No Tab prompt.** Tab indents in this editor.
- **First-time hint:** "Chips show a document's current title on this device. People you share with see the title it had when you added it, and can't open it."

#### Clipboard

- The `renderHTML` output is `<a data-doc-chip href>label</a>`, so the chip degrades to an ordinary link elsewhere.
- On copy, the HTML anchor text is the displayed title, as the plain text is: the title at copy time.

#### Announcements

- Use the polite region, and only for local actions (WCAG 4.1.3):
  - "Linked to X". The first time, the first-time hint is appended once: "Linked to X. Chips show a document's current title…"
  - "Pasted link to X"
  - "Deleted link to X" (Backspace or Delete)
  - "Removed link to X" (Remove Link), or "Removed link. The text is now “label”." when the label differs from the title the chip showed
  - "Changed to chip: X" and "Changed to text link: X"
  - "Restored X"
  - "Link copied"
  - the Q8 follow lines: "Opened X." or "Opened X, at Travel."; "At Risks." for a `here#` chip; and the "Heading gone" pill's text
- **Pills join the F6 cycle,** and Esc dismisses the focused pill and returns to the editor.
- Never announce on load, on a remote change or on a rename. The prototype's log shows each of these as "Not announced".

#### Exports

| Export | Chip becomes |
|---|---|
| Export all | `[Title](relative.md#slug)`, escaped. Targets not in the export become plain text. |
| Single document, Copy as Markdown, HTML | the title as escaped text, never a `tinydocy:` link |
| `.tinydoc` | the node, unchanged |
| Markdown import | hyperlink marks only, never chips |

#### Bytes and schema

- **Editor chunk** (C3):
  - Only the `...linkHost.extensions` spread is eager. Measure it with `scripts/check-editor-chunk-size.ts` on `main` and on the branch, and put both numbers in the PR.
  - It goes inside LK1's 60 B line, or that line is amended by the measured amount.
  - The node, node view, keymap, CSS, card, picker, paste handling and announcements are all in the host chunk.
  - Never call `registerPlugin` from a lazy chunk.
- **Schema:**
  - The sandbox is untouched: no change to `SCHEMA_NODE_NAMES`, `CLIENT_SCHEMA` or the floor.
  - Commit a second schema snapshot for the host editor.
  - `CLIENT_SCHEMA` 3 is redefined as "knows asset refs **and** `docChip`". The first bundle that sends 3 must render chips, and P4.2 (d) adds `docChip` to the node names the share floor accepts.
- **Offline storage:**
  - The sandbox offline cache (`~s2:`) never holds chips, so it needs no `~s3`.
  - Local documents get the `DOC_SCHEMA` handling in C8.
  - `import-guard` accepts `docChip`.
- **Headless export:** add `docChip` to `lib/headless/schema-extensions.ts` once #146 merges.
- **Kill switch:** `NEXT_PUBLIC_DOC_CHIPS=0` hides every way to insert a chip. Chips still render.
- **Chip colour (C10):** +0 B to the editor chunk. The cost is CSS in `doc-links.css`, one schema entry, and about 150 B raw in the boot script. See [Chip colour (preference)](#chip-colour-preference).

#### Required tests

- **Unit:**
  - the name and copy function for every state
  - parse and render for hostile `href` values: `javascript:` in mixed case, a control-character prefix, `data:`, `"><img onerror>`, and 100 KB
  - hostile titles, and Markdown and HTML escaping
  - the label clamp: never splits a grapheme (an emoji, a letter and its ZWNJ), keeps ZWNJ, strips bidi controls
  - `extract-links` and consent counting a document whose only links are chips (consent must not be null)
  - the token-contrast pairs in both themes and **every chip colour** (C10's nine pairs), against every `HIGHLIGHT_PALETTE` entry, plus these named pairs in `token-contrast.test.ts`:
    - the focus ring against the page, the chip and the selection
    - Neutral's border stays `--muted-foreground`. The other colours keep its lightness.
  - prefs: `chipColor` parse, defaults and the boot-script parity rows (C10, amends #161)
- **Playwright:**
  - `toHaveRole`, `toHaveAccessibleName` (the exact string, for example `"Q4 budget, document"`) and an aria snapshot per state
  - no `href` on the chip, and it is never a Tab stop while editing
  - the key map, asserted on `editor.state.selection`, in LTR and in a Persian paragraph, in Chromium, WebKit and Firefox, including Firefox's third ⇧→ case
  - IME: a CDP composition e2e at all 7 positions around a chip. *(Proposed reading, for LK2 to confirm: before and after a chip at the start, middle and end of a paragraph, and between two chips.)*
  - default focus: ⌥↵ then ↵ on a Not available chip leaves the document unchanged; no card ever opens with focus on Remove Link
  - undo (collab fixture): paste then ⌘Z leaves a hyperlink; insert a chip, type "x" within 100 ms, then ⌘Z leaves the chip
  - spies show `navigate` only: no `window.open` and no `openExternal`
  - the 1.4.13 hover checks, and the picker's combobox and `aria-activedescendant`
  - the reading-mode preview keys (⌘K, ⇧F10, ContextMenu) and focus back on the chip after Esc and Back
  - announcement text present after each action, and absent after load, a remote change or a rename
  - axe in light and dark, forced-colours and reduced-motion emulation
  - targets: overlay controls are at least 24×24 (sheet rows 44). The chip relies on the inline exception (WCAG 2.5.8).
  - line-box equality and no stranded icon, as the prototype measured
  - chip colour (C10): the attribute is on `<html>` in the first DOM snapshot, so there is no flash; a change in another tab repaints chips here with zero node-view mutations; forced colours show no tint; the ⋯ item is absent in the sandbox
  - the Settings radiogroup: one Tab stop, the arrows move and apply the choice, and the names are exact
  - each chip fragment's `getClientRects()` height is at most the line height + 0.5 px at 15/1.15, in a paragraph, an h1 and a list item
  - reflow at 320 px: the card is a sheet, the picker fits, nothing scrolls sideways
- **Privacy:** rename B, then check that the shared A's Y.Doc and `.tinydoc` hold only the key and the insert-time label.
- **Performance:**
  - 500 chips and 100 index ticks give zero mutations.
  - The registry is empty after unmount.
  - `performance.spec` typing latency is unchanged.
- **Gate:** the sandbox Hocus refuses `docChip` with `schema_rejected`, and the hostless editor never deletes a chip.
- **Design-review screenshots:**
  - text at 14, 15, 16, 20 and 32 px, and leading 1.15, 1.6 and 1.8, including 15/1.15
  - light and dark, and LTR and RTL, with Persian in the OS fallback font (the app ships no Persian font)
  - h1 and h2, a list, a table and a blockquote, and next to every highlight colour
  - forced colours × selection
  - every state, a CJK title, and Not available with its card open
  - every chip colour × light and dark × every state, and forced colours with a colour other than Neutral chosen
  - Firefox and WebKit

#### Owners

- **LK1/LK2 session:** the node, node view, CSS, picker, paste, conversion, announcements, `extract-links` and consent, the host schema snapshot, and every test above.
- **Bubble session:** `insert.docLink` through the action registry, plus a keep-trigger option on `runSlashPick` for the single undo step.
- **P2.8a export:** the chip mapping in the headless schema, the Markdown writer and HTML.
- **SE (P4.2):** `docChip` in the share schema floor and the definition of schema 3.

#### Owner decisions

| # | Decision | Options | Recommendation |
|---|---|---|---|
| **C1** | Amend §4.1, SL-6 and SL-7 to allow a chip node | Yes, with the title resolved only when it renders / No, links stay marks only | **Yes.** It keeps both reasons for the mark: renames write nothing, and nothing new is published. |
| **C2** | What the node stores | (a) `href` only / (b) `href` plus the insert-time `label` | **(b).** It exposes what link text already exposes, and the existing consent copy covers it. Under (a), shared copies fail WCAG 2.4.4 because every chip reads just "document". |
| **C3** | Where the bytes come from | (a) the node through `linkHost.extensions`, an eager spread of roughly 10–25 B (estimated, not measured) / (b) an eager node spec paid from LK3's 120 B line | **(a).** If the measured cost exceeds what is left of LK1's 60 B line, amend that line by the measured amount. It also keeps LK3's fate separate from chips. |
| **C4** | ⌘K with no selection | Insert a chip / Insert link text | **A chip,** and link text when there is a selection. Add the visible "Insert as: Chip \| Link text" control, with ⇧↵ choosing the other form. |
| **C5** | Pasting a lone `tinydocy:doc/…` link with a collapsed selection | A chip / A link | **A chip, in two transactions,** so the first ⌘Z leaves a plain link. Pasting over a selection gives a link, and ⌘⇧V pastes raw text. |
| **C6** | The "/" item | Opens the ⌘K picker with the query prefilled / Lists documents inline in "/" | **The picker,** as §4.2 already approves. The inline documents mode stays a later proposal for the bubble session. |
| **C7** | Web-address chips and fetching titles | In v1 / Later | **Not in v1, and never fetching automatically.** |
| **C8** | `DOC_SCHEMA` | A no-op step to 1, so older builds open stamped documents as `doc_too_new` (read-only) / `docChip` joins the schema-0 baseline | **The step,** if any desktop or web-library build has reached testers before chips ship. If none has, the baseline. If in doubt, the step. |
| **C9** | Marks on chips | `marks: ""` / allow colour marks | **`marks: ""` in v1.** Colour marks would break the contrast pairs, and the guard doesn't check marks on inline atoms. |
| **C10** | Chip colour (owner, 2026-11-22: a colour the user changes in preferences). *Approved by the owner, 2026-11-22.* | One global, per-device preference with six colours / a colour per chip or per document / no choice | **One global, per-device preference:** Neutral, **Blue** (default), Green, Amber, Rose and Teal, with no purple or indigo. It is set by the boot script as `data-chip-color` and mapped by CSS, so it adds 0 B to the editor chunk and never writes to Yjs. Broken states stay Neutral and dashed. It lives in ⋯ until Settings › Page ships. See [Chip colour (preference)](#chip-colour-preference). |

### 4.3 Following a link

| Gesture | Action |
|---|---|
| Click in reading mode or on a read-only document, or ⌘-click while editing | Open in this tab (UX: "a click opens in the current tab"), then `goToHeading(tocId, "start")` if there is a heading id |
| ⌘⇧-click or middle click | Open in a new tab |
| A plain click while editing | Places the caret, as with web links. The preview popover's **Open** button opens it. |
| Back (⌘[) | Returns to the linking document at its position. Navigation pushes history (UX §4.2). |
| `tinydocy:here#id` | `goToHeading` in place, with no navigation entry beyond one history step |

**Implementation note.** The extension calls `navigate(href, { newTab })` with `newTab: true` when Mod is held.
- Our `navigate` therefore maps the gestures itself: Mod alone → this tab; Mod+Shift or the middle button → a new tab. It reads the modifier state from the triggering event, which the host tracks.
- For `https` links, it passes `newTab` through unchanged.

> **Proposed (2026-11-22), pending owner approval (Q7, Q8):**
>
> | Gesture | Action |
> |---|---|
> | A plain click while editing *(replaces the row above)* | Places the caret. The **preview popover** shows the target's title, "› Heading" and folder path (or the §4.6 state) with **[Open] [Copy Link] [Remove Link]**. It never shows the href or key, and it has no Edit for document links. Mod-K with the caret in a link opens the same popover. Web links keep the stock popover. |
> | Keyboard *(new row)* | Enter on a focused link (reading mode or read-only): this tab. ⌘⇧Enter: a new tab. Alt+Enter while editing: follow. Every path goes through `navigate`. |
>
> - **A broken link never navigates** (deleted, not in your library, newer version): every follow gesture shows its preview instead.
> - **`onFollow` payload:** the source document id and the link's position as a Yjs relative position, so Back can put the caret back in the link. It fires once for resolved, In Trash and `here#` links, never for broken ones.
> - **Arrival:** `openAtHeading` finds the heading in the live document (`findTocAnchor`). If it is missing, it retries once after the first server sync before showing "The section this link pointed to was removed.", then scrolls again on a second `requestAnimationFrame`. The heading lands at the top, below the toolbar (`block: "start"`, never hidden under it, WCAG 2.4.11). In reading mode and read-only documents the heading takes focus (`tabindex=-1`); while editing, the caret goes to the end of the heading. Focus never lands on `body`.
> - **One announcement per follow,** polite: "Opened Q4 budget, at Travel." (§8).
> - *Prototype additions, not from the review (confirm at the design review):* the same text also shows as a status pill for 3 s; `here#` follows announce "At Budget assumptions."
> - **Back** puts the caret back in the link (editing) or focuses it (reading). The Back, focus-after-follow and announcement end-to-end tests belong to the PR that wires the production host (LK2 under Q8); LK1 carries the payload and unit tests.

### 4.4 What happens when the target changes

| Target event | Link in your library | Collaborator who opens the linking document |
|---|---|---|
| Renamed | Resolves. The text stays. The hovercard shows the current title and **Use Current Title** when the text differs (editable documents only). | Unresolved (§4.6). Sees only the text the author wrote. |
| Moved to another folder | Resolves. The key is unchanged. | Same |
| Trashed | Hovercard: "In Trash". Opening shows the In Trash banner with [Restore]. The icon changes. | Same |
| Purged (deleted forever, or after 30 days) | Not available (§4.6): "This document isn't on this device. It may have been deleted." The text stays. **Remove Link** is offered. | Same |
| Restored from Trash | Resolves again | — |
| Duplicated | Links still point to the original. The duplicate gets a new key. `here#` links inside the duplicate point into the duplicate. | — |
| Shared (Live) | Resolves for you. Links to documents that aren't shared become plain text by default (D-O8, §4.7); the consent window adds: "3 links to your other documents will become plain text." [Keep Links] keeps them. | Plain text; kept links are unresolved, unless Q3 (b) |
| Heading deleted | Opens the document at the top with the pill "The section this link pointed to was removed." | — |
| Opened in the public sandbox (never by design, but possible through pasted HTML or a collaborator's Yjs update) | The web editor links only to `https:`, `http:` and `mailto:` (§4.8). A pasted `tinydocy:` link keeps its text and loses the link; a command never writes one; one that arrives through Yjs renders with no live `href` and never opens. | — |
| Imported into another library | Through Export all, resolves if the target came along (keys carried in `library.json`). A single `.tinydoc` import gets a new key (v7), so links to it don't resolve. Otherwise unresolved. | — |

### 4.5 Link previews (hovercard)

- **Only for document links.** `shouldShow` returns true only for `tinydocy:`. External links get **no** hovercard, because fetching their metadata would tell third parties what you're reading (same reasoning as remote images, plan §7).
- **Trigger:**
  - in reading mode and read-only documents: hover after the extension's delay
  - while editing: hover with ⌘ held, as Obsidian's editing view does
    - `shouldShow` receives only `{ href, link }`, with no modifier state. The host keeps a `modHeld` flag from window `keydown`/`keyup`/`blur` listeners, added by the lazy link chunk.
    - LK4 checks whether the extension's `keepsHovercardOpen` already covers "⌘ pressed after the hover started". If it doesn't, ⌘ pressed after hovering re-arms the card on the next `pointermove`.
  - from the keyboard: the existing focus-preview path
- **`fetchMetadata`** resolves locally from the index (`docs` row by `link_key`) on both platforms. It returns:
  - the title, folder path and Modified date
  - `docs.snippet` (the document's opening lines, already kept by the index)
  - **for a heading link, the target section's heading and first lines: source not decided (v7).** The search index that held them (`search.peek`, the `text` store) is removed by D24. It is the same open question as the ⌘K ⇥ step (§4.2); until it is decided, the card shows the title and `docs.snippet`.
- **D30:** LK4's hover preview is fourth in the pre-approved cut order. If it is cut, links still follow and show their state icon (§4.6).
- **No network.** It answers within a frame in practice, so the extension's 500 ms loading state rarely shows.
- **Card:**
  - the title, with "› Heading"
  - a 2-line snippet in `<bdi dir="auto">`
  - "Library › Finance · Edited 12 Nov"
  - actions: **Open**, **Open in New Tab**, **Copy Link**, and **Use Current Title** (only when it differs and the document is editable)
- **Hovercard CSS** loads with the library chunk, not the editor chunk.
- **The card's design** (anatomy, states, focus, phone, RTL, motion and anti-slop acceptance criteria) is §4.5a, *approved by the owner (2026-11-22)*. Per the owner's review, its hover card and dialog show only Open, Copy Link and ⋯; the other actions above live in ⋯ (L2).

### 4.5a Link card (hover and preview)

> **Status: approved by the owner, 2026-11-22 ("approve"), after a same-day revision for the owner's review (icons back, secondary actions in ⋯).** The owner approved smart chips (§4.2a, PR #167) and the linking design (PR #163) and asked for a more mature card, without "AI slop" design. This section is the final design after three directions (Quiet utility, Native document, Editorial) were judged by a design critic, an accessibility reviewer and the Head of Engineering. Quiet utility won all three verdicts; the grafts and must-fixes from the other two are applied below.
> - **Owner feedback on the first version (2026-11-22):** "we need the icon, icons get feels better to the enduser, just ensure we do not make soo complicated with lot's of buttons and functions … we can add 3 dots menu and put those not necessery functionalities in the 3 dot menu". Applied here: the state icon leads the title row again, the actions carry icons, and the hover card and the dialog both show only **Open, Copy Link and ⋯**. Everything else is in ⋯ (decision L2).
> - **Prototype:** [`docs/design/2026-11-22-link-card-prototype.html`](../../design/2026-11-22-link-card-prototype.html). It is fully self-contained (Inter and the twelve lucide icons are inlined, from `lucide-react` 1.72.0, the app's version). It shows every state on every surface in light and dark, the ⋯ menu open, the Copy Link tooltip, right to left, a 390px phone, a 320px frame, reduced motion, a working "Try it" paragraph (hover timing, Mod-K, the ⋯ menu's keys), and two computed panels: **Anti-slop checklist** and **Accessibility** (role, name and state of each element).
> - **Screenshots:** [`docs/design/2026-11-22-link-card/`](../../design/2026-11-22-link-card/), including `compare-*.jpg` side by sides of the #163 and #167 cards and this one.
> - **Applies to** document links (`tinydocy:` marks) and smart chips (`docChip`), on the hover card, the preview dialog and the phone sheet.

**One body, three shells.** The hover card (pointer), the preview dialog (click, Mod-K, Alt+Enter) and the phone long-press sheet render the same card body. The hover card and the dialog also share the same footer: **Open** (icon and label), **Copy Link** (icon) and **⋯**. Only the wrapper and focus differ between them. The width never changes between hover and click. The sheet lists every action as a row.

#### Anatomy

| Slot | Content | Type | Spacing |
|---|---|---|---|
| Frame | — | Inter (`--font-sans`) | 20rem wide (`--hl-hovercard-width: 20rem`), `max-width: calc(100vw - 1rem)`; 1px `--border`; `--radius` (7.2px); `--popover` / `--popover-foreground`; **shadow-md**, the only elevation; opens 6px below the anchor, aligned to its inline start |
| Body | — | — | padding 10px top, 12px sides, 12px bottom |
| 1 Title row | the anchor's own state icon, then the current title; with a heading link, "› Heading" on the same line | icon 16px lucide, `currentColor` in `--muted-foreground`; title 14/20, weight 500. "› Heading" 14/20, weight 400, `--muted-foreground` | icon on the 12px inset, 2px down so it sits on the first line; 6px gap; the title starts the **34px text column** |
| 2 Meta | [In Trash] · folder path · Edited date | 12/16, `--muted-foreground`; "In Trash" weight 500 in `--popover-foreground` | on the 34px column, 2px above; 6px gap around each `·` |
| 3 Snippet | `docs.snippet`, 2-line clamp | 13/19, weight 400, `--popover-foreground` | full width from the 12px inset, 8px above |
| 4 Actions | **Open** (16px `ArrowUpRight` and its label), then at the inline end **Copy Link** (16px `Copy`, icon only) and **⋯** (16px `Ellipsis`) | 12/16, weight 500; Open in `--popover-foreground`, the two icon buttons `--muted-foreground`; hover `--accent` | 1px `--border` hairline above; 6px padding; 28px tall, `--radius-md` (5.76px). Open has 6px / 8px side padding and a 6px gap, so its arrow sits on the 12px inset and its label on the 34px column. The icon buttons are 28×28 |
| ⋯ menu | the secondary actions, each with its icon | 14/20; 16px icon in `--muted-foreground`, 8px gap | `DropdownMenu`: 4px padding, 32px rows, `--radius-md` rows, min-width 12rem, `--radius` and shadow-md; opens 4px below ⋯, aligned to its inline end |
| Tooltip | "Copy Link", "More link actions" | 12/16, `--background` on `--foreground` (`components/ui/tooltip`) | 6px 12px padding, `--radius-md`; below the button, so it never covers the card's text |

- **Icons are type and state markers or action labels, never decoration.** The title row's icon is the anchor's: `FileText` (a document), `Hash` (a heading in this document), `FileMinus` (In Trash), `FileQuestion` (Not available, Newer version). Action icons: `ArrowUpRight` Open and Go to Section, `Copy` Copy Link, `Ellipsis` ⋯, and in ⋯ and the sheet `SquareArrowOutUpRight` Open in New Tab, `Undo2` Restore, `ArrowRightLeft` Turn into Chip or Link, `RefreshCw` Use Current Title, `Unlink` Remove Link. At most one icon per control; no action reuses a state icon.
- **State is told by words plus the icon,** never by colour, pills or badges.
- **The raw link and the `link_key` never appear,** on any surface or in any state.

#### Content rules

- **Title.** With no heading: a 2-line clamp, `overflow-wrap: anywhere`. With a heading: one line. The title and "› Heading" share one `<bdi dir="auto">` (a flex row: the title span `min-width: 4em`, ellipsis; the heading span `flex: none; max-width: calc(100% - 4em)`), so **the title gives way first** and the heading, where the link lands, stays whole. The separator is always U+203A "›"; it is Bidi_Mirrored, so it shows as "‹" when the run resolves RTL. Never swap the glyph in code.
- **Folder path.** No "Library" root. One or two folders are shown whole; deeper paths keep the first and the last folder: "Operations › … › Q4 reviews". The path is one `<bdi dir="auto">` and the only segment that may be ellipsised; the `·` separators and the date sit outside it and are never cut. (On the 34px column a deep path with a dated year, "Operations › … › Q4 revi… · Edited 2 Oct 2025", is the case that cuts.)
- **Date.** "Edited 12 Nov"; the year only when it isn't the current one ("Edited 2 Oct 2025"); `font-variant-numeric: tabular-nums`.
- **Snippet.** Shown only for local, non-shared documents. **Never in a Live document or any shared view (D24).** Each text block takes its own direction (`dir="auto"`) but aligns to the card's start edge (`text-align: match-parent`), so an English line in an RTL card keeps its full stop at the end.

#### States and actions

The footer is the same on the hover card and the dialog. ⋯ holds three groups in this order, separated by hairlines, and drops empty groups: **ways to open** (Open in New Tab; Restore when the target is in Trash) | **edits** (Turn into Chip on a text link or Turn into Link on a chip; Use Current Title) | **Remove Link**, last and alone.

| State | Title row | Meta | Snippet | Footer (hover card and dialog) | ⋯ holds (editable) | Dialog initial focus |
|---|---|---|---|---|---|---|
| Resolves | `FileText` title | path · date | yes | Open, Copy Link, ⋯ | Open in New Tab \| Turn into … , Use Current Title \| Remove Link | Open |
| Heading link | `FileText` title › Heading | path · date | yes (`docs.snippet` until §4.5's heading-source question is decided) | same | same | Open |
| `here#` | `Hash` the heading | "In this document" | no | Go to Section, Copy Link, ⋯ | Turn into … , Use Current Title \| Remove Link (no Open in New Tab: §4.2a, a section shows Go to Section instead of the Open actions) | Go to Section |
| In Trash | `FileMinus` title | **In Trash** · path · date | yes | Open, Copy Link, ⋯ | Open in New Tab, **Restore** (editable only) \| Turn into … , Use Current Title \| Remove Link | Open |
| Not available | `FileQuestion` "This document isn't on this device." (14/20, 500) | "It may have been deleted." (12/16 muted) | no | ⋯ only, when editable; nothing when read-only | Remove Link | **the dialog itself** |
| Loading (cold start) | `FileText` the stored `label` | one static skeleton bar (8px, `--border`, radius 4px) plus a visually hidden "Loading details" | no | Open, Copy Link, ⋯ | Open in New Tab \| Turn into … \| Remove Link | Open |
| Newer version | `FileQuestion` "This link needs a newer version of TinyDocy." | — | no | none | — | the dialog itself |
| Your Live document | `FileText` title | path · date | **no** | Open, Copy Link, ⋯ | as Resolves | Open |
| Reading mode or read-only | `FileText` title | path · date | yes | Open, Copy Link, ⋯ | **only** Open in New Tab | Open |
| Shared view (exists only if Q3 is reversed; today collaborators see Not available) | `FileText` title | path · date | **no** | Open, Copy Link, ⋯ | **only** Open in New Tab | Open |

- **⋯ exists only when it holds something.** Read-only and shared views keep ⋯ only for Open in New Tab; a read-only `here#` has none, so its footer is Go to Section and Copy Link.
- **Use Current Title** shows only on a **text link** whose text differs from the target's current title (or heading). A chip always shows the live title, so it never offers it. It is hidden while loading.
- **Remove Link is never the primary action, never red** (the default `DropdownMenuItem` variant, not `destructive`), never takes focus by default, and is always the last item, after its own hairline (unless it is the only item, as on Not available).
- **Not available:** no Open and no Copy Link. When editable, ⋯ holds only Remove Link. The dialog opens with focus on its container; reaching Remove Link takes Tab to ⋯, then Enter (the menu opens on its only item), then Enter again. That is three deliberate steps, never a default.
- **The trade-off, stated:** keyboard users now reach Turn into … and Remove Link through ⋯ (Tab, Tab, Enter, then arrows) instead of a visible second row. The owner chose fewer visible buttons (L2); the sheet still lists every action.
- **Loading:** Open is enabled and **deferred**, not disabled and not `aria-disabled`. A press is queued and runs once the target resolves (or the card swaps to Not available). The card has `aria-busy="true"` until the metadata arrives. Dialog focus lands on Open, as in every other state.
- **Turn into Link in your Live document** opens §4.2a's consent dialog the first time ("Write this title into the document?", [Cancel] [Turn into Link], focus on Cancel). It is reached from ⋯ (or the sheet row); being in ⋯ never skips consent.
- **Restore and Go to Section** come from §4.5 and §8; they are not new actions.

#### Keyboard, pointer and timing (WCAG 1.4.13)

- **One hovercard system: the extension's.** The card body is rendered through `@docs.plus/extension-hyperlink`'s `hovercard.render`, `openPreviewPopover` and `focusPreviewFromKeyboard` (§4.2a, §4.5). No second base-ui PreviewCard. The extension owns hover, persistence, Esc and the hover bridge.
- **Timing.** Target: open after 300 ms on the anchor; close 200 ms after the pointer has left both the anchor and the card. Extension 2.3.0 hard-codes its own values (fetch after a 150 ms dwell, open no sooner than 500 ms, close 300 ms after leaving), which also meet 1.4.13. LK4 either uses an upstream timing option, if the extension adds one, or keeps 2.3.0's values; it never adds a second timer in the app. See owner decision L4.
- **Hoverable:** crossing the 6px gap never closes the card. In 2.3.0 the bridge is the close grace: the 300 ms timer that starts when the pointer leaves the anchor is cancelled when it enters the card. A pseudo-element on the frame cannot do it, because `.hyperlink-hovercard` clips with `overflow: hidden`. If the 200 ms target ships, its grace must still cover crossing the gap. **The open ⋯ menu counts as part of the card:** the pointer on the menu keeps the card open (see Implementation). **Persistent:** it stays while the pointer is on the anchor, the card or its menu. **Dismissible:** Esc closes it without moving the pointer or focus. It **never opens on focus.**
- **The hover card is in the accessibility tree but out of the tab order** (its buttons have `tabindex="-1"`). It is never `aria-hidden`, so voice-control users can click its buttons by name ("Open", "Copy Link", "More link actions"). The keyboard path is the preview dialog.
- **Preview dialog:** click, Mod-K or Alt+Enter on the anchor. Focus goes to Open (Go to Section on `here#`), or to the dialog container (`tabIndex=-1`) for Not available and Newer version. The ring shows only on `:focus-visible`, so a mouse click shows none. **Tab order: Open → Copy Link → ⋯.**
- **⋯ is a menu button** (the app's `DropdownMenu`):
  - Enter, Space or ↓ opens the menu with focus on the first item; ↑ opens it on the last item. A pointer click opens it without highlighting an item.
  - ↑ and ↓ move and wrap, skipping separators; Home and End jump to the first and last item; Enter or Space runs the item.
  - **Esc closes only the menu and returns focus to ⋯;** the card stays. The next Esc closes the card.
  - **Tab closes the menu and moves on from ⋯** (Shift+Tab back to Copy Link); it never traps focus.
- **Tooltips** on the two icon-only buttons show on pointer hover and on keyboard focus (`:focus-visible`), never when focus returns from the menu, and hide while the menu is open. Esc hides a visible tooltip first, without moving focus (1.4.13). They are visual only: the name comes from `aria-label`, so it is never read twice.
- **Esc peels one layer at a time:** tooltip, then menu, then card. Closing the dialog **returns focus to `view.dom` with the selection unchanged** (reading mode: to the anchor).
- **Not available focus:** the extension and base-ui both focus the first tabbable element by default, which here is ⋯. Set initial focus to the popup container on the desktop dialog (`focusPreviewFromKeyboard` path) and on the phone sheet (base-ui `initialFocus`).

#### ARIA

| Element | Role | Accessible name | State |
|---|---|---|---|
| Text link anchor | `link` | its text | `aria-haspopup="dialog"`, `aria-expanded` (true while the dialog is open); the state suffix from §4.6 via `aria-describedby` |
| Chip anchor | as §4.2a | label plus the hidden suffix (", document", ", document, in Trash", …) | `aria-haspopup="dialog"`, `aria-expanded` |
| Hover card | `group` | `aria-labelledby` the title (or the message) | buttons `tabindex="-1"` |
| Preview dialog | `dialog` | `aria-labelledby` the title (or the message) | `aria-modal="false"` (anchored, non-blocking); `aria-busy="true"` while loading |
| Footer | `group` | "Link actions" | — |
| Open, Go to Section | `button` | its label (the icon is `aria-hidden`) | — |
| Copy Link | `button` | `aria-label="Copy Link"` | tooltip is visual only, no `aria-describedby` |
| ⋯ | `button` | "More link actions" | `aria-haspopup="menu"`, `aria-expanded`, `aria-controls` the menu while open |
| ⋯ menu | `menu` / `menuitem` / `separator` | "More link actions" / the action | shadcn `DropdownMenu`; items' icons `aria-hidden` |
| Phone sheet | `dialog` | `aria-labelledby` the title | `aria-modal="true"`, background `inert`, focus contained, returned to the anchor on close; actions in a `group` "Link actions" |
| Live consent | `alertdialog` | "Write this title into the document?" | `aria-modal="true"`, focus on Cancel |

- **The open anchor gets its own treatment, not the focus ring.** While the dialog is open a chip uses the `--doc-chip-hover` fill and a text link a 2px underline, both from `aria-expanded="true"`. `--focus-ring` is reserved for the element that has focus, so two identical rings never show at once.
- **Separators** (`·`, the "›" glyph) and every icon are `aria-hidden`; the heading is read after a hidden ", ".
- **Targets:** footer controls are 28px tall with 6px gaps; Copy Link and ⋯ are 28×28 (WCAG 2.5.8 asks for 24); menu rows are 32px. Phone rows are 44px.

#### Phone

- A long-press on a chip or link opens the **same body** as a bottom sheet (`components/ui/sheet`): `--radius-xl` (10.08px) top corners, shadow-lg (the app's sheet token), 1px top border, a flat scrim (`oklch(0 0 0 / 0.2)` light, `/ 0.5` dark, **no blur**), no grip.
- Type steps up one size: title 16/24, meta 13/18, snippet 15/21, message 16/24. The title row's state icon is 18px with a 12px gap.
- **Every action is a 44px full-width row with its 18px icon and label** (16/24; icon `--muted-foreground`, 12px gap), so the title and every label share one 46px column. There is no ⋯ on the phone. Rows, in order: Open (or Go to Section), Copy Link, Open in New Tab, Restore | Turn into …, Use Current Title | Remove Link, with one inset hairline between groups. **Remove Link is last, after its hairline.** No per-row hairlines. Rings only on `:focus-visible`, so a touch never shows one.
- Initial focus: the first row; the sheet itself for Not available, whose only row is Remove Link.
- Bottom padding 20px plus `env(safe-area-inset-bottom)`.

#### Right to left

- The card follows the **document's** direction and mirrors: the state icon, text, meta and Open start at the right edge; Copy Link and ⋯ sit at the left, and the ⋯ menu opens aligned to ⋯. Labels stay in the interface language (see L5).
- **Directional icons mirror** (`ArrowUpRight`, `SquareArrowOutUpRight`); document, hash, copy, swap, refresh, undo, unlink and ⋯ icons do not.
- Every user string (title, heading, folders, snippet) is isolated; the title and heading share one isolate, so an English title in an RTL document reads "Q4 budget › Approval limits", and a Persian one reads with the mirrored "‹".

#### Narrow screens (320px)

- At a 320px viewport the card is `calc(100vw - 1rem)` = 304px wide and keeps 8px from each edge; the ⋯ menu stays inside the viewport. The footer never wraps: Open, Copy Link and ⋯ need about 130px. The prototype checks this in a 320px container.

#### Motion

- The extension's popover motion, unchanged: 120 ms ease-out, opacity 0 → 1 with a 2px shift. `prefers-reduced-motion: reduce`: no transition, the card appears at once. The ⋯ menu and the tooltip use the app's `DropdownMenu` and `Tooltip` motion.
- The loading bar is static. No shimmer, no scale, no spring.

#### Implementation (LK4)

- `components/document-editor/document-editor.scss`: map `--hl-shadow` to the shadow-md value (`0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)`) beside the existing `--hl-radius` mapping. Today the extension's 20px two-layer default would still draw. This is a CSS line for every hyperlink popover and no JavaScript; if the CSS ledger objects, scope it to `.hyperlink-hovercard` in the lazy links CSS instead.
- Draw the edge once: the shell's `--hl-border` (→ `--border`) or PopoverContent's `ring-1 ring-foreground/10`, never both.
- **Frames the extension owns.** `hovercard.render` and `openPreviewPopover` own the hover card and preview frames. LK4 first checks which of the ARIA table's frame attributes (`role`, `aria-labelledby`, `aria-modal`, `aria-busy`) 2.3.0 already sets or lets the host set, and upstreams the rest instead of patching the frame from the app.
- **⋯ inside the hover card.** The app's `DropdownMenu` portals its popup, and `.hyperlink-hovercard` clips with `overflow: hidden`, so the menu cannot be a DOM child of the frame. The extension's close grace must treat the open menu as part of the card (no close while the menu is open or the pointer is on it), or 1.4.13's "persistent" breaks. Upstream a hook for this if 2.3.0 has none; never add a second timer in the app.
- **Icons** come from `lib/icons.tsx`. `FileText`, `Copy`, `Ellipsis` (`MoreHorizontalIcon`), `SquareArrowOutUpRight` (`OpenInNewTabIcon`), `Undo2`, `ArrowRightLeft` and `RefreshCw` are already there; add `ArrowUpRight`, `Unlink`, `Hash`, `FileMinus` and `FileQuestionMark` (`FileQuestion`) if §4.2a's work has not.
- The card's JavaScript and CSS, and the extension's `hovercard.css`, live in the lazy links or library chunk. **0 B change to the editor chunk group** (size check), and opening the card makes **no network request**.

> **Built (LK4 part 1, `feat/lk4-link-hovercard`):** `lib/links/link-card.ts` (the one body and footer), `link-hovercard.ts` (the `hovercard` option: `shouldShow`, `fetchMetadata`, `render`, the Mod tracker), `link-preview.ts` (the dialog), `link-details.ts` (path, date and snippet from the snapshot, plus the host's optional `peek` for a closed document's snippet or heading), `link-edits.ts` (Remove Link and Use Current Title on the hovered link's range, one transaction each) and `link-card.css`. What 2.3.0 settled, and how:
> - **Frames.** The preview frame already is `role="dialog"`, `aria-label="Link preview"`, `tabindex=-1`, with no `aria-modal` (so non-modal); the card inside both frames is a `group` labelled by its title, with `aria-busy` while loading. `aria-labelledby` on the frame itself is left to an upstream option.
> - **⋯ is not a portalled `DropdownMenu`.** 2.3.0 closes the hover card on any pointer press or hover outside its frame and offers no hook, so the menu is a `role="menu"` child of the card (the frame's `overflow` is made visible for doc-link cards) with `DropdownMenu`'s geometry and keys. This keeps 1.4.13 "persistent" with no app timer and no upstream change.
> - **Mod pressed after the hover started:** `keepsHovercardOpen` keeps an open card on modifier keys but never starts one, so the next `pointermove` over an editable document link re-enters it (a synthetic `pointerout`/`pointerover` pair; the extension's own timers run).
> - **`--hl-shadow`** stays unmapped globally: the shadow-md, border and radius are scoped to `.hyperlink-hovercard:has(> .doc-link-card)` in the lazy CSS, so the editor chunk's CSS is unchanged.
> - **Deviations from this section (#237 review):** the two icon-only buttons' tooltips are the extension's `attachTooltip` (the same floating tooltip as the web link popovers), which places them above the button, not `components/ui/tooltip` below it; Esc does hide a showing tooltip first, then the menu, then the card. The card's lucide icons are copied into `lib/links/card-icons.ts` (the card is plain DOM), pinned to `lucide-react` by `lucide-drift.test.ts`.
> - **Focus:** every card action closes the card, and focus that was in it (⋯'s menu, a pressed button) goes back to the editor with the selection unchanged (`returningFocus`), never to `body`. An edit whose link was edited away while the card was open changes nothing and announces "That link is no longer in the document."
> - **Not built here:** the phone long-press sheet (phones M19), Turn into Chip or Link (smart chips), the Live and shared views (no Live documents yet), and wiring a production host (LK2: the desktop shell passes no `linkHost` yet). The heading of a closed document's heading link shows when the host's `peek` names it (Q10); without it the card shows the title and `docs.snippet`.

> **Built (LK4 part 3, `feat/lk4-link-sheet`):** the phone sheet: `lib/links/link-long-press.ts` and `components/links/link-sheet.tsx` (`components/ui/sheet`, its own lazy root; the card body from `renderLinkCardBody`, rows from `sheetGroups`). The trigger is the platform's long-press, the `contextmenu` a touch hold sends (Android); iOS sends none, so there a 500 ms hold within 10 px stands in. Once it fired, that touch's trailing events on the link are swallowed until the finger lifts, however long the hold (its `touchend`, on which 2.3.0 opens the preview, and its `contextmenu`), and its compatibility mouse events and click for 800 ms after the lift. Focus returns to the link while reading and to nothing while editing (focusing the editor on a phone raises the keyboard). The host passes it as `openSheet`. **Open with the owner:** the phones spec (§5.1, §5.2, PT-D4) keeps the native long-press menu and asks for no `preventDefault` on `contextmenu`; this section wants the sheet. **Turn into Chip / Turn into Link is not built:** it needs smart chips (`docChip`, §4.2a), which LK2 owns; `sheetGroups` and ⋯ leave a place for it in the edits group.

> **Built (LK4 part 5, `feat/lk4-closed-headings`):** Q10 as decided: a closed document's heading comes from `doc_headings`. `index.linkPeek` (`{ id, tocId }` → `{ snippet, heading }`, `engine/derive.ts` `linkPeek`, the `doc_headings_toc` index) is `RpcLibraryIndex.linkPeek`, which the production host will pass as `createLinkHost`'s `peek: (id, tocId) => index.linkPeek(id, tocId)` once LK2 wires it. `linkDetails` asks it only when the snapshot lacks the snippet or the link names a heading.

#### Acceptance criteria

**Anti-slop (design review fails the PR on any one):**
1. No gradients.
2. No glassmorphism, `backdrop-filter`, blur or frosted panels; the phone scrim is flat.
3. No purple or indigo accent; only the app's tokens (greys, `--link-text-color`, the approved `--doc-chip-*`). Remove Link is never red.
4. No emoji.
5. Icons only as type or state markers or action labels, max one per control, none decorative.
6. One subtle elevation token per surface (shadow-md on the card and menu, shadow-lg on the sheet); no coloured or stacked glow.
7. Radius matches the app: 7.2px card and menu, 5.76px buttons, rows and tooltip, 10.08px sheet top.
8. No filler or marketing copy, no "✨", no exclamation marks; every string is in §8 or this section.
9. Nothing centred: icons, Open's arrow and the snippet start on the 12px inset; the title, meta and Open's label share the 34px column.
10. No padding bloat: body 10/12/12px, footer 6px; a resolved hover card measures 149px tall at 320px wide.
11. No hero-card look: no banner, image well or nested boxes; the only icon in the body is the 16px state marker on the title line.
12. No status pills: In Trash is a word in weight 500.
13. No animated shimmer.
14. Typography carries the hierarchy: 14/20 500 title, 12/16 muted meta, 13/19 snippet, 12/16 500 actions.
15. Pro-tool density: at most three controls in a footer; compare GitHub and Linear hovercards and Quick Look.
16. Every pixel justified: each hairline separates a group, the footer padding holds the focus ring.

**Behaviour and tests:**
- A regression test (desktop and phone) asserts that `document.activeElement` is never Remove Link when a Not available card opens, by keyboard, click or long-press.
- Loading: Open is focusable and not `aria-disabled`; pressing it before the metadata arrives opens the target once it resolves; `aria-busy` clears when the metadata arrives.
- Hover: no card before the open delay; the card survives crossing the gap; it stays while the pointer is on its open ⋯ menu; it closes after leaving both; Esc closes it; focus never opens it.
- Mod-K and Alt+Enter focus Open; Tab reaches Copy Link, then ⋯; the menu opens with Enter, Space and ↓ (↑ on the last item), moves with ↑ ↓ Home End and wraps; Esc closes only the menu and focuses ⋯; Tab leaves it; Esc on the card returns focus to `view.dom` with the selection unchanged.
- The hover card and the dialog render the same footer (Open, Copy Link, ⋯) in every state; there is no second row.
- Live and shared views never render the snippet; shared and read-only views render ⋯ with only Open in New Tab, and no Restore, edit or remove items.
- **Design-review gate before merge:** in-app screenshots at 1440, 1100 and 820 px, light and dark, an RTL document and a CJK title, covering hover, dialog, the ⋯ menu open, sheet (a real long-press on a touch viewport) and every state above, checked against the prototype.

#### Amends on merge

These sections on `main` predate the approved #163 and #167 text. When this section is approved, update them to match (they are not edited here, to avoid a three-way conflict with those PRs):
- **§4.5 Card:** drop the "Library ›" root; the action list becomes the table above (Open in New Tab and Use Current Title in ⋯, per L2).
- **§4.6 and §8:** In Trash uses `FileMinus`, not `Trash2` (approved Q5). Deleted and Not in this library are one **Not available** state, `FileQuestion`, "This document isn't on this device. It may have been deleted." (approved Q4 (b)). The In Trash card shows "In Trash" in the meta line instead of "“Q4 budget” is in Trash." (L3), and Restore moves into ⋯ (L2).
- **§4.2a Visual and Keys:** the anchor's open state uses `aria-expanded` with the chip hover fill (text link: 2px underline) instead of the 2px `--focus-ring` outline, and anchors carry `aria-haspopup="dialog"` and `aria-expanded`.
- **§4.2a Card actions (L2):** this supersedes "the first group holds the ways to open: Open, Open in New Tab and Copy Link" and "a second group, editable only, holds Turn into Link and Remove Link" (the edit group visible in the dialog). The hover card and the dialog show Open, Copy Link and ⋯; Open in New Tab, Restore, Turn into …, Use Current Title and Remove Link live in ⋯; the phone sheet lists them all. §4.2a's card layout line (22rem, 18px icon, title 600, 30px actions) becomes this section's Anatomy.
- **§7 Hovercard bullet:** replace with the Keyboard and ARIA rules above.

#### Owner decisions

> **Approved by the owner, 2026-11-22: "approve".** L1–L6 are decided as each row's recommendation says.

| # | Decision | Recommendation |
|---|---|---|
| **L1** | Approve this card for links and chips | **Yes.** |
| **L2** | Where the secondary actions live | **Decided by the owner, 2026-11-22: secondary actions live in ⋯ on every surface (hover card, dialog); the sheet lists all.** The hover card and the dialog show only Open, Copy Link and ⋯. This supersedes §4.2a's "edit group visible in the dialog" line (see Amends on merge). ⌘⇧-click and middle click still open a new tab directly. |
| **L3** | In Trash as a meta-line word ("In Trash · Product · Edited 3 Nov") instead of the sentence "“Q4 budget” is in Trash." | **The meta line.** The title stays the title, and the state reads without a second headline. |
| **L4** | Hover timing | **300 ms open, 200 ms close, as an upstream option of the extension;** until it exists, the extension's 500 / 300 ms. Never a second timer in the app. |
| **L5** | Card direction in an RTL document with an English interface | **Mirror the card with the document,** labels in the interface language. The alternative, following the interface direction, puts the card's start edge away from the anchor. |
| **L6** | Snippet colour | **`--popover-foreground`** (accessibility review). The muted alternative reads quieter at about 4.7:1 on the light popover; choose it only if, at real size in the app, the snippet competes with the title. |


> **Proposed (2026-11-22), pending owner approval:**
> - **The hovercard is pointer-only.** Its keyboard equivalent is the Q7 preview popover (Mod-K on a focused link or with the caret in one), with the same actions as buttons. This replaces "from the keyboard: the existing focus-preview path" above.
> - **Card layout (prototype):** 20rem (`--hl-hovercard-width`); title with "› Heading"; the 2-line snippet; "… › Finance · Edited 12 Nov"; a footer with **Use Current Title** on the start side and Open, Open in New Tab and Copy Link as icon buttons on the end side. The card is a custom `render` with no native `tinydocy:` anchor inside it.
> - **State cards:** In Trash shows "“Q4 budget” is in Trash." with [Open] [Restore]; broken states show their §4.6 copy with [Remove Link] when editable; the newer-version state shows its copy only.
> - **Motion:** the package's 0.96 scale, 120 ms in and 80 ms out; none under reduced motion. Icon state swaps (for example after Restore) are instant.
> - **Heading source for a closed document** follows Q10: until the card can read the target's outline, it shows the title and `docs.snippet`.
> - **WCAG 1.4.13** tests (hoverable, persistent, dismissible) are LK4 exit criteria.

### 4.6 Broken and unresolved states

The `linkIcon` resolver (sync) decides the link's icon from the renderer's index snapshot, which Quick Open already holds. **Owner decisions Q4–Q7 (2026-11-22, final).** Icons are lucide, drawn in `currentColor` (the link's own colour); the state never rests on colour alone: links that don't open get a dashed underline, and their icon carries the label below, which prefixes the link's accessible name. **Following a link that doesn't open** (click in reading mode, ⌘-click while editing) **shows its preview card** under the link instead of only announcing; a follow with no link to anchor the card (keyboard) announces the copy.

| State | Icon (lucide, via `lib/icons.tsx`) | Style | Label (accessible name) | Preview / click copy |
|---|---|---|---|---|
| Resolves | `FileText` | normal link | — | the card in §4.5 |
| Heading here (`tinydocy:here#id`) | `Hash` (Q6) | normal link | — | the heading's text, "A section of this document" |
| Heading gone | `FileText` | normal | — | Opens at the top. Pill: "The section this link pointed to was removed." |
| In Trash | `FileMinus` (Q5: a trash can mid-sentence reads as a delete button) | normal | "In Trash" | "“Q4 budget” is in Trash." [Open] [Restore] |
| Not available: deleted, not in this library, or a collaborator's copy (Q4: one state) | `FileQuestion` | dashed underline | "Not available" | "This document isn't on this device. It may have been deleted." No title, no key shown (Q7). [Copy Link], and [Remove Link] when editable; [Remove Link] is never the default focus. |
| Invalid link (`tinydocy:` that doesn't parse and isn't a later form, §4.1) | `FileQuestion` | dashed underline | "Not a valid link" | "This link isn't valid." |
| Later form (a newer TinyDocy's `tinydocy:` form, §4.1) | `FileQuestion` | dashed underline | "Needs a newer version" | "This link needs a newer version of TinyDocy." The node is never modified. |

> **Proposed (2026-11-22), pending owner approval (Q4, Q5, Q6):**
>
> | State | Icon | Style | Preview / hovercard copy | Icon accessible name |
> |---|---|---|---|---|
> | Resolves | `FileText` | normal | the card in §4.5; the Q7 preview | hidden (`aria-hidden`) |
> | Section of this document (`here#`) *(new row)* | `Hash` (Q6) | normal | the heading name, "In this document" | hidden |
> | Heading gone | `FileText` | normal | opens at the top with the pill | hidden |
> | In Trash | `FileMinus` (Q5) | normal | "“Q4 budget” is in Trash." [Open] [Restore] | "In Trash" |
> | **Not available** *(replaces Deleted and Not in this library, Q4 (b))* | `FileQuestion` | dashed underline | "This links to a document that isn't in your library. It may have been deleted." No title, no key. [Remove Link] when editable. | "Not in your library" |
> | Unknown future form | `FileQuestion` | dashed | "This link needs a newer version of TinyDocy." | "Needs a newer version" |
>
> - **Icons are `currentColor`;** the state is never shown by colour alone. Size and gap match the package (a 1em icon, a 0.25em gap; `doc-links.css` sets no size or margin of its own), so the icon follows coloured and resized link text and sits inside a highlight. The one exception is the glue below: if it survives the WebKit and caret checks, it overrides the package's `display` and moves the gap onto the svg; otherwise the package box stays as it is.
> - **The dashed rule covers inner spans** (coloured or resized text inside the link), with `text-decoration-thickness: max(1px, 0.07em)` for broken states.
> - **The icon never wraps away from the first word.** Prototype probe (headless Chromium, 201 widths, LTR and RTL): with the package's `display: inline-block` icon, a line broke between the icon and the link's first word at 18–28% of widths; a word joiner alone or `nowrap` alone did not help. An **inline** icon span with `white-space: nowrap`, a **word joiner (U+2060) after the svg**, and the 0.25em gap on the svg (so it stays between icon and text when bidi reorders an English title inside right-to-left text) split at 0 of 402 widths. **LK1 must check before adopting it:** WebKit; the caret-movement test; and the real DOM. The probe tested one span level. If the extension wraps the resolver's node in its own inline-block `.hyperlink-icon`, that outer box is the atomic one and is the element that has to become inline.
> - **RTL:** test first. If the icon drifts, add `unicode-bidi: isolate` on the anchor (never `plaintext`), only if the caret-movement test still passes. The prototype has a switch for it.
> - **The resolver refreshes icons** from a debounced snapshot listener, only when a key is added or removed or `trashed` or `kind` changes. `refreshLinkIcons` sets and clears `role`, `aria-label` and `aria-hidden` with `data-link-state`.
> - If Q4 goes to (a), the two states keep their rows above (`FileX` "Deleted" and `FileQuestion` "Not in your library"), and P2.6 gains a `deleted_keys` table trimmed after 90 days.

### 4.7 Export

| Export | Document links become |
|---|---|
| **Export all** (desktop Export All…, web W7 zip) | Relative links to the exported file: `[Q4 budget](../Finance/Q4%20budget-1a2b3c.md#travel)`. The anchor is a GitHub-style slug of the target heading's text at export time, with `-1`, `-2` for duplicates. Targets not in the export (trashed) become plain text. |
| **Single document** (Markdown, HTML, PDF/print) and **Copy as Markdown** | The link text only. The target isn't in the file, and a `tinydocy:` URL means nothing outside the app. |
| **`.tinydoc`** (Send a copy, backups) | Unchanged hrefs. *(v7: importing a `.tinydoc` always assigns a new `link_key`, so the header needs no key.)* |
| **Backup mirror `.md`** | Unchanged `tinydocy:` hrefs. Mirror filenames change with titles, so relative links would go stale between mirror passes. The `.tinydoc` beside them is the real backup. |
| `tinydocy:here#id` | `#slug` in every Markdown and HTML export |
| **Sharing** (Live share, D-O8) | Links to documents that aren't shared become **plain text by default**: `stripPrivateDocLinks` removes the link mark (the text stays) in one Yjs transaction before the share. `here#` links, links to shared documents and web links stay. **[Keep Links]** in the consent window keeps them; collaborators then see them as Not available (§4.6). |

### 4.8 The public sandbox

- **No document links:** the sandbox has no library and no keys.
- **Links are https, http and mailto only.** The web editor's `isAllowedUri` (`isWebLink` in `document-editor-config.ts`) refuses every other scheme, `tinydocy:` included, because the sandbox's link host carries only `navigate` (below), never `isAllowedUri`. `LinkPolicyHyperlink` applies the same option where the extension skips it: a pasted `<a href>` with any other scheme keeps its text and loses the link, a command never writes one, and one that arrives through Yjs (a collaborator, an older document) renders with no `href`, so neither Mod-click, middle-click nor the browser's "Open link" can follow it. With a host (desktop, the web library), the host's `isAllowedUri` replaces this policy at all three points, and allows `tinydocy:` only when it parses (§4.6).
- `tinydocy:here#` heading links and the **In this document** section of ⌘K are cheap and need no index. They are **in v1 for the sandbox too, if** LK1's pass-through measures within its 60 B gz ledger line, and the sandbox's policy then allows `tinydocy:here#` (it allows no `tinydocy:` link today). Otherwise they are later. Flagged in §12.

- **Links to sandbox documents (`?doc=`, as built 2026-12-06).** `<origin>/?doc=<documentId>#<headingId>` names a sandbox tab and a heading in it (the showcase seed writes them). They are ordinary https links in the document; the shell reads them (`lib/sandbox-doc-link.ts`, `useSandboxDocLinks` in `components/editor-app/editor-app.tsx`):
  - **What counts:** an absolute URL on the sandbox's own origin with no userinfo, path `/`, exactly one `doc` value that passes the app's id rules (`playground`, or `isValidUserDocumentId`: at most 64 characters, no reserved names). Only `doc` and the fragment are read; a fragment that isn't `[A-Za-z0-9_-]{1,64}` is dropped and the document opens at its top. Nothing from the URL is rendered.
  - **On load:** once the shared tab list has synced, a listed id becomes the active tab exactly as a tab click makes it (persisted, nothing announced, focus not moved), then `history.replaceState` removes `doc` and the fragment and keeps the rest of the URL, so a reload doesn't force the tab again. An id that isn't listed (closed, deleted, malformed, another site's) is ignored and stripped the same way. A URL never creates, reopens or restores a document.
  - **The heading:** after the tab's editor has synced with the server (or after 10 s, from the device copy), `goToHeading(editor, id, "start")`: unfolds it, caret at the end of the heading, scrolled to the top a frame later. `goToHeading` reaches the shell as a re-export of the editor's own lazy module, so the shell imports no editor code. A heading that isn't there leaves the document at its top. The editor is editable from the device copy before that sync, so the reader's first input while the jump waits (pointer, key, wheel, touch) drops it, as does another tab.
  - **The link wins over the Continue chip:** a document opened at a heading this way gets no "Continue where you left off" offer for that visit. The shell marks it on `<html data-doc-link-landing="<id>">` (`DOC_LINK_LANDING_KEY` in `lib/constants.ts`) in the commit that shows the tab, and clears it on another tab; the chip, which imports no editor-chunk code, reads the attribute before it decides.
  - **Followed in a document:** the sandbox passes a link host with `navigate` only. A click on a `?doc=` link opens its preview card, in reading mode too (the sandbox configures the card, so the extension never opens a link on a plain click); following the card's link switches tabs in place by the same rules: no load, no new browser tab. Mod-click, middle-click and every other link keep the Hyperlink default (`window.open(href, "_blank", "noopener,noreferrer")`), and a new browser tab then honours the link on load.

### 4.9 Import contract and "Link imported notes" (LK5)

**v7 change (staff integration review).** IM1 no longer rewrites links during import. It keeps `[[wikilinks]]` and `[t](Other.md)` as **literal text** and stores each imported file's **relative path** (and source app) in `import_sources(doc_id, relative_path, source_app)` (onboarding design §4.2–§4.3). **LK5** adds a one-time **"Link imported notes"** action, offered on the import report (onboarding §5.2), which applies the table below as a **forward edit outside undo**.

1. **What it reads.** The file map comes from `import_sources` for that import's documents (relative path → `link_key`; basename, case-insensitive → `link_key`). Every target already has a `link_key`, minted at insert (v8, S16).
2. **How it writes.** The rewrite is a pure function in `lib/links/import-links.ts`. It runs in the renderer, one document at a time, never on a document open in another window (architecture D-A3), and never on templates.
3. **Resolution table:**

| Source | Becomes |
|---|---|
| `[[Note]]`, `[[Folder/Note]]` | Link to that document. The text is "Note". Ambiguous basenames go to the shortest path, as Obsidian resolves them. |
| `[[Note\|Alias]]` | Link with the text "Alias" |
| `[[Note#Heading]]`, `[[Note#H1#H2]]` | Heading link. The heading is found by text in the target, case- and accent-insensitive, **after** the target's headings get their `data-toc-id`s (the importer assigns UUIDs, the same as the plugin). If it isn't found: a document link. |
| `[[#Heading]]` | `tinydocy:here#<id>` |
| `[[Note#^block]]` | Document link. Block ids are dropped, and the summary counts them. |
| `![[Note]]` (embed) | A document link on its own line. The summary says "Embedded notes became links." |
| `![[image.png]]` | Image import through the asset store (import design) |
| `[text](Other%20note.md)`, `[text](./Other.md#heading)` (Markdown links, Notion and Bear exports) | Same resolution by relative path |
| A target not in the import | **Kept as literal text** `[[Note]]`, never as a broken link. Counted in the result sheet with the shared string (onboarding §5.2): "12 point to notes that weren't imported. They stay as text." |

4. **Re-importing** the same files creates new documents with new keys; running "Link imported notes" on the new folder links within that import only.
5. **Escape rule:** wikilinks inside code spans and code blocks are never rewritten.

---

## 5. Backlinks: Linked from

**Index (v7: kept for links, not for search).** D24 removes the text pass and `search.sqlite` that used to feed this. D25 keeps backlinks in v1 (D30 lists them sixth to cut), so the minimum they need stays:
- **A links-only pass** (`lib/links/extract-links.ts`, renderer). It walks the open document's `XmlText.toDelta()` for `hyperlink` attributes whose href parses as a document link (§4.1), and emits `{ srcTocId, key, tocId, text, context }` (context: up to 160 characters of the surrounding paragraph). It reads no other text and builds no search index. It runs on idle (2 s after the last change), on blur, hide and close, and is skipped when its hash is unchanged.
- **A derived `links` table** (desktop) or `links` store (web, indexed `by_target`), **outside any search index**. It is replaced per source document on each put. `here#` links are not stored. On desktop it is written through a `links.put` IPC on the worker's low lane.
- **Not decided in v7:** where the table is created. It isn't in the P2.6/W2 amendment (`link_key`, `kind`, `import_sources`), so LK4 adds it through the migration hook unless the owner folds it into P2.6.
- **No background backfill.** A link only comes into being in an open document (typed, pasted or added by LK5, which writes rows as it links). **Known gap:** documents that arrive with links already inside them (a `.tinydoc` import, a backup restore) have no rows until they are next opened, so Linked from can miss them until then.

> **Proposed (2026-11-22), pending owner approval (Q9):**
> - **Rows:** `{srcDocId, ordinal, srcTocId, key, tocId, text ≤ 200, context ≤ 160}`. `text` is capped at about 200 characters with an ellipsis. Links with the same href in one run merge (pinned by a test). `docs.links_hash` NULL means never scanned.
> - **`context` is a local-only exception to D24:** it never leaves the device and is never searched.
> - **Where the table lives:** created in the **P2.6 amendment** with `link_key`, `kind` and `import_sources` (cheaper there than an LK4 migration).
> - **The pass is skipped** when no Y.Doc transaction since the last run touched a `hyperlink` attribute (a dirty flag), and its budget is under 8 ms blocking at 500 headings / 2 MiB.
> - **Layout (LK4, prototype):** the section after the last block, inside the page card; the toggle is `button[aria-expanded]` inside the `h2`, in the normal Tab order; expanded rows are links: the source title in bold, "› Heading", then up to two lines of `context` with the link text bold. Expanding is instant (no animation).
> - **Freshness across windows:** `BroadcastChannel('tinydocy-links')`. Duplicate copies the source's `links` rows.

> **Built (LK4 part 2, `feat/lk4-linked-from`):** `components/library/linked-from.tsx` (shared), placed by the desktop shell inside the page card after the last block through a portal into `.document-editor-content` (`components/desktop/desktop-linked-from.tsx`; the scroll-past-end space moves below the section), so the editor chunk is unchanged. **Rows are grouped by source section** (one row per source document and heading, owner decision 3 in #248), the link text bold in the context; a link under the title shows no "› Heading". Reads go through the `BacklinkSource` port (`lib/platform/backlinks.ts`): `index.linkedFrom` on desktop answers `{ rows, documents, capped }`. The engine excludes links from the target to itself, picks at most 2,000 rows in `links_target` order (the `LIMIT` stops the index walk; only kept rows get their title, heading and recency sort, about 5–6 ms at 10,000 sources whatever the links per source), and counts distinct sources exactly; the count walks every matching link (about 9 ms at 50,000), so it runs only when the rows were capped. Past the cap the list says "Showing 2,000 of the links." Freshness is the index's change feed (a `derive.put` changes its source document), throttled: reads at least 1 s apart and at most 1 s after a change, so a derive drain (one fan-out a second) neither re-reads constantly nor starves the list. **Not built here:** Links to This Document (⋯ and the palette), the ⋯ status popover row, and the web library's `links` store reader (W-series).

**Query:**
```sql
SELECT src_doc_id, src_toc_id, text, context FROM links WHERE target_key = ?
  AND src not trashed, ordered by src opened_at DESC
```
Grouped by source document. The `here#` count is excluded.

**Where it shows.**
- A **Linked from** section **after the last block**, outside the contenteditable, inside the page card's width.
  - It is collapsed by default to one row: "Linked from 3 documents ▸".
  - Expanded, it lists each source: the title, the heading of the linking section, and the `context` with the link text bold.
  - **Enter** opens the source at that section (`goToHeading`).
  - It is hidden when the count is 0.
- **Links to This Document** in ⋯ and in the palette scrolls to the section, expands it and focuses its first item.
- **The document's ⋯ status popover** (word count, E3) gains "Linked from 3 documents" as a link to the section.
- **Not in the toolbar or chip.** Not a sidebar pane (the outline already uses the margin).

> **Built (LK4 part 4, `feat/lk4-links-to-this`):** `document.linksToThis` "Links to This Document" in the action registry (⋯ › Document, the palette, the phone Aa sheet), offered in library hosts only (the action and its body are left out of the web build by inline `NEXT_PUBLIC_APP_TARGET` checks) and unavailable, "No other document links here.", until the section is on the page. It and the word count's "Linked from N documents" row (the status popover, E3) send one window event, `REVEAL_LINKED_FROM` (`lib/linked-from-events.ts`, outside `lib/links` so the editor's graph may load it); the section expands, scrolls to the top (`scroll-margin-top` clears the toolbar) and focuses its first row. The word count reads the count from the section's `data-count`, so it imports nothing of the library.

**Freshness:** re-queried on open, and on `links` change events for this key, debounced to 1 s. A new link in another open window appears within about 3 s of that window going idle.

**Unlinked mentions (later, not v1).** They need body-text search, which D24 takes out of v1 (later, not planned). The **Link** action, also, must open and edit another document through its own window (the worker can't write). That is a flow worth its own design. Logseq users also ask for filters and a "link all" action.

**Graph view: recommended against, and not on the roadmap.**
- TinyDocy documents are long, structured pages, not atomic notes. A graph of a few hundred long documents is mostly a hairball that answers no question the Linked from list doesn't.
- A canvas graph can't be used from the keyboard or a screen reader without a parallel list. Linked from already is that list.
- A force layout at 10,000 nodes costs real CPU, and a large dependency, in a chunk budget that is already tight.
- Revisit as a **local graph** (one hop) only if testers ask after v1.

---

## 6. Desktop and web parity

| Part | Desktop | Web library | Sandbox |
|---|---|---|---|
| Normalizer, metadata query compiler, link parser, links-only pass | shared `lib/search/*`, `lib/links/*` | same | — |
| Search source | the renderer's index snapshot; `index.searchTitles` above 5,000 documents | the in-memory library index | tab titles only, as today |
| Backlinks index | derived `links` table | `links` store (writer tab only, W-D3) | none |
| Quick Open over titles, tags, folders and properties; list filter | yes | yes | no (titles of tabs only, as today) |
| Document links, hovercard, Linked from | yes | yes | no |
| `here#` heading links | yes | yes | if LK1's ledger line allows (§4.8) |

---

## 7. Accessibility

- **Quick Open.**
  - cmdk listbox, as UX §4.3. A row matched by a tag or folder has the accessible name "Q4 budget, tagged finance" or "Q4 budget, in Work › Q4".
  - Matches use `<mark>` plus bold, never colour alone (UX §8.5).
  - When results settle, a polite live region says "5 documents". It is not announced per keystroke.
  - Operator chips are buttons with `aria-haspopup="listbox"` (organize review §739). *(As built in SR1: each chip is a list item with a "Remove filter tag:finance" button, the list filter's tag chip pattern; changing a chip in place, which `aria-haspopup` would announce, is not built. Pending owner decision.)*
  - Titles are `<bdi dir="auto">`.
- **Document links in the editor.**
  - For a link that opens (resolves, `here#`) the icon has `aria-hidden`. For the other states it is `role="img"` with the §4.6 label ("In Trash", "Not available", "Not a valid link", "Needs a newer version") as its `aria-label`, so the state starts the link's accessible name and a screen reader says more than "link".
  - The dashed underline covers the colour-blind case.
- **Hovercard:** reachable with the extension's keyboard focus path. Esc closes it and returns focus. Actions are buttons.
- **Linked from:**
  - a `<section aria-labelledby>` with an `h2` "Linked from", outside the editor's tab order but reachable through **Links to This Document**, and through F6 cycling (UX §8.2) as its own region when expanded
  - The expanded state is announced.
- **`[[` picker:** the same combobox pattern as the "/" menu: `aria-activedescendant` on `view.dom`, never `aria-expanded` on the textbox (AGENTS.md).
- **Reduced motion:** no animation on result insertion. Hovercard fades follow the extension's existing reduced-motion handling.

> **Proposed (2026-11-22), pending owner approval:**
> - **Document links in the editor** *(replaces the icon bullet above)*: broken and In Trash icons are `role=img` with an `aria-label` ("In Trash", "Not in your library", "Needs a newer version"), so the state prefixes the link's accessible name ("In Trash Hiring plan"). Resolved and `here#` icons stay `aria-hidden`. The `aria-describedby` decorator is dropped.
> - **Hovercard** *(replaces the hovercard bullet)*: pointer-only. The keyboard equivalent is the preview dialog (Mod-K), with the same actions as buttons. Esc returns the caret to the link (editing) or focus to it (reading).
> - **Linked from** *(amends its bullet)*: an F6 region whenever it is rendered (collapsed or expanded), and its toggle is in the normal Tab order.
> - **Roles:**
>
> | Element | Role |
> |---|---|
> | A document link | `a[href]` (with the state icon's `role=img` inside when not resolving) |
> | Preview popover | `dialog`, labelled "Link to Q4 budget"; its actions are `button`s |
> | Hovercard actions | `button` |
> | Linked from section | `region` labelled by its `h2` |
> | Linked from toggle | `button[aria-expanded]` |
> | Linked from row | link |
> | ⌘K picker | `combobox` input with `aria-activedescendant`; rows `option` in a `listbox` |
> | After a follow | one polite live-region message |
>
> - **Contrast:** the icon and link text reach at least 4.5:1 on every highlight colour in light and dark; LK1's visual matrix asserts it.

---

## 8. States and copy

| State | Where | Copy | Actions |
|---|---|---|---|
| Quick Open, match in a tag or folder | Quick Open row | Title, then the matching tag or folder path with the match bold | Enter opens |
| Quick Open, nothing matches | Quick Open | Create “q4 plan draft” · Search looks at titles, tags and folders, not inside documents. | Enter creates |
| Only filters | Quick Open, list filter | (Lists matching documents, sorted by Modified) | — |
| List filter, no results | List | No documents match “budget q4”. | [Clear Filter] |
| Result in Trash | Result row | In Trash (in the path column) | Opens read-only with the Trash banner |
| Link inserted, first time | Pill | Link text is part of the document. If you share it, people see the text but can't open your documents. | [OK] |
| Linking a document to itself (whole document) | ⌘K picker | (This document isn't listed. Its headings are under In this document.) | — |
| Heading gone | Pill after opening | The section this link pointed to was removed. | — |
| Target in Trash | Hovercard | “Q4 budget” is in Trash. | [Open] [Restore] |
| Not available (deleted or not on this device, Q4) | Preview card, also on follow | This document isn't on this device. It may have been deleted. | [Copy Link] [Remove Link] (editable only, never the default focus) |
| Invalid link | Preview card, also on follow | This link isn't valid. | [Copy Link] [Remove Link] (editable only) |
| Later link form | Preview card, also on follow | This link needs a newer version of TinyDocy. | [Copy Link] [Remove Link] (editable only) |
| Link text differs from the title | Hovercard action | Use Current Title | Replaces the text with the current title, one undo step |
| Share consent with links | Consent window (P4.4) | 3 links to your other documents will become plain text. (1 link …) | [Keep Links] |
| Linked from, collapsed | End of document | Linked from 3 documents | Click or Enter expands |
| Linked from, expanded | End of document | **Board notes** › Decisions: …see the **Q4 budget** for travel… | Enter opens at that section |
| Import, links kept as text | Import report (onboarding §5.2, shared string) | 52 links between notes were kept as text, like [[Project]]. | [Link Imported Notes] |
| After Link Imported Notes | Sheet (onboarding §5.2, shared strings) | **Linked 40 of 52 links between notes.** 12 point to notes that weren't imported. They stay as text. *(if any)* 4 links to blocks now point to their notes. *(if any)* Embedded notes became links. | [OK] |

> **Proposed (2026-11-22), pending owner approval (Q4, Q7, Q10):** the "Target deleted" and "Not in your library" rows merge into one, and four rows are added. All strings live in the one central copy table that `consent.ts` and the link chunk read.
>
> | State | Where | Copy | Actions |
> |---|---|---|---|
> | Not available *(replaces Target deleted and Not in your library)* | Preview, hovercard | This links to a document that isn't in your library. It may have been deleted. | [Remove Link] (editable only) |
> | Resolving link, preview | Preview popover (click while editing, Mod-K) | **Q4 budget** › Travel · … › Finance · Edited 12 Nov | [Open] [Copy Link] [Remove Link] |
> | After a follow | Live region | Opened Q4 budget, at Travel. | — |
> | After a `here#` follow *(prototype addition, not from the review)* | Live region | At Budget assumptions. | — |
> | Closed document, heading step | ⌘K picker | Loading headings… | — |

---

## 9. Testing

**Unit** (`bun test`)
- **normalize:**
  - a fixture table per script: Latin (NFC and NFD), Persian with ZWNJ and Arabic yeh/kaf, pointed Arabic, Hebrew with niqqud, Persian and Arabic-Indic digits, Chinese and Japanese titles (substring match), emoji, mixed RTL and LTR
  - Idempotence: `normalize(normalize(x)) === normalize(x)`.
- **query compiler:**
  - the operator table in §3.3
  - The **property test** (50,000 runs): never throws, and never matches a template.
- **links-only pass:**
  - Yjs fixtures (no links, links with and without heading ids, `here#`, links in tables and lists, malformed hrefs ignored) → expected rows
  - it reads only `hyperlink` attributes and their paragraph context, never other text (asserted on the output shape)
- **doc-link parser:** accepts the 3 forms; refuses uppercase, wrong length, `tinydocy://local/…`, `javascript:` and extra segments.
- **import-links:** every row of §4.9's table, ambiguous basenames, code-span escape, templates skipped.

**Worker contract suite** (the P2.6 runner, `node:sqlite`)
- `index.searchTitles` over titles, tags and folder names; Trash scope; `kind='template'` excluded; ties go to `opened_at`
- `links.put`: put, replace, skip on the same hash, purge with the source document, Trash scope

**Playwright**
- **`electron` and `local` projects:**
  1. Quick Open finds a document by an accented title, by a Persian title typed with Arabic letters, by Persian digits, by a tag and by a folder name.
  2. Run each operator (`tag:`, `in:`, `in:trash`, `is:live` on the Live milestone).
  3. ⌘F in a list filters the list; ⌘F in the editor opens Find.
  4. A template never appears in Quick Open, the list filter or the ⌘K picker.
- **Links:**
  - insert via ⌘K, follow, Back
  - rename the target: the text is unchanged and the hovercard shows the new title, and Use Current Title works
  - trash, restore, purge → each state's icon and copy
  - heading deleted → pill
  - `here#` survives Duplicate; Duplicate gets a new `link_key`
  - import a fixture vault, then Link Imported Notes: the counts match the §8 strings
- **Linked from:** appears and updates across two windows.
- **Web library (`chromium`, `webkit`):** two tabs; only the writer tab writes `links` rows (asserted through an IDB spy).
- **Privacy:**
  - A seeded title and body never appear in network requests, logs or diagnostics. Search queries never appear either.
  - **Link test:**
    1. Link A to B with ⌘K, which inserts B's title as link text.
    2. Rename B to a new seeded title.
    3. Share A.
  - Assert on the server's stored Y.Doc:
    - B's `id`, `lineage` and any share id appear nowhere.
    - B's **new** title appears nowhere.
    - The only trace of B is its random `link_key` and the link text the author inserted.
- **`perf` project:** typing latency within 5% of `main` while the links-only pass runs on a document with 1,000 links.
- **Nightly:** a 10,000-document fixture measuring the §3.5 table.

**Design review:** Quick Open's tag and folder rows and operator chips, the list filter, the ⌘K Documents section, the hovercard, broken links and Linked from. Screenshots at 1440, 1100 and 820 px, light and dark, plus an RTL document and a CJK title.

---

## 10. PRs

Numbering avoids P*, W*, A*, U*, S-A*, F*: **SR** for search and **LK** for links. Effort is agent-days of implementation plus review rounds, as in the other designs. **v7:** D24 reduces search to one PR (SR1; the earlier SR2–SR4, the desktop FTS index, the full-text UI and the web text index, are removed), and the links-only pass and `links` table move into LK1 and LK4.

| # | PR | Lens | Depends on | Effort | Exit criteria | Release |
|---|---|---|---|---|---|---|
| **SR1** | **Metadata search:** `normalize` (§3.2), the operator compiler (§3.3), matching over titles, tags, folder names and properties in Quick Open and the list filter (⌘F in a list), `index.searchTitles` widened to tags and folders, operator chips, the §8 search states, a11y. **Design review.** | SE + UX | P2.7a, P2.7b | S: 1.5 days, 2 rounds | Every unit table passes. The property test runs 50,000 cases. The §3.5 targets hold at 1,000 and 10,000 documents. The keyboard checklist passes. | v1 |
| **LK1** | **Document links core:** `doc-link` parser, `linkHost` pass-through (60 B gz ledger line, D23), `isAllowedUri`/`navigate`/`linkIcon`/`popovers` (no `protocols`, §4.1), resolver from the index snapshot, `goToHeading` jumps, the §4.6 states, the links-only pass (`extract-links.ts`), the consent-window line hook for P4.4 and `stripPrivateDocLinks` (D-O8) | SE + DE | P2.6 (`link_key`), P2.7a | S–M: 3.5 days, 2 rounds | Links follow, Back works, each broken state renders. The chunk script shows the editor delta within the 60 B line. `tinydocy:` never reaches `openExternal`. | v1 |
| **LK2** | **Inserting links and smart chips:** the ⌘K Documents and In this document sections, the heading step (closed-document source per §4.2, open), Copy Link to Document and Copy Link to Heading, the "/" item, the first-time hint. *(Approved 2026-11-22, §4.2a):* the `docChip` node through `linkHost.extensions`, the node view and its registry, the card trigger, conversion both ways, chip paste, the "Insert as" control, `NEXT_PUBLIC_DOC_CHIPS`. **Design review.** | UX + DE | LK1 (#154) merged first and LK2 based on the resulting `main`, SR1 (matcher), #146 for the export mapping | M–L: about 5.5 days, 3 rounds *(was M: 3 days, 2 rounds)* | Insert from ⌘K and from paste, one undo step each. Keyboard-only flow passes. Templates never listed. Every §4.2a state has its name and aria snapshot. The editor-chunk delta is measured on `main` and the branch and fits LK1's 60 B line, or that line is amended by the measured amount. The sandbox Hocus refuses `docChip`. | v1 |
| **LK3** | **`[[` trigger** folded into `slash-trigger`. Measures `slash-trigger` on `main` first. | DE | LK2 | S: 2 days, 2 rounds | Eager cost within the 120 B gz ledger line. Never fires in code or the title. IME-safe. **Cut first** (D23, D30). | v1 unless cut |
| **LK4** | **Hovercard and Linked from:** the `links` table (migration hook, §5) and web store, `links.put` IPC, hovercard config and the card, Use Current Title, the Linked from section, Links to This Document, the ⋯ popover row. **Design review.** | UX + DE + SE | LK1 | M: 3.5–4.5 days, 2 rounds | The card opens with no network request (asserted). Linked from updates across windows. a11y checks pass. Hover preview is fourth and backlinks sixth in D30. | v1 unless cut |
| **LK5** | **Export of links and "Link imported notes":** Export all relative links and slugs, single-export plain text, `link_key` in `library.json` (never NULL: minted at insert, S16; kept only by a backup-zip or `library.json` restore, S8c), `lib/links/import-links.ts`, the one-time Link Imported Notes forward edit over `import_sources` (§4.9) | DE | P2.8, W7 (web Export all), LK1, IM1 | S–M: 3 days, 2 rounds | Round trip desktop → Export all → web keeps every link resolving. The Obsidian fixture vault links with the §8 counts. | v1 unless cut |

- **Totals:** about **16.5–17.5 agent-days** (was about 30; the owner's D24 estimate is about 15 less), 3 design reviews (SR1, LK2, LK4, plus LK3 if it ships), and no server work. *(Proposed 2026-11-22: smart chips, §4.2a, would add about 2.5 days and a round to LK2, for about 19–20 agent-days. LK3 is unchanged.)*
- **Placement:** SR1 with or after P2.7b; the LK PRs after P2.7a/b and P2.11, in parallel with Phase 4. Nothing here blocks Gate 2 or Gate 3. **Everything above must land before Gate 5**, unless D30 cuts it.
- **Seam, already in the plan (v7 schema amendment):** `docs.link_key` in **P2.6** and the W2 `docs` store, next to `lineage`. It stays even if links are cut.
- **Build status (2026-11-30):** LK2 ships in two stacked PRs. **Part 1** (`feat/lk2-doc-link-picker`): the ⌘K Documents and In this document sections, the ⇥ heading step (closed documents from `doc_headings` through `index.docHeadings`, Q10 as superseded), the production link host in the desktop window with Back (Q8), Copy Link to Document, `here#` → `doc/<key>#` on copy, and the first-time hint. **Part 2** (`feat/lk2-smart-chips`): the §4.2a chips. Still open after both: Copy Link to Heading (the outline has no context menu yet), the "/" item (`insert.docLink`, the bubble session's registry entry), and the web library host (W-series).
- **LK3 status (2026-12-01, `feat/lk3-wikilink-trigger`):** built, measured at 140 B gz against its 120 B line, the 20 B over added to the ledger (owner rule: bytes don't block features). `slash-trigger.ts` alone: 854 B on `main`, 983 B with LK3. **The "`slash-trigger` + `SlashMenuHost` under 1,000 B gz" rule is already broken on `main`** (1,251 B, measured in #268's review; 1,346 B with LK3), so it no longer works as a gate. **Proposed amendment:** replace it with a ledger line for the pair, measured in each PR that touches either file, like every other eager line. The menu is the link host's lazy chunk (`lib/links/link-trigger.ts`). A `/` inside a `[[` query closes it and opens the "/" menu when it may (one rule for both triggers), so Obsidian-style `[[Folder/Note` paths aren't searched; titles are.
- **LK5 status (2026-11-30, `feat/lk5-link-export-import`):** built and tested: single-document export drops document links (`prepareForMarkdown`), Export all's rewrite (`lib/links/export-links.ts`), the §4.9 rewrite (`lib/links/import-links.ts`) and its Y.Doc runner (`lib/links/link-imported-notes.ts`) over an Obsidian fixture vault (`tests/fixtures/obsidian-vault/`, 9 of 12 linked). `link_key` rides in `library.json` because no LJ1 exclusion list names it (pinned by a test). **Waiting:** Export all (P2.9b on desktop, W7 on the web) must call `relinkForExportAll`; IM1's folder import and report sheet must offer [Link Imported Notes] and write `import_sources` relative paths; the current single-file importer promotes `Other.md` to `https://Other.md`, which IM1 must not do. The desktop → Export all → web round trip waits for W7.
- **Smart chips status (2026-12-01):** three stacked PRs. **Chips 1** (`feat/lk2-doc-chips`): the node (`lib/links/doc-chip-node.ts`), the host's node view, states, card, title guard and CSS (`lib/links/doc-chip.ts`, `doc-links.css`), the headless schema, the links pass, share consent and import guard, and a host schema snapshot. **Chips 2:** inserting (Insert as, paste, conversion, announcements) behind `NEXT_PUBLIC_DOC_CHIPS`, with C8's `DOC_SCHEMA` step. **Chips 3** (`feat/lk2-chip-colour`): the C10 colour preference: the `chipColor` slot, the boot script's `data-chip-color`, the six colours' tokens and contrast tests, and Settings › Page on desktop (the ⋯ entry waits for the web library, the only other place chips exist). Decided while building: `CLIENT_SCHEMA` 3 is already sent by bundles without chips, so the share floor that admits chips (P4.2 (d)) must be 4, not 3.
- **Cut order:** the plan's D30 order: **LK3** first, then (after IM3 and the L2 sweep) **LK4's hover preview**, then (after TM1) **backlinks** (LK4's Linked from), then **links** (LK1, LK2, LK5), keeping the `link_key` seam.

> **Proposed (2026-11-22), pending owner approval (Q8):**
> - **LK1** adds to its exit criteria: the editor-chunk delta measured before and after on the same base and recorded in `scripts/check-editor-chunk-size.ts` and the commit; a `tinydocy:` mark from Yjs, paste or with no host present is never opened (`window.open` spy); `tinydocy` registers once across two editors and a remount, and typing `tinydocy:…` never autolinks; the gesture table (click, ⌘-click, ⌘⇧-click, middle click, Enter, Alt+Enter, ⌘⇧Enter, read-only and editing) makes no `tinydocy:` request or frame navigation; two create/dispose cycles leave no window listeners; the visual matrix (states × paragraph, heading, list, table, styled text × light and dark, plus Persian in a left-to-right document and English in a right-to-left one) with screenshots for the design review.
> - **LK2 owns the production host** (web library and desktop shell). Its exit criteria gain: Back restores the caret or focuses the link; focus after a follow is never `body` and never under the sticky toolbar; one arrival announcement; Copy Link to Heading is disabled on empty headings and reads the id from Yjs (two-client id-stability test); `here#` links become `doc/<key>#` when copied out of their document.
> - **Byte plan:** inside LK1's 60 B line, only the `linkHost` prop and the `...linkHost` spread. `popovers` in the host and LK4's `hovercard` ride the same spread (0 B in the editor chunk) — but the spread is shallow, so the host passes all three popovers. If importing the package popovers into the host chunk splits the editor group (about +1.6 KB), the fallback is `previewHyperlink: linkHost?.wrapPreview?.(previewHyperlinkPopover) ?? previewHyperlinkPopover` (about 20 B) inside the 60 B line. If neither fits, LK2's host wiring is blocked; LK1 still merges, since it has no production host.

---

## 11. Owner questions

| # | Question | Options | Recommendation | Blocks |
|---|---|---|---|---|
| **Q1** | **Full-text search in v1** (amends D-A8) | (a) v1, landing after Gate 3, cuttable per §10. (b) Keep titles only for v1. | *(Recommended (a).)* **Answered by D24:** neither as written. v1 searches titles, tags, folder names and document properties, never body text. Full-text search is later, not planned. | — |
| **Q2** | **Links between documents in v1** | (a) v1: LK1, LK2, LK4, LK5, with LK3 only if within budget. (b) Later: ship only the `link_key` seam. | *(Recommended (a).)* **Answered by D25: (a)**, LK1–LK5 as designed, LK3 first to cut. | — |
| **Q3** | **Should links resolve for collaborators who hold the same document?** | (a) Never in v1: an opaque per-library `link_key`. (b) By `lineage`, so a collaborator who also joined the target sees it resolve. | **(a).** (b) puts an id the server already stores (`shares.lineage`) into shared content, letting the server join "A links to B". It also resolves differently for each reader, which is hard to explain. (a) can grow into (b) later through an explicit "link target" record attached at share time. **Still Call (v7): (a), as recommended; the owner can reverse it. | LK1 (key format) |
| **Q4** *(proposed 2026-11-22)* | **Deleted vs Not in your library** after a purge | (a) A `deleted_keys` table in the P2.6 amendment, trimmed after 90 days; two states. (b) One **Not available** state, `FileQuestion`, merged copy. | **(b).** Both states offer the same action, (b) needs no schema and leaks nothing. | LK1 (§4.6, §8) |
| **Q5** *(proposed)* | **In Trash glyph in running text** | (a) `FileMinus`. (b) `Trash2`. | **(a).** Keeps the file shape for every state; `Trash2` mid-sentence reads as a delete button. Confirm on the screenshots. | LK1 |
| **Q6** *(proposed)* | **`here#` icon** | (a) `Hash`. (b) `FileText`, shared with links to other documents. | **(a).** | LK1 |
| **Q7** *(proposed)* | **Preview for a document link** (plain click or Mod-K while editing) | (a) A document preview: title, "› Heading", path, [Open] [Copy Link] [Remove Link]; never the href or key; no Edit. (b) The stock popover, which shows `tinydocy:doc/<key>`. | **(a).** | LK1 (host `popovers`; bytes per §10) |
| **Q8** *(proposed)* | **Which PR wires the production link host** | (a) LK2 (web library and desktop shell), with Back, focus and announcement end-to-end tests as its exit criteria. (b) A separate PR. | **(a).** | LK2 |
| **Q9** *(proposed)* | **Where the `links` table is created** | (a) The P2.6 amendment. (b) An LK4 migration. | **(a).** Cheaper there. `context` stays a local-only exception to D24. | P2.6, LK4 |
| **Q10** *(proposed)* | **Headings of closed documents** (§4.2, §4.5) | (a) Lazy `loadOutline(docId)` on ⇥, 150 ms budget, "Loading headings…" row. (b) Whole-document links only for closed documents in v1. | **(a).** | LK2, LK4 |

---

## 12. Calls made here (check while reading)

- **Search never reads body text** (D24). Quick Open's no-match line says so.
- **Every query word is a prefix**, then substring, as UX §4.3.
- **Persian and Arabic-Indic digits fold to ASCII**; Arabic yeh and kaf fold to Persian.
- **`Intl.Segmenter` is not used** until titles need it.
- **Backlinks keep a links-only pass and a `links` table**, outside any search index, with no background backfill.
- **Headings of closed documents** in the ⌘K picker and the hovercard: **not decided** (§4.2, §4.5).
  - *Proposed (2026-11-22), Q10:* lazy `loadOutline` on ⇥ with a "Loading headings…" row.
- *Proposed (2026-11-22):* a document link's click preview never shows its href or key (Q7); the hovercard is pointer-only and Mod-K is its keyboard path.
- A plain click on a document link while **editing places the caret**, like web links. ⌘-click opens.
- The hovercard is **document links only**. External links never get one.
- Single-document export **drops document-link URLs**, keeping the text.
- **Backup `.md` files keep `tinydocy:` hrefs.**
- Imported links stay **literal text** until Link Imported Notes runs.
- `here#` heading links in the public sandbox only if LK1's ledger line allows.
- Comments are **not searched** in v1.

---

## 13. Sources

Research done 2026-11-16. The SQLite, MiniSearch, FlexSearch and Orama sources informed the full-text design that D24 removed from v1.

- SQLite, *FTS5 Extension*: unicode61 `remove_diacritics` and `categories` (default "L\* N\* Co"), trigram tokenizer (the 3-character minimum, `remove_diacritics`, LIKE/GLOB), `snippet()` (≤ 64 tokens), `highlight()`, `bm25()` column weights, `detail` sizes (743/340/134 MiB), external content and contentless-delete (3.43.0), and the query syntax and quoting. https://www.sqlite.org/fts5.html
- Our probes, 2026-11-16: `node:sqlite` on Node 26.13.1 (SQLite 3.54.1). Tokenizer cases and sizes and latencies were in the first version's §3.3 and §3.7 (removed in v7), and the `no such column: comment` raw-MATCH failure. The method is in Appendix A.
- MDN, *Intl.Segmenter*: word granularity for Japanese, Chinese, Thai, Lao, Khmer and Myanmar; Baseline since April 2024. https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/Segmenter
- MiniSearch: features (prefix, fuzzy, boosting, custom tokenize and `processTerm`), https://lucaong.github.io/minisearch/; API (`toJSON`/`loadJSON`/`loadJSONAsync`, `discard`, `discardAll`, `replace`, `vacuum`, `addAllAsync`, `combineWith: 'AND'`/`AND_NOT`), https://lucaong.github.io/minisearch/classes/MiniSearch.MiniSearch.html
- FlexSearch 0.8: persistent indexes (IndexedDB), Workers, CJK, Arabic and Hebrew charsets, highlighting, 16.3/11.4/4.5 KB gz builds. https://github.com/nextapps-de/flexsearch
- Orama data persistence (serialize to IndexedDB) and its persist-restore issues (#446, #695). https://docs.orama.com/open-source/plugins/plugin-data-persistence · https://github.com/askorama/orama/issues/446
- Obsidian:
  - Search operators and ⌘⇧F, https://obsidian.md/help/plugins/search
  - Internal links (`[[`, `#heading`, `#^block`, `|alias`, auto-update on rename, links to missing notes), https://obsidian.md/help/links
  - Backlinks (linked and unlinked mentions, in-document backlinks), https://obsidian.md/help/plugins/backlinks
  - Page preview (⌘-hover while editing), https://obsidian.md/help/plugins/page-preview
- Notion:
  - Search filters (Title only, Created by, Teamspace, Date), https://www.notion.com/help/search
  - Links and backlinks (`@`, `[[`, `+`; "{#} backlinks" under the title), https://www.notion.com/help/create-links-and-backlinks
- Bear, *How to search notes*: operators and special searches, ⌘F. https://bear.app/faq/how-to-search-notes-in-bear/
- Apple Notes, linking notes on iOS 17 (Add Link searches note titles). https://www.macrumors.com/how-to/create-links-between-apple-notes
- Logseq forum, linked and unlinked references (collapse threshold; requests for filters and link-all). https://discuss.logseq.com/t/have-you-ever-designed-for-unlinked-references/19896 · https://discuss.logseq.com/t/unlinked-references-collapsed-threshold/26613
- Google Docs Help, *Add links* (bookmarks in the link window). https://support.google.com/docs/answer/45893
- User demand: [editor user requests](../../research/2026-11-15-editor-user-requests.md) rows 4–6 (Obsidian forum /t/1655, 834 likes; /t/4395; /t/15339).

---

## Appendix A: Probe method (reproducible)

> **Evidence only (v7).** These probes measured full-text search, which D24 takes out of v1 (later, not planned). Nothing in v1 depends on them, and the D-A12 smoke test does not repeat them. They are kept so the cost can be re-checked if full-text search is ever reopened.

Run with `node` ≥ 22.13 (`node:sqlite`).

**Normalizer used in the tokenizer probes** (the §3.3 prototype):

```js
const seg = new Intl.Segmenter("und", { granularity: "word" });
const RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]+/gu;
const norm = (s) => s.normalize("NFC")
  .replace(/[ً-ٰٟۖ-ۭ֑-ׇـ]/g, "")
  .replace(/ي/g, "ی").replace(/ك/g, "ک")
  .replace(RUN, (r) => [...seg.segment(r)].map((x) => x.segment).join("​"));
// query: norm(q).split(/[\s​]+/).filter(Boolean).map((t) => `"${t}"*`).join(" ")
```

**Tokenizer variants compared:**
- `unicode61 remove_diacritics 2`
- `unicode61 remove_diacritics 2 categories 'L* N* Co M*'`
- `trigram remove_diacritics 1`, rejected on the documented 3-character minimum

**Benchmark schema:** exactly the first version's §3.4 `sections` + `sections_fts` (external content) with these triggers:

```sql
CREATE TRIGGER s_ai AFTER INSERT ON sections BEGIN
  INSERT INTO sections_fts(rowid, heading, body) VALUES (new.rowid, new.heading, new.body); END;
CREATE TRIGGER s_ad AFTER DELETE ON sections BEGIN
  INSERT INTO sections_fts(sections_fts, rowid, heading, body) VALUES ('delete', old.rowid, old.heading, old.body); END;
```

**Data and queries:**
- **Data:** N documents × 8 sections. Each section has a 4-word heading and a 110-word body, taken as random windows of this repository's `docs/research/*.md` and `docs/superpowers/specs/*.md` (natural English vocabulary). Each document is written in one transaction. Then: `'optimize'`, `wal_checkpoint(TRUNCATE)`, and the file size.
- **Reindex:** the mean of 20 delete-and-reinsert puts of 8 sections, followed by `'integrity-check'`.
- **Grouped query:**
  ```sql
  WITH h AS MATERIALIZED (
    SELECT s.doc_id, bm25(sections_fts, 4.0, 1.0) r
    FROM sections_fts JOIN sections s ON s.rowid = sections_fts.rowid
    WHERE sections_fts MATCH ?)
  SELECT doc_id, min(r) r FROM h GROUP BY doc_id ORDER BY r LIMIT 50
  ```
  - A plain `GROUP BY` over `bm25()` fails with "unable to use function bm25 in the requested context".
  - Snippets are taken separately for up to 150 sections.
- **Raw-MATCH failure:** `MATCH 'sync* -comment*'` raises `no such column: comment`.
