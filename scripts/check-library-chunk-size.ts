/**
 * Library route bundle fence (web library §7.3, W4): the lazy `LibraryRoot`
 * chunk group (`components/library-web`, the web adapters, the lease and
 * everything only the library loads) may not grow past
 * `LIBRARY_CHUNK_BASELINE_BYTES` plus the ledger, gzipped. The editor's own
 * group is fenced by `check-editor-chunk-size.ts`; this one never counts it.
 *
 * As with the editor fence, the budget is a tripwire, not a gate on
 * features (AGENTS.md): a PR that grows the group measures it with clean
 * builds, adds a ledger line below and raises `LIBRARY_CHUNK_LEDGER_BYTES`
 * by the same amount. Keep lazy what is cheap to keep lazy (the spec names
 * `fflate`, import, tag dialogs, Settings › Storage and the backup folder).
 *
 * The budget is for the build production ships (#475): CI builds with
 * production's flags (`deploy/production.env`, library on) and runs this
 * with `--production-flags` (`scripts/production-flags.ts` says how), so
 * its ledger lines are measured that way. CI's default build has the
 * library off: there the check only makes sure no library string ships.
 *
 * Usage: `bun scripts/check-library-chunk-size.ts [--dir .next]
 * [--production-flags]`; without `--production-flags` it reads
 * `NEXT_PUBLIC_LIBRARY` from the environment. Exits 1 when over budget,
 * when the flag says the library is in the build and its chunk isn't, or
 * when a flag-off build carries library code.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { checkFlags, PRODUCTION_FLAGS_FILE } from "./production-flags";

/**
 * Gzipped bytes of the `LibraryRoot` group when W4 set the fence (5 files:
 * the root, the lease session and banner, the basic list, its CSS; clean
 * build on f3f33b1 plus W3 and W4).
 */
export const LIBRARY_CHUNK_BASELINE_BYTES = 21_144;
/**
 * Growth allowed since W4, one measured line per PR (gz):
 * - W5 library UI: +75,599 B. The shared `components/library` UI on the
 *   web adapters (files sidebar and tree, lists with sort, group and
 *   filter, drag and drop, Quick Open, Move to…, the tag dialogs and item
 *   menus, as desktop loads them), `IdbDocumentIndex`, the This browser
 *   chip; clean builds with the library on 21,144 → 96,743 B. Follow-up: lazy-load Move to…
 *   and the tag dialogs (shared with desktop).
 * - W11 wiring: +4,377 B. `IdbBlobStore` and the reference recount
 *   (`withPendingRefs`, `recountStoredStates`), which run at every open;
 *   the editor's images host loads lazily with the editor's media kit, so
 *   the sidebar never waits for editor code (clean builds with the library
 *   on: 96,743 → 101,120 B, the images host's
 *   retry and reload prompt included).
 * - W9 Copy to My documents: +1,382 B. The receive handshake, its shape
 *   and origin checks, and the consent dialog; the import converter
 *   loads when a copy arrives (clean builds with the library on: 96,743
 *   → 98,125 B).
 * - W5 after its line (feat/w5-library-ui at 4002f68, its review
 *   fixes): +18 B, measured 96,743 → 96,761 B; recorded by W6, which
 *   found it (T14 to confirm).
 * - W6 storage UI: +1,349 B. The storage-health hook (saving failures,
 *   the eviction marker, the estimate), `library_deleted` handling and
 *   its banner copy, and the lazy loaders of the storage card, the
 *   banners and the Delete my library dialog, whose own chunks load only
 *   when shown; clean builds with the library on 96,761 → 98,110 B
 *   against feat/w5-library-ui at 4002f68 (which itself measured
 *   96,761 B, 18 B over W5's line).
 * - W7 library stack merged (#260, #236, #255, #264, #270, #278): +36 B
 *   with no UI of its own; clean builds with the library on 98,110 →
 *   98,146 B.
 * - W7 backup UI: +2,174 B. The Export all controller and its progress
 *   pill, the reminder hook and pill, the first-run nudge and their CSS;
 *   the export run, the zip writer, `fflate`, the reminder rules and the
 *   card's copy load when used; clean builds with the library on
 *   98,146 → 100,320 B.
 * - W7 import UI: +419 B. Import… in the first run, Library removed and
 *   the storage card, drop on the library, and the lazy loader of the
 *   import dialog (the import, the converter worker, the zip reader and
 *   Restore this version load when it opens); clean builds with the
 *   library on 100,320 → 100,739 B.
 * - W8 backup folder: +918 B. The folder hook (`backup-folder-ui.tsx`:
 *   mirror on open, every 5 minutes and when hidden; Back up to a folder…
 *   and Reconnect, which start the picker or `requestPermission` in the
 *   click), the storage card's folder row and its CSS; the folder rules
 *   and the mirror (`backup-folder.ts`, 5.4 KB gz with the Export all
 *   helpers it shares) load only where `showDirectoryPicker` exists;
 *   clean builds with the library on 100,686 → 101,604 B (the last 29 B:
 *   the reminder re-reads only when the folder's health changes).
 * - Batch D as integrated (`integrate/wave3-d` at afaae84): +627 B over
 *   the lines above with no line of its own, found by M21's clean build
 *   with the library on (106,498 B budget, 107,125 B measured); recorded
 *   here so the fence holds, the batch's owners to confirm.
 * - M21 the library on phones and tablets: +5,585 B. The phone shell
 *   (`phone-shell.tsx`: header, home list, rows, New, the rename and
 *   storage sheets, the drawer head), `LibrarySurface` (the shared
 *   dialogs as sheets), the layout band and docking rule, their CSS;
 *   clean builds with the library on 107,125 → 112,710 B. Follow-up:
 *   load the phone shell only on phones (desktop widths never use it).
 * - M23 storage and install on phones: +2,635 B. The phone platform and
 *   in-app browser checks and copy (`phone-storage.ts`), the iOS
 *   first-run card, the install steps, the Android Install row and
 *   `persist()` after `appinstalled`, the in-app banner, the iOS card's
 *   `meta` flag and their CSS; clean builds with the library on
 *   112,710 → 115,345 B. The manifest is a route, not in the chunk.
 * - M24 export, import and the share sheet on phones: +818 B, with T30's
 *   #348, #352 and #362 merged in. The Send a copy sheet's lazy loader,
 *   the share and Export all copy (`phone-share.ts`) and folder import's
 *   phone note; the sheet, the exporters and the print path load when
 *   used. Clean builds with the library on 115,345 → 116,163 B; T30's
 *   stack alone measured +111 B over batch D (107,125 → 107,236 B at
 *   290d9ac), so if #362 records its own line this one drops by 111 B.
 * - integrate/wave4-e reconciliation: +2,625 B. Clean builds with the
 *   library on: `main` at b070217 measures 107,125 B (the batch D line
 *   above) and the merged batch 119,706 B, +12,581 B. Batch E's lines
 *   (W8 918, M21 5,585, M23 2,635, M24 818) sum to 9,956 B, each measured
 *   on its own stack; the rest is batch E's PRs that recorded no library
 *   line (SR1's operators and chips in Quick Open, the comments and
 *   presence work on phones, web Settings) and chunk boundaries the
 *   stacks counted apart. W8's "W7 after its line" (+366 B) is dropped:
 *   batch D's measured 627 B above already holds it. So the ledger takes
 *   85,354 + 627 + 9,956 + 2,625 = 98,562 B (budget = the measurement).
 * - integrate/wave4-f1 reconciliation: +0 B. Clean builds with the
 *   library on: `main` at a38a606 measures 119,703 B and batch F part 1
 *   119,697 B (−6 B, loader-name churn). The web Import dialog's new
 *   sanitiser and image step (IM4) load in its lazy chunk. No PR in the
 *   batch records a line; the ledger stays 98,562 B.
 * - integrate/wave4-f2 reconciliation: +0 B. Clean builds with the
 *   library on: base `integrate/wave4-f1` at 056e507 and batch F part 2
 *   (#349, #354, #376, #381's click fix) both measure 119,697 B. No PR
 *   in the batch records a line; the ledger stays 98,562 B.
 * - Comments in My documents: +117 B. `OpenDocument` passes the document's
 *   lineage (`IdbDocumentIndex.lineageOf`) as `{ kind: "library", role:
 *   "owner" }` comments; the mount itself is the editor chunk's, already
 *   built with `NEXT_PUBLIC_COMMENTS=on`. Clean builds with the library and
 *   comments on: `main` at dd1bf8f 119,927 B (already 221 B over the
 *   budget, from PRs with no line), this branch 120,044 B.
 * - Unrecorded growth before W10: +228 B. Clean builds with the library
 *   and comments on: `main` at 44183df measures 120,051 B against a
 *   119,823 B budget (the 221 B above, plus 7 B since). No PR recorded
 *   it, because CI builds with the library off and never measures this
 *   fence.
 * - #473 (share live from My documents): +319 B. The share host, UI and
 *   dialogs load in their own lazy chunk behind
 *   `NEXT_PUBLIC_LIBRARY_SHARING`; what stays in the group is the
 *   library's wiring for it (the join wait in the session, the images
 *   wait, the This browser card's entry). Clean builds with the library and
 *   comments on and sharing off: base #467 (on `main` 44183df) measures
 *   120,051 B, this 120,370 B.
 * - #478 (add a live share to My documents): +230 B. The join dialog
 *   loads with the share chunk; the group keeps the join address check
 *   (`join-address.ts`), which clears a join link's secret even in a
 *   build without sharing, and the "sharing didn't load" state. The link
 *   grammar stays out of a build without sharing. Clean builds with the
 *   library and comments on and sharing off: base #473 measures
 *   120,370 B, this 120,600 B.
 * - #486 (W10 exit: first-share backup reminder): +50 B. The backup pill
 *   listens for the reminder-changed event (`reminder-events.ts`), and the
 *   sharing chip carries `data-connection`. Clean builds with the library
 *   and comments on and sharing off: base #478 measures 120,600 B, this
 *   120,650 B.
 * - Batches 2 and 3 of 2026-12-06 (#453, #479, #481, #484, #460, #471,
 *   #474, #477): +2,046 B, unrecorded there. Clean builds with the library
 *   and comments on: `main` 44183df measures 120,051 B, batch 3 at
 *   20355d9 122,097 B.
 * - Batch 4 (#467, #473, #478, #486 on batch 3): +24 B beyond their lines.
 *   The four together measure +623 B on batch 3 (122,097 → 122,720 B,
 *   clean builds with the library and comments on and sharing off), 24 B
 *   more than the 599 B they measured on `main`.
 * - Production's other flags, recorded by no PR (#475): +79 B. The lines
 *   above were measured with the library and comments on; production also
 *   turns on presence, shares, web Settings, touch organise and the rest of
 *   `deploy/production.env`. Clean builds on `main` at 92cbe06: the library
 *   and comments on 122,720 B (the budget), production's flags 122,799 B.
 *   From here CI measures this fence with production's flags.
 * - #493 (a collaborator's hard break keeps your caret's text offset): no
 *   line. The y-tiptap patch's sync plugin is shared with the library's
 *   editor; an earlier take measured +1 B, the final one −1 B (clean
 *   production-flags builds on `main` at 80fec89: 122,799 → 122,798 B).
 * - Sandbox `?doc=` links (#497): +1 B. No library code changed; the
 *   shared modules its chunks load moved (the landing mark's key in
 *   `lib/constants.ts`). Clean builds with production's flags on `main`
 *   at 80fec89: 122,799 → 122,800 B.
 * - Task-list checkboxes drawn on the label (#501): +1 B, the editor's list
 *   CSS the library's group shares. Clean builds with production's flags on
 *   `main` at 80fec89: 122,799 → 122,800 B.
 * - #468 (English interface text isolated in RTL): +97 B. `isolateText`
 *   in the shared buttons, menus, dialogs, sheets and popovers the library
 *   renders, and its first run's two `<bdi>`s. Clean builds with
 *   production's flags: `main` at 1207a20 measures 122,799 B, the branch
 *   122,896 B.
 * - Batch 5 (#493, #497, #501, #495 on `main` at 5d5864d): the lines above
 *   and #493's −1 B sum to +98 B (101,753). Together they widen every Turbopack module id
 *   in the production-flags build from 5 to 6 digits (see the editor
 *   ledger), +376 B gz on this group. Clean production-flags build of the
 *   batch: 123,273 B. 101,753 + 376 = 102,129.
 * - Task boxes: contrast and keyboard (#506, #503): +4 B, the editor's list
 *   CSS and task item the library's group shares. Clean builds with
 *   production's flags on `main` at 646240c: 123,273 → 123,277 B; in batch
 *   7 on batch 6, 123,273 → 123,276 B (+3 B). 102,129 + 3 = 102,132.
 * - The remote caret mapped through every edit in its block (#496): +2 B.
 *   The y-tiptap patch's sync plugin is shared with the library's editor.
 *   Clean production-flags builds on `main` at 646240c: 123,273 → 123,275
 *   B. 102,129 + 2 = 102,131. In batch 8 on batch 7 (with #519 and #521,
 *   which add 0 B alone) clean builds measure 123,276 → 123,279 B (+3 B).
 *   102,132 + 3 = 102,135.
 * - A dialog's focus return yields to a key pressed in its frame (#544):
 *   +19 B, `focusSoon` in `library-context.tsx` focusing only when focus
 *   went nowhere. Clean builds with production's flags (CI): `main` at
 *   8e7eb67 measures 123,278 B, the branch 123,297 B. 102,135 + 19 =
 *   102,154.
 */
export const LIBRARY_CHUNK_LEDGER_BYTES = 102_154;

export const LIBRARY_CHUNK_BUDGET_BYTES =
  LIBRARY_CHUNK_BASELINE_BYTES + LIBRARY_CHUNK_LEDGER_BYTES;

/** Only `library-root.tsx` renders this string (the sandbox link). */
const LIBRARY_MARKER = "Everyone can see and edit these";
const LOADER_ARRAY = /Promise\.all\(\[([^\]]*)\]/g;
const CHUNK_PATH = /"(static\/chunks\/[^"]+)"/g;

export interface LibraryChunkReport {
  files: string[];
  gzipBytes: number;
}

const gzipSize = (path: string) =>
  Bun.gzipSync(new Uint8Array(readFileSync(path))).byteLength;

/** Measures the `LibraryRoot` chunk group of a `next build` output. */
export function measureLibraryChunk(nextDir: string): LibraryChunkReport {
  const chunksDir = join(nextDir, "static", "chunks");
  const scripts = readdirSync(chunksDir).filter((name) => name.endsWith(".js"));
  const sources = new Map(
    scripts.map((name) => [name, readFileSync(join(chunksDir, name), "utf8")]),
  );
  const root = scripts.find((name) =>
    sources.get(name)?.includes(LIBRARY_MARKER),
  );
  if (!root) throw new Error(`No chunk contains "${LIBRARY_MARKER}".`);

  const rootPath = `static/chunks/${root}`;
  let group = [rootPath];
  for (const source of sources.values()) {
    for (const [, list] of source.matchAll(LOADER_ARRAY)) {
      const paths = [...list.matchAll(CHUNK_PATH)].map((match) => match[1]);
      if (paths.includes(rootPath) && paths.length > group.length)
        group = paths;
    }
  }
  const gzipBytes = group.reduce(
    (total, path) => total + gzipSize(join(nextDir, path)),
    0,
  );
  return { files: group, gzipBytes };
}

/**
 * Strings only the library ships (the root, the This browser chip and the
 * sandbox's Public chip): a flag-off build must contain none of them.
 */
export const LIBRARY_ONLY_STRINGS = [
  LIBRARY_MARKER,
  "Everyone who visits",
  "Stored only in this browser",
  "tinydocy-receive",
] as const;

/** Every library-only string found under `.next/static`, with its file. */
export function libraryLeaks(nextDir: string): string[] {
  const root = join(nextDir, "static");
  const leaks: string[] = [];
  const files = readdirSync(root, { recursive: true, encoding: "utf8" });
  for (const file of files) {
    if (!/\.(js|css|html)$/.test(file)) continue;
    const source = readFileSync(join(root, file), "utf8");
    for (const text of LIBRARY_ONLY_STRINGS) {
      if (source.includes(text)) leaks.push(`${file}: "${text}"`);
    }
  }
  return leaks;
}

function main() {
  const dirFlag = process.argv.indexOf("--dir");
  const nextDir = dirFlag === -1 ? ".next" : process.argv[dirFlag + 1];
  const { production, env } = checkFlags();
  console.log(
    production
      ? `Build: production's flags (${PRODUCTION_FLAGS_FILE})`
      : "Build: flags from the environment",
  );
  // A build with the library off (CI's default build) ships none of it,
  // so the fence has nothing to measure; the production-flags build does.
  if (env.NEXT_PUBLIC_LIBRARY?.trim() !== "1") {
    const leaks = libraryLeaks(nextDir);
    if (leaks.length > 0) {
      console.error("Library code in a build with NEXT_PUBLIC_LIBRARY off:");
      for (const leak of leaks) console.error(`  ${leak}`);
      process.exit(1);
    }
    console.log(
      "Library chunk: not in this build (NEXT_PUBLIC_LIBRARY is off), and no library string ships.",
    );
    return;
  }
  const { files, gzipBytes } = measureLibraryChunk(nextDir);
  const bytes = (n: number) => `${n.toLocaleString("en-US")} B`;
  console.log(
    `Library chunk group (${files.length} files): ${bytes(gzipBytes)} gz`,
  );
  for (const file of files) console.log(`  ${file}`);
  console.log(
    `Budget ${bytes(LIBRARY_CHUNK_BUDGET_BYTES)} (${bytes(LIBRARY_CHUNK_BUDGET_BYTES - gzipBytes)} left)`,
  );
  if (gzipBytes > LIBRARY_CHUNK_BUDGET_BYTES) {
    console.error(
      "The library chunk is over budget: lazy-load what is cheap to keep lazy, or record a ledger line measured with production's flags.",
    );
    process.exit(1);
  }
}

if (import.meta.main) main();
