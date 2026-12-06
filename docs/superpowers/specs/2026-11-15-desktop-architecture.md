# TinyDocy Desktop: architecture

- **Status:** decided by the HoE on 2026-11-15, after a simplification review. Items that wait on a spike say "decided by S1", "S2", "S3" or "S5".
- **Details spec:** [documents, pages, sharing and editor details](2026-11-15-desktop-documents-and-editor-details.md) amends this document in §1 (WriteGate, failure path, title cap, presence store) and §8.2 (derived view secret).
- **Plan:** [Desktop local-first design, v8](2026-11-15-desktop-local-first-design.md). This document replaces its §4 at the level of modules and contracts. Everything else in the plan stands.
- **Feature designs (v6)** that add tables, ports and channels here: [web library](2026-11-16-web-library-design.md), [image store](2026-11-16-image-store-design.md), [comments](2026-11-16-comments-design.md), [preferences](2026-11-16-preferences-design.md). Where they go further than this document, they win for their feature.
- **Plan v7 (D23–D32):** D-A8 now follows D24 (metadata search, no body text). §5.3 gains `docs.link_key`, `docs.kind` and `import_sources`. The v7 designs: [onboarding, templates and import](2026-11-16-onboarding-templates-import-design.md), [languages and RTL](2026-11-16-languages-rtl-design.md), [search and links](2026-11-16-search-linking-design.md), [test and release](2026-11-16-test-release-strategy.md).
- **Plan v8 (D33–D41):** D40 approves the trimmed v1 seams of the [post-v1 roadmap](2026-11-16-post-v1-roadmap.md) §4 (seam ids, unrelated to the spike ids S1–S5 used elsewhere here). Here: `docs.link_key` is `NOT NULL` and minted at insert (S16, §5.3); backups write `TINYDOC2` only (S8, §5.4); main generates link secrets and receives only `share_id` (S1, §8.3); §12 lists the sync seams. D33 freezes the HKDF labels, IndexedDB and Web Lock names, the file magic and in-document `tinydocy:` links whatever the name; the first signed Gate 3 build locks `appId`, `userData`, the backups folder, the `tinydocy://` scheme, the UTI and MIME type, the Linux WM class and the signer name.
- **Scope:** the Local release in full. Live-release parts are marked **(Live)** and are only sketched, enough that the Local release doesn't block them. By owner decision D6, "Local release" and "Live release" now name internal milestones of one combined v1 release.
- **Evidence the decisions rest on:**
  - One synchronous commit with WAL, `synchronous=FULL` and `fullfsync` on an Apple SSD takes 4 ms for a small write, 7 ms median for 1 MB, and 26 ms at worst.
  - Compaction in Node takes 75 ms for a 1.9 MB document plus 500 updates.
  - AFFiNE's DocFrontend keeps the Y.Doc in the renderer.

---

## 1. Decisions

| # | Decision | Reason |
|---|---|---|
| D-A1 | **Two processes, renderer and main.** No storage `utilityProcess`. `node:sqlite` runs in a `worker_thread` inside main, the **storage worker**, which is the only SQLite writer. Requests go renderer → main over IPC, then main → worker by `postMessage`. No MessagePort hand-off. | In Electron, input reaches the renderer through main, so an fsync (up to 26 ms) must never run on main's event loop. A worker costs one hop and no extra process. **Decision (S5, 2026-11-16, provisional until the owner's machines are measured): keep the storage worker.** S5 timed each key from the runner to the renderer while commits looped with `fullfsync`. Commits on main's own thread fail the plan's rule (four p95 ratios ≤ 1.10 against idle and main's event-loop p99 ≤ 8 ms) on every machine measured: ratios up to 1.38, p99 up to 182 ms. The verdict machines (the owner's M1, a Windows laptop with Defender on) are pending; only an all-pass there could reopen it ([write-up](../../research/2026-11-16-spike-s5-latency.md)). **S2 result (2026-11-16, [write-up](../../research/2026-11-16-spike-s2-storage-worker.md)):** `node:sqlite` runs in the worker on macOS, Windows and Linux and passes crash atomicity and the F_FULLFSYNC evidence, so the worker design stands as written. Whether commits may move to main's own thread is S5's commit-arm row alone; until both verdict machines report, the worker stays. P2.5b: [measured, not built](../../research/2026-11-30-p2-5b-storage-port.md). |
| D-A2 | **The renderer owns the Y.Doc** and appends every update in batches: 250 ms after the last edit, 1 s at most. | Fewer fsyncs and less IPC. **Durability bound: power loss can lose about the last second of typing.** A clean quit loses nothing. |
| D-A3 | **Compaction runs in the renderer.** It sends `encodeStateAsUpdate` plus the highest `seq` that state covers. The worker upserts the snapshot and deletes `seq ≤ X` in one transaction. Main keeps a **registry of open documents**, which replaces leases. Main and the worker write content only to documents that are not open. No `rev` compare-and-set. | The renderer already holds the merged state, so compaction costs one encode. This is correct **only because a document is open in at most one window** (§5.2). The web library can't enforce one tab per document, so its compaction merges into the stored snapshot and deletes only the rows its own session applied (web library W-D3). That rule needs no invariant, and desktop can adopt it later. |
| D-A4 | **A thin `local-session`** (about 100 lines: load, apply, append, no timeouts) sits behind a `DocSession` interface, which `use-yjs-document` consumes. It and the batcher are platform-neutral (`lib/platform/local-session.ts`, `lib/platform/batcher.ts`), because the web library reuses them over IndexedDB (D3). The sandbox's `collab-session` is untouched except for the P1.1 and P1.1b fixes. The only shared editor changes: the provider becomes optional, and `document-editor.tsx` gets one stable y-protocols `Awareness`, under a byte allowance. (Live) The provider attaches on top of `local-session`. | Keeps the web path and its bundle as they are, and keeps desktop code small enough to read in one sitting. |
| D-A5 | **Local-release tables:** `meta` (with the `prefs` row), `docs`, `snapshots`, `updates` (with an `origin` column), `folders`, `tags` and `doc_tags` (D7), `doc_view` (per-document width, continue position and remote-image consent, D10), and the asset index `blobs` and `doc_blobs` (D4; the bytes are files under `<library>/assets/`). `remotes`, `versions`, `share_blobs` and pre-wipe snapshots come in the Live release. A lineage UUID is written at creation from day one; `.tinydoc` import (P2.8) reads it to match backups. `docs.schema` stays, with a minimal migration hook that runs after hydrate and before the editor binds, as forward edits outside undo. Today's legacy-mark migrations run at **import**. | Ships only what the Local release uses, and keeps the two columns that are expensive to backfill. |
| D-A6 | **Safety core:** WAL, `synchronous=FULL`, `fullfsync` on macOS, `quick_check` after an unclean exit, the `format_version` read-only guard, `VACUUM INTO` before every migration, and a daily copy keeping 7 (as built, a batched table copy in a terminable `worker_thread`, not `VACUUM INTO`: P2.6 decision 5, §5.4). The daily copies are the Local release's restore points ("Restore from a daily snapshot"). | One mechanism covers both restore points and protection against corruption, with no `versions` table. **Confirmed by S2:** the pragmas read back as set on all three OSes (`wal`, `synchronous` 2, and on macOS `fullfsync` and `checkpoint_fullfsync` 1); on an Apple-silicon Mac a 4 KB commit takes 4.0 ms p50 with `fullfsync` against 0.13 ms without it, so F_FULLFSYNC reaches the drive. **Amended 2026-11-22 (soak T21, T4-copy):** <br>• Derived rows (`derive.put`, offline revision §4.3) commit at `synchronous=NORMAL`. They are a cache: a power cut loses the rows and their `derived_seq` together, so the document reads as stale and is derived again. Without the fsync, a read queued behind a derive no longer waits 4–10 ms for the disk. User content, identity and library state stay FULL. <br>• Every connection sets `busy_timeout` (3 s), so a lock held for a moment (on Windows, a scanner or a closing handle) waits instead of failing. TRUNCATE checkpoints run with no timeout, so a reader such as the daily copy never stretches a quit. **Proven by** `tests/unit/desktop/storage/derive-crash-loss.test.ts`: a power cut after a FULL append and a NORMAL derive, simulated as a dropped last commit and as a torn WAL tail, keeps the append and loses the derived rows with their `derived_seq`; the document reads as stale and the next derive restores the rows.|
| D-A7 | **Readable backups:** changed documents are mirrored as `.tinydoc` plus `.md` into `~/TinyDocy Backups`, each written to a temp file and renamed. The renderer makes the Markdown on idle and on close with the existing Tiptap Markdown serializer and sends it to main. Retention is by count. | No DOM-free walker. Counting copies needs no clock-jump guard. |
| D-A8 | **Search matches metadata only, never document body text. No FTS5** (owner D24, plan v7). Searched: titles, tags, folder names and document properties (dates, Local/Live, template kind), on desktop and in the web library. One shared normalizer (`lib/search/normalize.ts`: diacritics, Arabic→Persian letter folding, Persian/Arabic-Indic digits → ASCII; `Intl.Segmenter` only if titles need it) makes Quick Open and list filters accent- and case-insensitive. Metadata operators: `tag:`, `in:folder`, `is:live`. Rows with `kind='template'` are skipped. Full-text body search is later and not planned. Identity stays in `localStorage` (`tinydocy-user`, validated by F2: try/catch, a 32-grapheme name, an allowlisted colour) until P4.0 moves it into `meta('identity')`. | Cuts the walker, the FTS table, the text extractor and the identity migration from v1. Metadata is already in `docs`, `folders` and `doc_tags`, so search needs no new index. |
| D-A9 | **Local-release ports:** `DocSession`, `DocStore`, `DocumentIndex`, `AppShell`, and `BlobStore` for images (D4). (Live) adds `SyncAttachment`, `ShareService` and `SecretStore`. Each port is chosen inside a composition-root component. The two roots are `app/page.tsx` and `app/page.desktop.tsx`, picked through `pageExtensions`: the desktop target lists only `desktop.tsx` and `desktop.ts`, so its routes are an allowlist and no file is moved for the export (§3.1, P2.4b). Hand-written guards run in main only. The IPC build version is checked at startup. The staged app folder holds CJS bundles made by Bun.build (S1 confirmed CJS; S3 packages it). | One literal decides the target. Neither build carries the other's import graph. The signed main bundle gets no validation dependency. |
| D-A10 | **The state machine is a pure reducer.** Sync and editability are separate parts, and app health is kept apart. Live-only states are marked. | One table drives the chip and the notices, and it can be tested without a UI. |
| D-A11 | **App origin: `app://tinydocy`** (S1; confirmed by the coordinator under the owner's delegation, 2026-11-16). The scheme is registered privileged (`standard`, `secure`, `supportFetchAPI`). Main sets `Referer` on YouTube `subFrame` requests that carry none or an `app:` one (`session.webRequest.onBeforeSendHeaders`); the value is the website's origin, `https://tiny.docs.plus/` (P2.5, `desktop/shared/app-identity.ts`). On every origin-dependent S1 row, both candidates passed with one header fix each; the rows that failed (X link card, Linux spellcheck, Windows `wpad`) failed identically on both. The https-style origin also had to copy `request.referrer` into the forwarded `Referer` header (`net.fetch` drops it), and it routes every https request through main. | Without the fix, YouTube shows Error 153 on both origins: it checks the Referer header server-side. `app://` intercepts no scheme the web uses, and the WebSocket `Origin` it sends is `app://tinydocy`, not `null`. |
| D-A12 | **CI smoke test on every Electron bump:** `node:sqlite` is present, WAL works, `node:sqlite` works inside a `worker_thread`, and the protocol handler serves the export. | Electron ships a major version every 8 weeks (K13), and each of these four could silently break. |

### 1.1 What this changes in plan v3 §4

| Plan v3 §4 says | Now |
|---|---|
| A storage `utilityProcess` | A storage worker thread in main (D-A1) |
| `DocStoreBackend { load, append, listMeta, remove }` | `DocStore` (content) and `DocumentIndex` (list and metadata). The old name already belongs to `lib/offline/local-doc-store.ts:33`. |
| Compaction in storage, with compare-and-set on `rev` | The renderer compacts. One window per document is the invariant (D-A3). |
| Leases | Main's registry of open documents |
| `acquireCollabSession(name, { sync })` for desktop | `local-session` behind `DocSession`. `collab-session` stays web-only (D-A4). |
| `remotes`, `versions` and `docs_fts` in v1 | Live release, or dropped (D-A5, D-A8) |
| A Node walker for FTS, titles and `.md` | Titles come from the renderer. `.md` comes from the renderer's serializer (D-A7). |
| Clock-jump guard | Dropped. Retention is by count (D-A7). |
| Identity in `meta` | `localStorage` until P4.0 moves it to `meta('identity')` (D-A8) |
| Per-document handles issued by main (§7) | Main's registry, plus native dialogs for anything that leaves the app |

---

## 2. Components

```mermaid
flowchart LR
  subgraph Renderer["Renderer (static export, APP_TARGET=desktop)"]
    ROOT["DesktopRoot (composition root)"] --> LS["local-session (DocSession)"]
    ROOT --> IDX["IpcDocumentIndex"]
    LS --> DS["IpcDocStore (batcher, compaction)"]
    ROOT --> ED["DocumentEditor (provider optional, stable awareness)"]
    ROOT --> UI["components/library/* and components/desktop/* (lazy)"]
    LS -. "(Live) import()" .-> SA["SyncAttachment (HocuspocusProvider)"]
  end
  subgraph Preload["Preload (CJS, sandboxed)"]
    PB["window.tinydocy (wrapped invoke + on)"]
  end
  subgraph Main["Main process (Node)"]
    H["doc-handlers: sender check, guards, open-document registry"]
    QC["quit-coordinator"]
    BK["backup and snapshot scheduler"]
    UPD["updater (lazy)"]
    subgraph W["Storage worker (worker_thread)"]
      ENG["engine: content, index, migrations, integrity"] --> DRV["node:sqlite driver"]
    end
  end
  DS --> PB
  IDX --> PB
  PB -- "ipcRenderer.invoke" --> H
  H -- "postMessage (ArrayBuffer transferred)" --> ENG
  BK -- "postMessage" --> ENG
  SA <-- "(Live) wss" --> SRV["Hocuspocus server"]
```

**Process roles**

- **Renderer.** Owns one Y.Doc per open document, the editor, batching, compaction and Markdown export. No Node, no file system, no network beyond the CSP.
- **Main.** Owns windows, the protocol and CSP, menus, dialogs, deep links, the updater, quitting and the backup scheduler. It validates every renderer call, keeps the registry of open documents, and never parses Yjs.
- **Storage worker.** The only SQLite connection. It writes the mirror files and the daily copies. It never sees the renderer: every request comes from main, already validated.

---

## 3. Repository layout and build

```text
app/
  page.tsx                     # web root: <EditorApp/>
  page.desktop.tsx             # desktop root: dynamic <DesktopRoot/>; desktop routes are only *.desktop.tsx (§3.1)
  layout.desktop.tsx, error.desktop.tsx, about/page.desktop.tsx   # re-exports of the shared files
  llms.txt/route.web.ts, api/**/route.web.ts, pwa-icons/[id]/route.web.tsx
  sitemap.ts, robots.ts, opengraph-image.tsx, manifest.ts, apple-icon.tsx, icon.tsx, privacy/, offline/   # web only: plain names the desktop build never matches
components/
  editor-app/                  # web shell; provides the web DocSession factory
  document-editor/             # provider optional, stable Awareness; imports no platform code
  library/                     # shared with the web library (D3): files sidebar, Quick Open, lists, Trash, tags
  desktop/                     # desktop-only UI, every entry lazy: root, titlebar, menus, status chip, first run, help
  settings/panes/              # Settings panes, shared by the desktop window and the web dialog (W13)
  prefs/                       # PrefsRuntime (leaf, never in the editor shell), PageFrame, the Page popover
hooks/use-yjs-document.ts      # consumes DocSession from context; no longer imports collab-session
lib/
  collab-session.ts            # sandbox only; unchanged except P1.1 and P1.1b
  platform/doc-session.ts      # one file per port (P2.1): DocSession here, DocStore in doc-store.ts,
  platform/doc-store.ts        # DocumentIndex in document-index.ts (P2.3); AppShell, BlobStore and the Live ports likewise
  platform/doc-session-context.tsx
  platform/local-session.ts    # shared by desktop and the web library (moved out of platform/desktop/)
  platform/batcher.ts          # batching and the compaction trigger, shared the same way
  platform/web/                # sandbox DocSession adapter over collab-session, global-tabs index, browser shell;
                               # web/library/: IdbDocStore, IdbDocumentIndex, IdbBlobStore, web lease (web library §7.2)
  platform/desktop/            # IpcDocStore, IpcDocumentIndex, IpcBlobStore, ElectronShell, dev bridge
  prefs/                       # schema (pure, imported by main too), web and desktop stores, apply, boot script
  assets/                      # asset refs, sniffing, metadata strippers, prepareImageAsset, resolver
  comments/                    # model and validate.ts, shared with the server guard and the import guard
  sync/doc-sync-state.ts       # pure reducer (section 6)
  sync/refusals.ts             # refusal table shared with the web notices (Live)
  doc-migrations/              # pure Yjs forward migrations; the open hook and import use them
desktop/
  shared/                      # no runtime imports: ipc-contract.ts, guard.ts, errors.ts, limits.ts
  preload/index.ts
  main/                        # index, windows, app-protocol, csp, doc-handlers, quit-coordinator, menus,
                               # dialogs, deep-links, backups, updater (lazy), diagnostics
  storage/worker.ts            # worker_thread entry
  storage/client.ts            # main's handle on the worker: start, call, shutdown (P2.6)
  storage/protocol.ts          # request and reply types, dispatch (no node:* imports)
  storage/node-host.ts         # the StorageHost (fs, pid check, clock) the engine is given
  storage/engine/              # SQL logic over a SqliteDriver; no electron, node:* or bun:* imports
  storage/drivers/node-sqlite.ts
  storage-harness/             # the soak's Electron main (own lockfile), like smoke/ (P2.6)
  dev/bun-sqlite-driver.ts     # the SqliteDriver over bun:sqlite, for tests and the dev host
  dev/storage-host.ts          # dev and test only: doc-handlers + engine on bun:sqlite over a localhost WebSocket
  build/build.ts, build/electron-builder.yml
```

### 3.1 Build

1. **Renderer.** `NEXT_PUBLIC_APP_TARGET=desktop bun next build`.
   - **The target flag.** `NEXT_PUBLIC_APP_TARGET` (`web` or `desktop`) is the one build-time switch between the two renderers. `next.config.ts` always defines it (`web` when unset), so the bundler inlines it. Code compares the literal `process.env.NEXT_PUBLIC_APP_TARGET === "desktop"` at each site, never through an exported `IS_DESKTOP` constant (folding across modules isn't guaranteed), and never sniffs the runtime. With the flag off the web build is unchanged. Desktop branches on `main` today:
     - Subscript moves to ⌘⇧, so ⌘, can open Settings (`lib/app-shortcuts.ts`, P1.2).
     - The Privacy link goes to the website's page, `${SITE_URL}/privacy`, in a new window that the shell sends to the system browser, as a plain anchor that is never prefetched, because `/privacy` is web only (`components/site-page/privacy-link.tsx`, #101).
     - X posts render as a static link card: the kit's `x` node stays in the schema, so documents with X posts stay valid and a web client still embeds them, but its node view is replaced, so no oEmbed request and no `widgets.js` (`extensions/hyper-multimedia/x-link-card.ts`, #99). The spike's `X: false` would have dropped the node from the desktop schema. The card's stylesheet loads by `import()` inside the desktop branch: a static stylesheet import survives tree shaking and would ship to the web.
     - The Embed dialog neither lists nor accepts X; pasting an X URL into the document still makes the card (`use-media-embed.ts`, #99).
     - Embeds and remote media wait for the user (offline revision §7.1 OF2): a YouTube, Vimeo, Loom, SoundCloud or Spotify node draws a placeholder card with **Load** ("Connect to load" while offline), and an image, video or audio node whose src is off the app's origin draws "Image from example.com". An image's placeholder has Load, and the document has the per-document "Load Images" consent (UX §5.3). The CSP keeps img-src 'self': main fetches a loaded image and serves it on the app origin, refusing before any fetch without consent and connecting to global addresses only (desktop/main/remote-image-route.ts, remote-image-net.ts). Load (or Enter or Space on a placeholder the user selected) is a meta-only transaction that allows that URL for the editor's life. The nodes, their attributes and their HTML stay the kit's. Download is hidden for a remote src, and the asset Copy and Download read only on-device URLs. The gate keeps its node views through Tiptap's `EditorContent` unmount, which otherwise redraws every node from `renderHTML` with the DOM still in the page (`extensions/hyper-multimedia/remote-media-gate.ts`).
     - The service worker never registers: it precaches web-only pages (`SHELL_PATHS` has `/privacy`), and the renderer loads from disk (`components/pwa/service-worker-registration.tsx`, P2.4).
   - **The export** (P2.4): `bun run build:desktop` (`scripts/build-desktop.ts`) runs `next build` with the flag, then fails if a web-only route, a web metadata tag (`rel="manifest"`, `og:image`, `twitter:image`, `apple-touch-icon`, `href="/privacy"`), the dev bridge's marker string or a `__next.*` directory (the Windows layout, which it first flattens) reaches `out/`. Desktop routes: `/`, `/about`, `/_not-found`.
   - **Desktop routes are an allowlist** (P2.4b). `next.config.ts` gives the desktop target `pageExtensions: ["desktop.tsx", "desktop.ts"]`, so only `*.desktop.tsx` files are routes there: `app/page.desktop.tsx` (the desktop root) and re-exports of the layout, the error page and `/about` (`layout.desktop.tsx`, `error.desktop.tsx`, `about/page.desktop.tsx`). Every plain web page, route handler and metadata file (sitemap, robots, manifest, Open Graph and Apple icons, `/icon`) is invisible to the desktop build, so nothing is moved for the export; `favicon.ico` is a static file and stays. Web keeps `["web.tsx", "web.ts", "tsx", "ts"]` and never matches `.desktop.tsx`. The web-only route handlers keep their `route.web.ts(x)` names from P2.4a.
     - Why not the alternatives: a `page.desktop.tsx` beside a plain `page.tsx` loses to it silently (measured: no error, the web page is exported); branching `page.tsx` on the flag pulls the desktop root's chunks into the web build (measured: the web chunk list changed); a `page.web.tsx` drops the root layout's font preload from the web HTML (Next 16.4.6 `getPreloadableFonts` strips only the last extension, so it looks up `app/privacy/page.web` in a manifest keyed `app/privacy/page`).
     - **This retires the S1 move-aside** that P2.4a shipped (parking the metadata files and `/privacy` and `/offline` in `.desktop-export-parked/`). S1 saw metadata files ignore `pageExtensions` only for *naming* (`sitemap.web.ts` became `/sitemap.web` in the web build); a file whose extension the target doesn't list is not picked up at all.
   - The `desktop` Playwright project runs on that export, served by `scripts/serve-desktop-export.ts` with the protocol handler's path rules (`desktop/shared/export-paths.ts`, which P2.5's handler reuses: `/about` → `about.html`, RSC `.txt` files under their exported names, unknown types and traversal refused). It checks that every request the renderer makes is answered and none goes to a web-only route, and that `/about` never requests `/privacy` (`tests/e2e/desktop-seams.spec.ts`). A release export has no storage until P2.5's `IpcDocStore`, so the editor's seams (the X link card) run in the `local` project. CI's `desktop` job runs both on Linux.
   - `next.config.ts` switches four things on that literal: `output: "export"` (in the production build phase only, so `next dev` serves as usual), `headers()` (web only), `pageExtensions` (above), and it always defines `NEXT_PUBLIC_DESKTOP_BRIDGE` (`""` unless set), so a release build inlines it and drops the dev bridge's branch.
   - **Built once, on Linux** (#103). Next 16.4.6 writes segment-prefetch files on Windows as `__next.<segment>/__PAGE__.txt` instead of `__next.<segment>.__PAGE__.txt`, so prefetch 404s (upstream vercel/next.js#85374, still unfixed in 16.5 canary). Windows never exports the renderer: the release and nightly pipelines build `out/` once, in a Linux job, and hand the same bytes to every OS's packaging job (test and release strategy §2.4). The PR job `electron-mac` may export on its own macOS runner. The protocol handler maps no names.
     - `tsconfig.json` excludes `out/` (the export copies the service worker's `.ts` source into `out/_next/static/media/`).
2. **Main, worker and preload.** `bun desktop/build/build.ts` calls `Bun.build({ target: "node", format: "cjs", external: ["electron"] })` on `main/index.ts`, `storage/worker.ts` and `preload/index.ts`.
   - `node:*` stays external, and `electron-updater` is bundled into `main.cjs`.
   - CJS everywhere, because a sandboxed preload must be CJS (**decided by S1**; the preload's only `require` is `electron`).
   - Bundles find each other through `app.getAppPath()`, never `__dirname`: `Bun.build` inlines `__dirname` as the absolute *source* directory, for a `"type": "module"` package too (S1, S2).
3. **Stage.** Write `dist/desktop-app/`: a `package.json` with only `name`, `version` and `main`, the three bundles, and `renderer/` copied from `out/`.
   - The stage step fails if `out/` holds any directory named `__next.*`. That is the Windows segment layout (#103), so a Windows export that skipped `bun run build:desktop`, which flattens it, never gets packaged.
   - electron-builder points `directories.app` here, so the root `dependencies` (next, react…) never reach the asar.
   - Run it as `bun electron-builder` (**confirmed by S3**, [write-up](../../research/2026-11-16-spike-s3-packaging-updates.md)): electron-builder 26.18.0 builds the DMG and zip, NSIS, `.deb` and AppImage with the `node` stub on PATH, and no step needs a `node` exception. On Windows, CI pairs the sh stub with a compiled `node.exe` stub, because Windows spawns never run the extensionless one.
4. **Checks.** `scripts/check-editor-chunk-size.ts` runs on both targets (`--dir out/_next` for desktop). A unit test asserts that the main and worker bundles contain no `bun:` imports and no React.

### 3.2 TypeScript projects

| Project | Covers | Types |
|---|---|---|
| `tsconfig.json` (existing) | app, components, hooks, lib, `desktop/shared` | DOM, `bun`. Excludes the rest of `desktop/`. |
| `tsconfig.sw.json` (existing) | service worker | unchanged |
| `tsconfig.desktop-node.json` (new) | `desktop/{main,storage}` | `node` plus Electron's types. No `bun` types, so a Bun-only API fails the typecheck in code that runs on Node. `desktop/build` runs on Bun, so the root project checks it (P2.5). |
| `tsconfig.desktop-preload.json` (new) | `desktop/preload` | DOM plus Electron, no `node` or `bun` types (the build id is a bundler `define`, not `process.env`) |

`bun run typecheck` runs all four.

### 3.3 Dependency rules

These are enforced by one test, `tests/unit/ci/import-boundaries.test.ts`. It reads imports with `Bun.Transpiler().scanImports()`, resolves `@/` and relative paths, and follows them transitively, in the style of `workflow-permissions.test.ts`.

| From | Must not import |
|---|---|
| `desktop/shared` | anything outside itself |
| `desktop/storage/engine` | `electron`, `node:*`, `bun:*`, React, `@tiptap/*` |
| `desktop/main`, `desktop/storage` | React, `lib/**` (except `lib/security/content-security-policy.ts`, `lib/doc-migrations`, `lib/prefs/schema.ts`, the pure `lib/comments/validate.ts` and `lib/assets` sniffers, `lib/schema-names.ts`, the name lists the import guard checks (P2.6), and `lib/search/normalize.ts` plus `lib/library/tag-rules.ts`, which the engine uses to write `title_key`, `text_key` and `name_key` (format 2, P2.6d), and the pure share-link grammar `lib/sharing/{deep-link,link,share-name}.ts`, which the `argv` filter reads (S5b), and the dependency-free `lib/tinydoc/format.ts`, the `TINYDOC2` codec main wraps exports with and backups will write (P2.8b), and the pure `lib/library-format/` with `lib/library/folder-rules.ts`, the `library.json` v1 reader, writer and row mapping that Export all, Restore from backup and the mirror use (LJ1). P4.0 adds the pure `lib/clean-text.ts` (version labels) and `lib/identity-rules.ts` (`identity.set`); P4.4a adds `lib/crypto/labels.ts`. |
| `desktop/preload` | anything except `desktop/shared` and `electron` |
| `lib/platform/desktop` | `desktop/{main,preload,storage}` |
| `app`, `components`, `hooks`, `lib` | `desktop/**` except `desktop/shared` types; `lib/platform/desktop/**` except from `components/desktop/desktop-root.tsx` |
| `components/document-editor/**`, `hooks/use-yjs-document.ts` | `lib/platform/{web,desktop}/**`, `lib/collab-session.ts` |
| `components/library/**` (with `app/(library)/**` and `lib/platform/web/library/**`) | `lib/collab-session.ts`, `hooks/use-synced-tabs.ts`, `hooks/use-connection-state.ts`, `lib/offline/**`, `lib/analytics*.ts` (web library §7.3). Inferred here: also `components/desktop/**` and `lib/platform/desktop/**`, so the web library can import it. |

---

## 4. Ports

Each port has its own types-only file in `lib/platform/` (P2.1): `doc-session.ts`, `doc-store.ts`, `document-index.ts`, and the same for the ports still to come. There is no `ports.ts`.

**P2.1 amendments to the shapes below.** `DocSession.open` returns a handle at once (`ready` starts false), with `getState()` (`ready`, `authoritative`, `readOnlyReason`, `error`), `subscribe`, `flush` and `release`, and `DocSession.flush()` saves every open document. `DocStore.load` returns `snapshot: null` before the first compaction. `append` takes `snippet` and `schemaTo` beside `title`. `compact` resolves with `{ foreign }`: always null on desktop; the web library's merge-into-snapshot rule (web library §2.5) returns another writer's content there, which `local-session` applies with `STORAGE_ORIGIN` and never appends. This is the one addition to the port the web library needs, because `IdbDocStore` cannot reach the Y.Doc. Stored origins are `local`, `migration`, `remote` and `restore`; `local-session` maps Yjs transaction origins onto them.

| Port | Shape | Web sandbox | Web library (D3) | Desktop |
|---|---|---|---|---|
| **`DocSession`** | `open(docId) → { doc, awareness, provider: HocuspocusProvider \| null, ready, authoritative, readOnlyReason, subscribe, release }` | An adapter over `acquireCollabSession`: `authoritative` = server synced, `readOnlyReason` = `rejectedReason` | `web-doc-session.ts`: `local-session` over `IdbDocStore` for the writer tab; a read-only mirror (`open_elsewhere`) in other tabs | `local-session` (§5.1) |
| **`DocStore`** | `load(docId) → { snapshot?, updates[], maxSeq, schema, trashed? }` · `append(docId, { origin, update, title? }) → seq` · `compact(docId, state, upToSeq)` · `close(docId)` · `flush()` | none: the sandbox keeps `LocalDocStore` inside `collab-session` | `IdbDocStore` (W2): strict appends, merge-into-snapshot compaction (W-D3) | `IpcDocStore` (§5.2) |
| **`DocumentIndex`** | `snapshot() → { rev, ready, items }` · `subscribe(cb(type: load \| change, snapshot))` · `create`, `rename`, `move`, `trash`, `restore`, `destroy` (P2.3, `lib/platform/document-index.ts`); `pin`, `purge`, `searchTitles` and folders join with P2.7a/b | `GlobalTabsIndex` (`lib/platform/web/global-tabs-index.ts`, P2.3): the `global-tabs` logic moved out of `useSyncedTabs` | `IdbDocumentIndex` (W2), with the rev feed over BroadcastChannel | `IpcDocumentIndex` over `docs`, `folders` and the tag tables, with a change feed |
| **`AppShell`** | `onFlushRequested(cb)`, `confirmFlushed()`, `openExternal`, `reveal(docId)`, `onMenuIntent`, `updateStatus`, `installUpdate`, `copyDiagnostics` | `beforeunload` guard (today's `useUnsyncedChangesGuard`), `window.open` | `BrowserShell`: flush on `visibilitychange`, `pagehide` and `blur`; no `reveal` | `ElectronShell`. Registers no `beforeunload`. |
| **`BlobStore`** (D4) | `put(docId, bytes, mime) → { hex }` · `url(hex)` · `get(hex)` · `has(hexes)` · `recount(docId, hexes)` · `gc(now)` (image store §3.1) | none: the sandbox stays inline | `IdbBlobStore` (W11) with reference-counted object URLs | `IpcBlobStore` → main → worker; files under `<library>/assets/` |
| (Live) `SyncAttachment` | `attach({ doc, awareness, serverUrl, name, token }) → detach` | the web's built-in provider | `HocuspocusProvider` on the shared socket, `import()`ed when needed (W10) | `import()`'d only when a live document opens |
| (Live) `ShareService`, `SecretStore` | share flow; `safeStorage` in main | none | `fetch` to the share endpoints; `IdbSecretStore`, unencrypted (web library §8.2) | main |

**How a port is selected.**
- `app/page.tsx` renders `EditorApp`, and `app/page.desktop.tsx` renders a dynamic `DesktopRoot` (`components/desktop/desktop-root.tsx`).
- Each root puts its `DocSession` factory and index into `DocSessionContext` **inside the component**, never at module scope.
- `use-yjs-document` reads the factory from that context. So `collab-session` (which adds window listeners when it loads, `collab-session.ts:321-326`) never enters the desktop graph, and the editor chunk imports neither adapter.

**Shared editor changes** stay within their lines in the editor-chunk ledger (owner D23, ≈1,540 B gz in all, ≈1,580–1,660 B with D41's conditional phone line; P2.2's line, no provider plus `WriteGate` and the decoration-host stub, is 300 B; details spec §1 rule 5), checked by the chunk script on both targets, with `EDITOR_CHUNK_BUDGET_BYTES` lowered to `main` plus the ledger:

1. **`provider` becomes `HocuspocusProvider | null`.** `CollaborationCaret` is configured with the session's stable `awareness` (**decided in P2.2**, against the extension's runtime: the caret reads only `provider.awareness`, so it gets `{ awareness, on, off }`; UniqueID also finds that option and waits for its `"synced"` event, so `on` and `off` forward to the provider of the moment through a ref, and with no provider nothing is waited for). The `useMemo` deps hold `awareness`, never the provider, so a provider attached later never rebuilds the extensions array.
2. **`CollabStatusGroup` renders only when `provider` is non-null.** Today it calls `useConnectionState`, which **creates the shared socket**, so a Local document would dial the server. The desktop chip is rendered by the desktop shell, outside the editor chunk.
3. **Seeding stays as it is.** `authoritative` feeds the existing `serverSynced` prop, and `local-session` sets it once hydrate finishes, because the library *is* the authority. The seed effect (`use-document-editor-effects.ts:78`) runs unchanged, and `data-server-synced` doubles as the readiness hook for the `local` and `electron` projects. (Live) A joined document becomes authoritative only after its first server sync.

---

## 5. Storage

### 5.1 `local-session` (renderer, about 100 lines)

```text
open(docId):
  registry claim (main) → already_open → main focuses the owning window, return
  { snapshot, updates, maxSeq, schema } = DocStore.load(docId)    // no timeout: wait, or show "Library unavailable" after 10 s
  apply snapshot + updates with origin HYDRATE                    // never appended
  if schema > DOC_SCHEMA → readOnlyReason = "doc_too_new"
  else run DOC_MIGRATIONS[schema+1..] in doc.transact(MIGRATION_ORIGIN), outside undo, appended with schemaTo
  doc.on("update", (u, origin) → origin !== HYDRATE && batcher.push(origin, u))
  ready = authoritative = true                                    // then the editor mounts and y-tiptap binds
release(docId): deferred 1 s (same tick re-open reuses the session), then batcher.flush → compact → DocStore.close
```

- **Migration order is a hard rule.** Migrations run after hydrate and before the editor binds. y-prosemirror deletes whole text runs whose marks the schema doesn't know (`lib/yjs-mark-migration.ts:13-14`).
- **The hook list starts empty.** Legacy-mark renames and the editor-root sweep run at import, on `.tinydoc` and web downloads, through the same pure functions in `lib/doc-migrations/` (D-A5).
- **Titles:** the renderer sends the first heading's text with an append (`title?`), so the worker never parses Yjs.
- **Per-document view:** `open` also reads the document's `doc_view` row and returns `{ width, place }` before the editor mounts, so `PageFrame` renders at the document's own width with no jump (preferences design §5.8).
- **Inline images** convert to asset refs on idle, **after** the editor binds, not in this hook: hashing and `put` are async, and the bytes must be durable before the reference exists (image store §5.5).

### 5.2 `IpcDocStore`: batching and compaction

- **Batching** (D-A2):
  - Updates are merged per (document, origin) with `Y.mergeUpdates`, flushed 250 ms after the last update or 1 s after the first.
  - Blur, `visibilitychange` to hidden, close, quit and the flush request flush immediately.
  - Each document has one append in flight. Each batch is one transaction, so one fsync.
- **Retry:** unacked batches are resent after a worker restart. That is safe because applying a Yjs update twice changes nothing.
- **Failure:** a failed append (disk full, I/O error) keeps its batch queued and retries in order with backoff, and is never skipped. A gap would strand every later update from that client. App health becomes `cant_save` (details spec §1, rule 3).
- **Compaction** (D-A3):
  - **Triggers:** more than 500 rows since the snapshot, more than 1 MiB of rows, or close. It runs in `requestIdleCallback`, except on close, so the encode never lands on a keystroke.
  - **Steps:** wait until no append is in flight; in the same task, take `X` = the highest acked `seq` and `state = Y.encodeStateAsUpdate(doc)`; send `compact(docId, state, X)`. The worker runs `BEGIN, UPSERT snapshots, DELETE updates WHERE doc_id = ? AND seq <= X, COMMIT`. Batches still queued are in `state` and are appended later with `seq > X`; the overlap is harmless.
- **Invariant** (why there's no compare-and-set): **while a document is open, its window's renderer is the only writer of its content.**
  - Every row with `seq ≤ X` was either loaded into this Y.Doc or appended from it, so the encoded state covers every row it deletes.
  - Main's registry enforces the invariant, and the worker refuses content writes from main for any document the registry holds open: import-into, restore, purge, migration-at-import.
  - (Live) Remote updates are also appended by this renderer, so the invariant still holds.
  - **The invariant must be revisited** before "multiple windows on one document" (deferred, plan §15) ships. The web library's rule (merge into the stored snapshot, delete only the rows this session applied; web library W-D3) is the candidate.

### 5.3 Tables (Local release)

```text
meta(key PRIMARY KEY, value)       -- format_version, yjs_encoding='v1', library_id, unclean_exit, last_daily_copy,
                                   -- prefs (JSON, validated by lib/prefs/schema.ts; preferences design §5.2)
docs(id TEXT PRIMARY KEY, title, folder_id, sort_key, pin_key, pinned, created_at, modified_at, opened_at,
     trashed_at, trash_group, trashed_from, schema INTEGER, lineage TEXT NOT NULL, size_bytes, snippet,
     mirrored_at,                  -- the details spec §6.3 columns
     link_key TEXT NOT NULL UNIQUE,  -- 32 hex, random; minted at insert, never lazily (v8, S16; search-linking §4.1)
     kind TEXT NOT NULL DEFAULT 'doc')  -- v7: 'doc' | 'template' (onboarding §3.2)
import_sources(doc_id TEXT PRIMARY KEY REFERENCES docs(id) ON DELETE CASCADE,
     relative_path TEXT, source_app TEXT,   -- v7: path inside the import set; LK5 "Link imported notes"
     source_hash TEXT, imported_at)         -- duplicate skip (onboarding §4.3); to confirm, see below
snapshots(doc_id TEXT PRIMARY KEY, data BLOB, upto_seq INTEGER)
updates(seq INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT, data BLOB, origin TEXT, created_at)
folders(id TEXT PRIMARY KEY, parent_id, name, sort_key, trashed_at, sort, view, "group")
tags(id TEXT PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE, color)     -- D7, details spec §3
doc_tags(doc_id, tag_id, PRIMARY KEY (doc_id, tag_id))
doc_view(doc_id TEXT PRIMARY KEY REFERENCES docs(id) ON DELETE CASCADE,
         width TEXT,               -- narrow | standard | wide | full; NULL = inherit the app default
         place TEXT,               -- continue position: a data-toc-id
         remote_images INTEGER NOT NULL DEFAULT 0)                    -- D10, preferences design §5.2
blobs(hash TEXT PRIMARY KEY, mime, size, width, height, created_at, origin)  -- P2.6b; bytes are files in assets/
doc_blobs(doc_id, hash, kind, dropped_at, PRIMARY KEY (doc_id, hash, kind))  -- kind: provisional | current | version
INDEX updates(doc_id, seq); INDEX docs(folder_id, trashed_at, opened_at); INDEX doc_blobs(hash)
INDEX import_sources(source_hash)
-- Format 3 (P4.0, format-3.ts): remotes (secrets sealed by main), versions (pre-wipe is a kind)
-- Format 4 (P4.4d, format-4.ts): share_blobs(share_id, hash, confirmed_at), WITHOUT ROWID; a trigger deletes a share's rows with its remotes row
-- Format 3 also has docs.remote_changed_at (P4.8's Updated marker, stamped by remote appends)
```

`tags`, `doc_tags` and `doc_view` are created by P2.6, so no later migration is needed. **v7 (one P2.6/W2 amendment):** `docs.link_key`, `docs.kind` and `import_sources` are created by P2.6 too. Every insert mints `link_key` (v8, S16: `NOT NULL`, never lazily, so two synced devices can't mint different keys later). Duplicate, New from Template and `.tinydoc` import always get a new `link_key`; only a backup zip or `library.json` restore keeps it (S8c). Search, backlinks and the ⌘K picker skip `kind='template'`. **To confirm:** the staff review listed `import_sources(doc_id, relative_path, source_app)`; the onboarding design keys duplicate skip (never cut, D30) on `source_hash`. Both are kept here, keyed by `doc_id` with an index on `source_hash`, until the owner confirms the shape. `blobs` and `doc_blobs` arrive with P2.6b (image store §3.2). Comments live in the Y.Doc's `comments` root, not in a table.

### 5.4 Storage worker modules (`desktop/storage/engine/`)

| Module | Job |
|---|---|
| `open.ts` | Opens the database:<br>- **path:** `app.getPath('userData')`, with `%LOCALAPPDATA%` on Windows (plan Appendix A, P2.6), and refuses to open inside iCloud Drive, OneDrive or Dropbox<br>- **lock file:** `library.lock`, holding the pid; a stale lock is detected with a pid liveness check<br>- **pragmas:** WAL, `synchronous=FULL`, `fullfsync` on macOS<br>- **unclean exit:** the `unclean_exit` flag is set on open and cleared on clean shutdown, and `quick_check` runs if it was still set |
| `migrations.ts` | `format_version` runner:<br>- **newer than the app:** read-only, with `library_too_new`<br>- **older:** take `VACUUM INTO library.pre-v<n>-<utc>.sqlite` (keep 2), then run each step in its own transaction; a failure means read-only with `migration_failed` |
| `content.ts` | `load`, `append` (an INSERT plus the `docs` title and `modified_at`, in one transaction), `compact`, `stateOf` (`Y.mergeUpdates`, for `.tinydoc` and restore) |
| `index.ts` | CRUD on `docs` and `folders`, `rev` and the change feed, metadata search (D-A8: titles, tags, folder names and properties, matched on normalised strings; never body text), purge of Trash after 30 days |
| `daily-copy.ts` | Once a day on the first idle: a copy to `daily/library-<local date>.sqlite`, keeping 7. Since decision 5 (P2.6), the copy is `copy-library.ts`, run in its own thread; see "Daily copies off the writer" below. "Restore from a daily snapshot" opens a copy read-only and returns one document's state, which the renderer applies to the open document as a forward edit through `updateYFragment` (the `schema-repair.ts` approach). |
| `mirror.ts` | For each document where `modified_at > mirrored_at` and the renderer has sent Markdown: write `<clean title>-<short id>.tinydoc` (`TINYDOC2`: magic, JSON header with `v`, `minReader`, `enc: null` and `lineage`, then `stateOf`; v8, S8) and `.md`, writing each to a temp file and then renaming it. It keeps one current copy per document. When a document is permanently deleted, its copies move to `Deleted/` and are removed after 30 days. Image files go once to `assets/<hex>.<ext>` beside them, and backup `.tinydoc` files reference them as external assets (image store §5.4). No build writes or reads `TINYDOC1` (D40). |
| `filenames.ts` | Cleans names: path separators, `..`, Windows reserved names, trailing dots and spaces, and paths over 240 characters |
| `assets.ts` (P2.6b) | Owns `<library>/assets/`: the temp-fsync-rename write order, dedupe, the startup `tmp/` sweep, `recount` and GC with a 30-day grace (image store §3.2–§3.4). |
| `jobs.ts` | One queue. Foreground calls run first; daily copy and mirror run on idle, meaning 30 s without an append. Each job yields between documents. |

**Daily copies off the writer (P2.6 decision 5).** `VACUUM INTO` on the storage worker blocked every append and the quit flush behind it: up to 9 s for a 240 MB library on `windows-latest`. Moved to a second `worker_thread`, it still couldn't be stopped: `terminate()` doesn't interrupt a native SQLite call, Node joins worker threads on exit, and Electron 45's `node:sqlite` has no `interrupt()`. (`backup()` restarts on every write from the writer, so it never finishes while someone types.) So:
- `copy-library.ts` copies in batches from one snapshot. The library is attached read-only (`mode=ro`) to the copy's own connection, and the whole copy is one transaction there. Tables are created from `sqlite_master` verbatim, then the rows, then indexes and triggers. `sqlite_sequence`, `user_version` and `application_id` are copied too. Batches hold at most 256 rows or about 1 MiB (4 MiB until #223), sized by `LENGTH()` from the record headers, and the copy yields between them and between every step of its tail (each index, each table's count, the foreign-key check, `integrity_check`, `COMMIT`). It writes the step it is in to a word shared with the storage worker, so a stop it can't answer still says where it was stuck.
- The copy is verified before it is kept: row counts per table against the snapshot, and `integrity_check`, all inside the transaction. On a mismatch it rolls back. Only a verified copy is renamed over the day's file, then a passive WAL checkpoint runs. A failure keeps the previous copies, records `daily_copy_failed` and retries on the next idle pass.
- `copy-worker.ts` runs the copy in a thread that the storage worker starts. The writer never waits on it.
- On quit (`copy-stop.ts`, #223), the worker asks the copy thread to stop; at its next yield the thread rolls back, closes its files and answers (milliseconds). If it hasn't answered in 400 ms it is stuck in one native call (seen on a loaded Windows runner: a slow write, `integrity_check` or the `COMMIT` fsync), so the worker `terminate()`s it and closes the library without waiting: the copy only reads the library through its own read-only connection, and the quit checkpoint never waits for readers. The worker replies, so main has a closed library and a released lock; then it waits for the thread to exit (until 1.3 s after the stop) and deletes the partial file and then its rollback journal (`<partial>-journal`, there while the copy's transaction is open), retrying while Windows reports them busy, and keeps the previous copy. Main counts the reply as a clean close and waits for the worker's exit only while the 2 s budget lasts. The next open sweeps any partial or journal left behind (a kill leaves both), and no copy starts while today's partial or its journal is still there (still held on Windows), so a copy never writes into a leftover file; the next idle pass tries again. Soak `T4-copy` checks this on all three OSes: every typed edit stored, a clean shutdown within 2 s, no partial or journal, and the previous copy byte-identical; each stop that had to terminate names the copy step it was stuck in.
- **Upgrade path (option B):** once P2.5's main process exists, `VACUUM INTO` can run in an Electron `utilityProcess`, which `kill()` stops at once. That would give back `VACUUM INTO`'s compaction of free pages. The batched copy keeps every row and skips the library's free pages, so its size is close; T8 reports both.

**Format 2 (P2.6d).** The schema, migration, relationship layer and engine transactions follow the [offline data-model revision](2026-11-22-offline-data-model-revision.md) §3 and §4, which wins over §5.3 above for the points it names. As built:
- `format-2.ts` holds the one 1→2 rebuild step. A new library is created at format 1 (with `auto_vacuum = INCREMENTAL`) and runs the same step with no backup, so a fresh file and a migrated one have identical `sqlite_master` text (SQLite stores a renamed table as `CREATE TABLE "docs" (…)`).
- `migrations.ts` runs rebuild steps in the revision's §3.1 order. It exposes a boundary hook that soak T24b kills at.
- Operations live in `folders.ts`, `tags.ts`, `docs-copy.ts`, `derive.ts` and `queries.ts`. `repair.ts` is P2.6f's.
- A document trashed on its own keeps its folder only in `trashed_from`, so `ON DELETE RESTRICT` never blocks a later purge of that folder.
- The 32 MiB cap measures `size_bytes`. An update is delete-only when `Y.parseUpdateMeta` reports no clock range: `encodeStateVectorFromUpdate` skips clients that don't start at clock 0.

**As built in P2.6.**
- **Modules.** `index.ts` is `library-index.ts` (not a barrel). `library.ts` holds the open order, the registry and the lifecycle; `lock.ts`, `cloud-folder.ts`, `sql.ts`, `driver.ts` (the `SqliteDriver` seam and SQLite error mapping) and `host.ts` (an injected `StorageHost` for files, the pid check and the clock) keep the engine free of `node:*`. `jobs.ts` is two lines in the worker: idle jobs run between requests after 30 s without a write. `mirror.ts`, `filenames.ts` and `assets.ts` come with P2.10 and P2.6b.
- **Open order.** Cloud-folder refusal, lock, pragmas, schema creation for a new file, then `format_version` before any other write (a newer library is reopened read-only and never written), then `quick_check` if `unclean_exit` was set (a failure is read-only, `corrupt`), then migrations, then `unclean_exit` is set.
- **Registry in the worker too.** `load` claims a document for a window; another window's `load` is `already_open`; an append or compaction from any window that doesn't hold the document is `forbidden`, as §7 requires of main; purge (and P2.8's import-into and restore) is `document_open` while any window holds it. After a worker restart, main replays its registry with `claim(docId, owner)`.
- **Compaction guards.** A compaction older than the stored snapshot is a no-op. An `upToSeq` past the document's last row is `invalid_argument`. `updates.seq` is `AUTOINCREMENT`, so a seq is never reused after the newest rows are compacted away.
- **`docs.schema`** defaults to 0, which is `DOC_SCHEMA` while `lib/doc-migrations` lists no steps.
- **Import guard.** `checkImport` (`lib/doc-migrations/import-guard.ts`) refuses a state over 64 MiB (`import_too_large`), bytes that aren't Yjs (`corrupt`), and nodes, marks or roots the build doesn't know (`unknown_schema`; legacy `link` and `code` pass, the import migrations rename them; roots: `default`, plus `comments` in P4.11). P2.8 calls it before anything is written.

**Backup failures.** EPERM, EACCES and Defender blocks on the backup folder raise app health `backups_failing` (§6.1; plan §5.5 "Backups failing"). The library itself is never affected.

**The readable backup folder, as built (P2.9b follow-up).** The mirror runs in main, not in the storage worker, and makes its Markdown in its own thread instead of the renderer (D-A7 predates the headless serializer):
- `desktop/main/backup/`: `backups.ts` schedules a pass a minute after launch, then every 5 minutes, at once for Back up now and after the folder changes (one at a time; requests during a pass coalesce into one more). `mirror.ts` reads the library through ordinary storage calls (`sidebar`, `trashList`, `stateOf`, `docIdentity`, `readAsset`) and writes only documents whose `modified_at` differs from the folder's record; a document changed in the last 30 s waits for the next pass unless forced.
- **No library column.** The record of what was written is `.tinydocy-backup.json` in the folder itself: the `library_id` that wrote it, document id → stem, `modified_at` and `md: false` when the `.md` failed (retried next pass), stems in `Deleted/` → when they moved, and `others` (another library's stems with the library that wrote each, never moved; this library's own former stems are taken back when it writes them again). A new folder starts empty and mirrors everything. It is re-validated on every read: an entry whose id isn't a UUID, or whose stem isn't one safe path component ending in that document's short or full id, is dropped.
- **Brakes.** A different `library_id` (a reinstall) turns the old entries into `others`. The brake counts only documents newly gone since the last pass: more than 10 and over 20% of the folder's documents, or an empty library, marks them `held` (files stay, `backupHeld` in the status). Held entries move to `Deleted/` after `HELD_RELEASE_PASSES` (3) passes with nothing newly missing *and* `HELD_RELEASE_MS` (24 h) since they were first held (`heldSince`), in a non-empty library, or at once with Settings' **Move to Deleted** (`backup.releaseHeld`); a held document that comes back is current again. A restore that imports `<stem>.tinydoc` from this folder adopts the stem (`adoptStems`): it leaves `others` (or a held entry) and its files move to `Deleted/`, so a reinstall, or two computers sharing a folder, never leaves two current copies. One file that can't be written (EPERM, EACCES, a locked file on Windows) is a per-file failure retried next pass; the end-of-pass manifest write is the probe, so only a folder that refuses it reports a problem. A `.md` moved to `Deleted/` has its `assets/` links rewritten to `../assets/`. A chosen folder that had a manifest (`backupFolderReady` in `meta('prefs')`) and no longer does is `missing`, so an empty mount point is never filled. `Deleted/` and `assets/` must be plain folders (`lstat`), never links or junctions (`unsafe`).
- **Restores pause moves.** While Restore from backup… reads files (`withMovesPaused`), passes still write documents but move, hold, release and purge nothing; a Move to Deleted or an adoption asked meanwhile runs on the next pass.
- **Image cleanup (image store §5.4 "Backup asset GC weekly").** The manifest records the image files this library wrote (`assets`, hex → extension; on a library change they become `otherAssets`, never deleted), the images each document's current or held copy links to (`docRefs`, by document id; a `.md` that failed keeps its old links too), and those each `Deleted/` copy links to (`deletedRefs`, by stem, copied when its files move there and dropped only at purge, so a document that comes back with the same stem never loses either copy's images). At most once a week (`ASSETS_GC_INTERVAL_MS`), a pass with no failed files deletes the files in `assets` that neither map links to, after checking `assets/` isn't a link. Files no manifest wrote are never touched. The manifest is compact JSON; if the image records would take it past `MAX_MANIFEST_WRITE_BYTES` (512 KiB under the 8 MiB read cap), image tracking is switched off for that folder (`imageTracking: false`, so nothing is ever cleaned up there) rather than writing a manifest that can't be read back. 2,000 documents with 20 images each take about 5.9 MB.
- **Cost.** The manifest is saved every 2 s during a pass and at its end; a scheduled pass is skipped when nothing changed since the last good one (index changes and `doc.append` mark it dirty); temp files (`.tdy-<uuid>.tmp`) are swept on a folder's first pass of the session, so a quit mid-write leaves at most a few hidden files until the next launch.
- **Names.** `<clean title>-<first 8 hex of the id>` (`lib/filenames.ts`), the whole id when two documents' short stems clash; every name passes `isSafeName` and `childPath` (one component, directly inside the folder) before any file call.
- **Markdown thread.** `desktop/backup-thread/worker.ts` (`backup-worker.cjs`, a `worker_thread`) runs `exportMarkdown`; main only sends bytes and gets text back, 20 s per document, then `terminate()`. A document the headless schema can't read still gets its `.tinydoc`.
- **Folder.** The default `~/TinyDocy Backups` is created when missing; a folder the person chose never is (it reads as `missing`). The choice is the main-only `backupFolder` field of `meta('prefs')` (preferences design §2.1 row 21), set only from main's native picker. A failing pass reports `permission`, `disk_full`, `missing` or `unavailable` in `backup.status`; the app-health ⚠ is a follow-up.

---

## 6. State machines

### 6.1 Document sync and editability (`lib/sync/doc-sync-state.ts`)

The reducer is pure: `(state, event) → state`, with no imports. The chip is a pure function of `(sync, editability, appHealth)`, held in a lazy table in `components/desktop/status-chip/present.ts`. A table test covers every row of plan §5.5.

```mermaid
stateDiagram-v2
  [*] --> Local: "create / import / open"
  [*] --> Joining: "(Live) open link"
  Local --> Sharing: "(Live) SHARE_CONFIRMED"
  Sharing --> Live: SHARE_COMMITTED
  Sharing --> Local: "SHARE_FAILED / CANCELLED / APP_RESTART"
  Joining --> Live: SYNCED
  Joining --> ViewOnly: "SYNCED as view role"
  Joining --> Ended: "REFUSED not_found / link_reset / sharing_stopped"
  state Live {
    [*] --> Connecting
    Connecting --> Online: SYNCED
    Online --> Connecting: SOCKET_DOWN
    Connecting --> Offline: "GRACE_ELAPSED / NAV_OFFLINE / CAPTIVE"
    Offline --> Connecting: "NAV_ONLINE / RETRY_NOW / BACKOFF_TICK"
  }
  state "Paused (too large / update needed / refused / busy / comments full)" as Paused
  state "View only" as ViewOnly
  state "Ended (stopped / link replaced / expired)" as Ended
  state "Sharing off" as SharesOff
  Live --> Paused: "REFUSED size, 1009, client_outdated, schema_rejected, rate, comments_full"
  Joining --> Paused: "REFUSED client_outdated or rate"
  Paused --> Live: "busy: BACKOFF_TICK, others: APP_VERSION_CHANGED / SIZE_BELOW_LIMIT / RETRY_NOW"
  Live --> ViewOnly: ROLE_VIEW
  Live --> Ended: "REFUSED sharing_stopped / link_reset / expired"
  ViewOnly --> Ended: "REFUSED sharing_stopped / link_reset / expired"
  Live --> Removed: "REFUSED removed"
  ViewOnly --> Removed: "REFUSED removed"
  Live --> SharesOff: "FEATURES shares=off, detach, no auto-retry"
  SharesOff --> Live: "FEATURES shares=on"
  Live --> Local: "STOP_SHARING / STOP_SYNCING_HERE"
  Ended --> Local: KEEP_AS_LOCAL
  Removed --> Local: KEEP_AS_LOCAL
  Ended --> Sharing: "SHARE_AGAIN (never from Removed)"
```

**Local release.** Only `Local` is reachable. The reducer and the chip ship anyway, so the Live release adds rows to the table without restructuring. *As built (P4.0):* both, with every Live row; the driver and the chip's UI are P4.4.

**Live rules** (sketch):
- **Every refusal ends in a stop or a jittered backoff:** 2 s base, doubling, 5 min cap, ±50%.
- **Unknown reasons** go to Paused(refused) and are never retried automatically. **Captive portal:** HTML or a TLS error leads to Offline, never to a refusal.
- **Paused reasons persist**, except busy, in `remotes.status_reason`, so a restart never redials a document the server refused. That includes `comments_full` (comments design §7.3), whose recovery is Retry after deleting comments.
- **Downgrade or reset while edits are unsynced:** before the fork, `flush(docId)` runs and its ack is awaited, because the batcher may still hold up to 1 s of edits. *As built (P4.4c):* only a downgrade forks; a reset ends the share and the copy stays editable.

**Editability**, highest priority first:

| Reason | Source | Effect |
|---|---|---|
| `library_too_new` | the worker's `format_version` guard | Whole app read-only. Banner: "Update TinyDocy to edit your documents." |
| `doc_too_new` | `docs.schema` > `DOC_SCHEMA`, or the schema guard's `outdated` | Read-only, chip "Read-only", action Update |
| `unrepairable` | the schema guard | Read-only, with today's copy |
| `view_only` (Live) | sync is ViewOnly | Read-only, enforced by `WriteGate` in the editor (details spec §1); updates are never dropped after they exist |

**App health** (not a document state): `backups_failing`, `library_unavailable`, `saving_behind` (more than 4 MiB unacked), `cant_save` (a failed append is being retried, details spec §1 rule 3). It shows as the ⚠ on "Local", and in Settings.

**Web library rows** (the same reducer, web library §7.1): editability gains `open_elsewhere` (another tab is the writer), and app health gains `library_removed` and `library_reload`.

### 6.2 Open-document registry (main)

```mermaid
stateDiagram-v2
  [*] --> Closed
  Closed --> Open: "doc.open from window A"
  Open --> Open: "doc.open from window A again (idempotent)"
  Open --> Open: "doc.open from window B → already_open, focus A"
  Open --> Closing: "doc.close / window closed / render-process-gone"
  Closing --> Closed: "in-flight appends acked or dropped with the renderer"
```

Main and the worker run content writes (import-into, restore, purge, import migrations) only in `Closed`. Otherwise they return `document_open`.

### 6.3 App lifecycle

```mermaid
stateDiagram-v2
  [*] --> Starting: "single-instance lock"
  Starting --> Ready: "worker ready ok + first window shown"
  Starting --> ReadOnlyLibrary: "format_version newer"
  Starting --> NeedsRestore: "library missing, backups found"
  Starting --> Failed: "lock held / cloud folder / open error"
  Ready --> Flushing: "before-quit or installUpdate"
  ReadOnlyLibrary --> Flushing: "before-quit or installUpdate"
  Flushing --> WorkerShutdown: "every window flushed, or 3 s"
  WorkerShutdown --> Exiting: "checkpoint + close done, or 2 s"
  Exiting --> [*]: "app.exit or quitAndInstall"
  Exiting --> [*]: "still alive 5 s later → the exit watcher kills it (#430)"
  Ready --> Ready: "worker crashed → restart (max 3 per min), batches resent"
  Ready --> Degraded: "3 crashes in 1 min → read-only, Library unavailable"
```

- **Quit budget:** `Flushing` gets 3 s (every window flushes its batches), then `WorkerShutdown` gets 2 s (checkpoint, clear `unclean_exit`, close, release the lock), and then the worker is terminated. The WAL keeps every committed row. A daily copy never counts against this budget: it runs in its own thread, which shutdown stops in milliseconds, or after 400 ms terminates and stops waiting for (§5.4, decision 5, #223). Main's wait for a worker still opening comes out of the same 2 s. The worker's appends commit throughout, so the final batch is durable.
- **Exit watcher (#430):** `app.exit()` stops main's loop at once (`quit` and the process `exit` event fire before it returns), then teardown joins every worker thread. A thread stuck in one native call holds that join forever: a storage worker that shutdown terminated in a SQLite step or checkpoint, as on a loaded Windows runner. By then no timer in main can fire, and `process.exit()` takes the same path, so main can't end itself. Every exit, the normal one and the watchdog's (6 s, whatever is pending), therefore runs the updater's install at quit (`beforeExit`, which can take seconds: an AppImage install copies the new image and runs it) and only then spawns an exit watcher outside main (`exit-watcher.ts`) just before `app.exit()`. On the normal path storage has closed or been terminated by then; on the watchdog's a checkpoint or the daily copy may still be running, and the watcher can cut it short 5 s later (the WAL keeps every committed row). If main is still alive `EXIT_BACKSTOP_MS` (5 s: Electron's ordinary teardown after `app.exit()` took up to 2.9 s on a loaded Windows runner and 1.5 s on macOS, and 1 s killed healthy quits, #449) later, the watcher kills it (SIGKILL; on Windows `Stop-Process`, which calls `TerminateProcess` with -1, a non-zero code Node reports as 4294967295) and appends `forced_exit <UTC time>` to `<userData>/exit-watcher.log`, which the next launch reports as `exit_forced_last_run` and removes. The watcher is an OS shell, not Electron: the `RunAsNode` fuse stays off, and a `utilityProcess` is killed by the very teardown it would watch. On macOS and Linux, `/bin/sh` watches a stdin pipe that closes when main dies, and kills only while it is open, so never a reused PID; its `PATH` is `/usr/bin:/bin:/run/current-system/sw/bin` (the last for NixOS), and without `sleep` or `cat` there it kills nothing. On Windows, System32's Windows PowerShell waits on main's process object and stops that same object, after checking the PID's process started before the watcher was spawned (cmdlets and core types only, so Constrained Language Mode doesn't stop it). It is spawned without `detached`: a detached `powershell.exe` has no console and never ran its script on the Windows runners, and a child Node doesn't detach joins main's kill-on-close job object, so the watcher ends with main, writes its line before the kill, and never outlives main; every Windows quit therefore starts a hidden `powershell.exe`, which endpoint security may flag, and where PowerShell is blocked the quit goes on unwatched. The `exit` mark carries `watcher` (`spawned`, meaning only that the spawn returned, or `failed`) and `watcherMs` (about 1 ms on macOS). A worker shutdown terminates is logged as `storage_terminated` with the op it was running (`exit` when it had answered everything but didn't end) and for how long.
- **Re-entrancy:** `quitAndInstall` fires `before-quit` again, and the coordinator ignores it once it is past `Flushing`.
- **No `beforeunload` on desktop.** It would silently block quitting (`editor-app.tsx:58-62`). P2.5 (#106): main answers every `will-prevent-unload` with "unload anyway", never closes windows during a quit (it exits after the flush), and asks each window to flush through `app.flushRequested`. The preload answers `app.flushed` once the page's flush listeners settle, or at once when the page has none, so a window with nothing in memory costs nothing.
- **Closing one window** runs the same flush for that window alone (3 s), then destroys it; on Windows and Linux the last window's close then quits.
- **Linux spellcheck (#100)** uses bundled Hunspell dictionaries only (`desktop/resources/dictionaries/`, source and licences in its `SOURCE.md`; en-US today). Chromium would otherwise download them from Google at startup. A `file://` download URL can't serve them: the browser's URL loader has no `file:` handler (`ERR_UNKNOWN_URL_SCHEME` on Electron 45). So before `ready` main copies each bundled `.bdic` into `<userData>/Dictionaries/`, where Chromium looks first, sets the bundled languages, and keeps the download URL on a closed loopback port, so a missing or renamed dictionary (Chromium versions the file name, `en-US-10-2.bdic`) fails on the machine and never reaches the network (`spellcheck.ts`, `dictionaries.ts`). If nothing could be copied, spellcheck is off. The build checks each file's pinned size and SHA-256; main re-copies a file whose SHA-256 differs and deletes the language's other versions. Licence notices ship outside `app.asar`, in `<resources>/licenses/` (electron-builder `extraResources`, checked in each installed app by `desktop/build/check-licenses.ts`). Any language P2.9c's spellcheck preference offers on Linux must be a bundled one.
- **Windows deep links:** Electron exits before the app runs when anything follows a URL argument (CVE-2018-1000006). The app registers `tinydocy://` on first start with the URL as the last argument (`"…\TinyDocy.exe" "%1"`); anything that launches the app with a link (P2.8 file opens included) must keep it last.

---

## 7. IPC contract

`desktop/shared/ipc-contract.ts` declares every channel once, with guard-built types:

```ts
export const IPC_BUILD = "<git sha>";            // preload sends it at startup; main refuses a mismatch (build_mismatch)

export const calls = {                           // renderer → main (ipcRenderer.invoke); main forwards doc.* and index.* to the worker
  "doc.open":    { req: obj({ docId: uuid }), res: obj({ snapshot: opt(bytes(MAX_DOC)), updates: arr(bytes(MAX_DOC)), maxSeq: int(), schema: int(), trashed: bool }) },  // trashed: in the Trash when loaded, so a window keeps it read-only before its library loads (#480)
  "doc.append":  { req: obj({ docId: uuid, origin: oneOf(ORIGINS), update: bytes(MAX_BATCH), title: opt(str(200)), schemaTo: opt(int()) }), res: obj({ seq: int() }) },
  "doc.compact": { req: obj({ docId: uuid, state: bytes(MAX_DOC), upToSeq: int() }), res: none },
  "doc.close":   { req: obj({ docId: uuid }), res: none },
  "doc.markdown":{ req: obj({ docId: uuid, md: str(MAX_MD) }), res: none },  // for the mirror
  "doc.flush":   { req: obj({}), res: none },                                   // also the library port's flush
  // The library port (P2.6e `LibraryOp`, P2.7 on desktop): one channel per storage op, forwarded unchanged
  // after its guard. Results are the engine's (typed renderer-side by `LibraryCall`). 28 channels:
  //   reads:   index.sidebar, index.trashList, index.placeViews, index.snippets, index.searchTitles, index.searchHeadings
  //   docs:    index.createDoc, index.trashDoc, index.restoreDoc, index.purgeDoc (Trash only), index.markOpened,
  //            index.pinDoc, index.unpinDoc, index.setPinKeys, index.setSortKeys
  //   folders: index.createFolder, index.renameFolder, index.setFolderView, index.moveItems,
  //            index.trashFolder, index.restoreFolder, index.purgeFolder
  //   tags:    index.createTag, index.renameTag, index.mergeTags, index.addTag, index.removeTag
  //   views:   index.setPlaceView
  "index.createDoc":  { req: obj({ id: uuid, linkKey: opt(hex32), title: opt(str(200)), folderId: opt(nullable(safeId)), sortKey: opt(str(256)) }), res: CreatedDoc },
  "index.moveItems":  { req: obj({ items: unique(arr(obj({ kind: oneOf(["doc", "folder"]), id: safeId }), 10_000)), folderId: nullable(safeId) }), res: MoveResult },
  …,
  "app.openWindow": { req: obj({ docId: uuid }), res: obj({ opened: bool }) },  // focus the holder, else a new window (deep-link checks, per-window budget)
  "app.showDocument": { req: obj({ docId: uuid }), res: none },  // the window shows a document it holds; a reload or crash reopens it
  "doc.rename":  { req: obj({ docId: uuid, title: str(200) }), res: obj({ forwarded: bool }) },  // G4: main forwards to the holder window (doc.renameRequested), 5 s
  "doc.renamed": { req: obj({ requestId: int(1), ok: bool, code: opt(str(40)) }), res: none },  // only the window asked may answer
  "derive.next": { req: obj({ skip: arr(safeId, 500) }), res: DeriveJob | null },  // LK4a; main skips registry claims, remembers the id per window, one window runs the queue
  "derive.put":  { req: obj({ docId: safeId, atSeq: int(), rows: DerivedRows }), res: "ok" | "stale" | "gone" },  // SEC-003: only a handed-out or held id (checked before the shape); offline revision §4.3 caps
  "derive.release": { req: obj({}), res: none },  // this window's queue stopped: another window may take it now; derive.* runs on its own WindowWork budget
  "dialog.import": …, "dialog.export": …, "restore.listDays": …, "restore.readDay": …,
  "app.installUpdate": …, "app.reveal": …, "diagnostics.copy": …,
  "prefs.get": …, "prefs.set": …,                 // P2.9b; main validates against lib/prefs/schema.ts and stores meta('prefs')
  "asset.put": …, "asset.has": …, "asset.ensure": …, "asset.recount": …,  // P2.6b; main re-hashes and sniffs every put
  "view.get": …, "view.setWidth": …,              // P2.9c-2 (#262); a document's own page width in doc_view: any document window reads (metered), the holder writes
  "view.widthCount": …, "view.resetWidths": …, "view.undoResetWidths": …,  // Settings window only; Settings › Page "Reset them", Undo from main's memory; event "view.widthsChanged" to document windows
} as const;
export const events = {                          // main → renderer (webContents.send)
  "index.changed": obj({ rev: int(), fromRev: int(), changes: arr(IndexChange) }), "app.health": Health,  // at most one per second during a burst, spanning fromRev…rev (index-fanout.ts, T22)
  "app.focusChanged": obj({ focused: bool }),     // any app window focused: the derive queue's duty cycle
  "doc.renameRequested": obj({ requestId: int(1), docId: uuid, title: str(200) }),  // rename a document this window holds, answer with doc.renamed
  "app.flushRequested": obj({ reason: oneOf(["quit", "update"]) }), "app.menuIntent": …, "app.updateStatus": …,
  "prefs.changed": …,                             // broadcast to every window, so open documents update live
} as const;
```

As built for Settings (P2.9b): calls `prefs.get`, `prefs.set` (a patch guarded against `desktop/shared/prefs-contract.ts`; main stores `meta('prefs')` through the worker's `readPrefs`/`writePrefs` and broadcasts `prefs.changed`), `settings.open`, `backup.status`, `backup.now` (the worker's `backupNow`, in the copy thread), `backup.showSnapshots` and `app.about`; event `settings.pane`.

The Settings window is a second kind of app window: the sender check (`ipc.ts`, `channelAllowed`) lets it call only `SETTINGS_WINDOW_CHANNELS`.

Main owns `appearance` (`nativeTheme.themeSource`) and `zoom` (each window's zoom factor); the page and writing preferences stay in the renderer's per-origin store until the preload boot snapshot lands.

As built for the window chrome (P2.9a): calls `app.menuState` (the focused window's check marks, radios and enablement, `desktop/shared/menu-intents.ts`) and `app.popupMenu` (the Windows ≡ button, Alt and F10), events `app.menuIntent` (`oneOf(MENU_INTENTS)`) and `app.windowState` (`{ fullScreen }`); the bridge carries `platform` for the title bar row.

- **Validation.**
  - `desktop/shared/guard.ts` holds about 150 lines of combinators: `str(max)`, `uuid`, `safeId` (the engine's `SAFE_ID`), `hex32`, `int`, `bytes(max)`, `oneOf`, `opt`, `nullable`, `arr(max)`, `unique` (an array whose items' keys differ), `obj` (which rejects unknown keys), and `Infer<>`.
  - **Ids (P2.7 on desktop).** A row the renderer creates carries a UUID it minted (`index.createDoc`, `index.createFolder`, `index.createTag`); a renderer never picks a template `kind` or a `schema`. Rows it acts on (`index.*`) take `safeId`, the engine's own bound. Opening (`doc.*`, `app.openWindow`) stays UUID-only, because an opened id becomes a window, a deep link and (P2.8) a mirror file name; every document a real library holds is a UUID.
  - **Library budget** (`desktop/main/window-work.ts`). The worker is one thread and every window's saves queue behind it, so one window must not be able to hold it near the 3 s quit flush.
    - A library request names at most 10,000 rows, each once (`MAX_LIBRARY_ITEMS`, `unique`). The costliest allowed call, a move of 10,000 folders, takes about 430 ms.
    - A window's library work (`index.*`, `doc.open`, `doc.flush`) runs one call at a time behind a queue of 32 (`LIBRARY_MAX_PENDING`), so at most one of its calls is ever ahead of another window's save. Saves (`doc.append`, `doc.compact`, `doc.close`) never queue there.
    - A call is refused while the window has no time left, then spends its rows (20,000 per 10 s) before it runs and its time after (2 s per 10 s): rows alone don't price a sidebar read or a folder trash, which touch the whole library or subtree. The time is the worker's own time on the request, which the worker reports with each reply (`ms`), so a window is never charged for the queue it waited in behind other windows' saves or loads.
    - A call whose reply hasn't come after 30 s (`LIBRARY_CALL_TIMEOUT_MS`) answers `library_unavailable` and the window's queue moves on; the late reply is dropped. Saves have no such timeout: a batch is retried in order, never abandoned.
    - A call belongs to the page that sent it: main notes the window's page generation when the call arrives, and if the window reset before its turn (reload, crash), the call never runs, so the old page's `doc.open` can't claim a document for the new one.
    - Past any of these, calls are refused with the retryable `rate_limited`. `RpcLibraryIndex` retries a retryable refusal with backoff (250 ms to 2 s, about 4 s in all) on its serial chain, so `written()` waits for it; past the last retry the window tells the person the change wasn't saved. A quit or close flush never waits behind that backoff: it starts the document saves at once and stops the library's retries (`stopRetries`), so the saves fit the 3 s budget. A window whose first library load fails (its retries spent, storage slow at launch) loads again 5 s, 15 s and 30 s later, then every minute, 10 tries in all, and at once when an `index.changed` event arrives; closing, quitting (`stopRetries`) or a successful load ends the schedule and clears its timer (#516). Each try is one load (at most one 10,000-unit sidebar read), well inside the budget.
    - A reply to a page that reloaded meanwhile (`doc.close`, a failed `doc.open`) never releases the new page's claims: main checks the window's page generation after the call.
  - They run **in main only**, the one trust boundary. The worker trusts main, and the renderer trusts replies, so the renderer bundle doesn't grow.
  - **Why hand-written instead of zod or valibot:** the messages are flat, the caps are one-liners, and the signed main bundle stays free of a dependency (K6, `minimumReleaseAge`). Revisit past about 60 channels.
  - A fuzz test checks that no guard throws and none accepts input out of bounds (`tests/unit/desktop/shell/guard.test.ts`: every channel's guard on random and mutated requests, the library channels against an independent bounds check).
- **Sender checks.** Every handler checks that `event.senderFrame` is the top frame of a window main created, that its URL has the app origin (**decided by S1**), and that the channel is in `calls`. For `doc.append`, `doc.compact`, `doc.markdown`, `asset.put` and `view.setWidth`, the registry must hold `docId` open **for this window**. The YouTube iframe gets no preload.
- **Navigation (P2.5).** `will-navigate` refuses every main-frame navigation off `app://tinydocy`; one the app's top frame started (a plain link in the document) goes to the system browser. `setWindowOpenHandler` denies every `window.open` and never opens anything (N2), so an embed or ad frame can't open a tab. The app's own links reach the browser only through the `shell.openLink` bridge call, which main accepts from the top app frame alone (the sender check), `https` only, at most 3 per window per 10 s; DesktopRoot's link router sends `window.open` and new-window link clicks there. A navigation **within** the app origin is allowed, a deliberate narrowing of plan §7's "in-app navigation is blocked": Next's router falls back to a full document load on the same origin when a client navigation fails, and blocking it would strand the window on an error. Such a load is the app's own CSP-guarded export; the window says hello again after it commits, and, as after a renderer crash, the old page's documents go to Closing: main releases its registry claims and its worker owner and claims only the document it opened the window for again (`desktop/main/window-reset.ts`). Reload has no menu item or accelerator.
- **No path from the renderer, ever.** Import, export, the backup folder and Reveal all take paths from main's native dialogs or settings.
- **As built in P2.8b (file operations).** `desktop/main/file-ops.ts` (Electron-free; `file-ops-electron.ts` passes the dialogs, `shell` and `node:fs`):
  - `dialog.import` (the onboarding design's `import.pick`) makes an **import job** owned by the calling window: base names, sizes and refusals (`unsupported`, `too_large`, `unreadable`), never a path. Files opened with the app (`open-file`, `argv`) become a job the window takes with `import.offered`; `import.requested` is a payload-less nudge, so a page that isn't listening yet loses nothing.
  - `import.read(jobId, index)` opens the file once (`O_RDONLY | O_NOFOLLOW | O_NONBLOCK`) and checks the handle (`fstat`): a regular file, the same device and inode as when picked, under its cap (1 MiB for Markdown, 5 MiB for plain text, 64 MiB for `.tinydoc`); it reads at most the cap plus one byte. Jobs expire after 10 minutes, at most 8 per window, and go with the window.
  - The renderer converts the bytes in a dedicated module worker (`lib/import/convert-worker.ts`, terminated after 20 s; there is no fallback to the renderer thread) and `import.commit` sends a fresh state. Tiptap's Markdown tokenizers are quadratic on some inputs, hence the timeout and the lower Markdown cap; in the worker raw HTML in Markdown stays literal text. Each file commits once, claimed before the first await. A `.tinydoc` lineage a live document has asks first (`dialog.showMessageBox`, a sheet on macOS): Open Current, Open as Separate Copy or Cancel. The storage worker runs `checkImport` in `protocol.ts` (the engine imports no `lib/` module but the key functions), then `importDoc` writes the document, its state as one `restore` update, its tags and its `import_sources` row in one transaction (new id and `link_key`; the file's lineage only if nothing here has it; no `doc_view` row, so remote images stay off).
  - `restore.listDays` and `restore.readDay` read a day's copy read-only (P2.6's `readDailyCopy`); the window shows it as a static preview (no Restore yet: P2.9b).
  - `dialog.export` takes a cleaned suggested name, the bytes and, for `.tinydoc`, the document id: main looks up the lineage and schema (`docIdentity`) and adds the `TINYDOC2` header. It writes a temp file and renames it, and answers with an opaque token. `shell.reveal` takes that token (this window's last 20) or `{ target: "library" }`; test builds with `TINYDOCY_EXTERNAL_OPEN=log` only log it.
- **Error envelope.** Nothing is thrown across IPC:

  ```ts
  type Result<T> = { ok: true; value: T } | { ok: false; error: { code: ErrorCode; retryable: boolean } };
  ```
- **Bytes.** Main passes `ArrayBuffer`s to the worker in the transfer list, so there is one copy, at the IPC boundary.

---

## 8. Sequences

### 8.1 Opening a document

```mermaid
sequenceDiagram
  actor U as User
  participant R as Renderer (local-session)
  participant M as Main (doc-handlers)
  participant W as Storage worker
  participant E as Editor chunk
  U->>R: "click doc in sidebar"
  R->>E: "prefetch (already started at DesktopRoot mount)"
  R->>M: "doc.open(docId)"
  M->>M: "sender check, guard, registry claim for this window"
  M->>W: "load(docId)"
  W-->>M: "snapshot, updates, maxSeq, schema"
  M-->>R: "result (one copy)"
  R->>R: "apply with origin HYDRATE, not appended"
  R->>R: "migration hook, BEFORE any binding (appended as migration)"
  R->>R: "ready, authoritative (data-server-synced=true)"
  R->>E: "mount DocumentEditor(doc, awareness, provider=null)"
  E->>E: "y-tiptap binds, seed effect runs only if the fragment is empty"
  U->>E: "types"
  E->>R: "Y update (origin local)"
  Note over R: "batch: 250 ms after last edit, 1 s max"
  R->>M: "doc.append(batch, title)"
  M->>W: "append (registry ok)"
  W->>W: "INSERT + UPDATE docs, COMMIT (one fsync)"
  W-->>R: "seq (via main), index.changed to every window"
```

### 8.2 Quitting to install an update

```mermaid
sequenceDiagram
  actor U as User
  participant R as Renderers
  participant M as Main (quit-coordinator)
  participant W as Storage worker
  participant UP as electron-updater
  U->>R: "Update and restart"
  R->>M: "app.installUpdate"
  M->>M: "Ready to Flushing (re-entrancy guard)"
  M-->>R: "app.flushRequested(update)"
  R->>R: "flush every batcher (compaction skipped)"
  R->>M: "doc.append (final batches)"
  M->>W: "append"
  W-->>R: "acks"
  R->>M: "confirmFlushed"
  Note over M: "all windows, or 3 s"
  M->>W: "shutdown"
  W->>W: "finish job at a safe point, wal_checkpoint(TRUNCATE), clear unclean_exit, close, release lock"
  W-->>M: "exited (or terminated after 2 s, WAL keeps committed rows)"
  M->>UP: "quitAndInstall()"
  UP->>M: "before-quit (ignored, already past Flushing)"
```

### 8.3 (Live) Going live

```mermaid
sequenceDiagram
  actor U as User
  participant R as Renderer
  participant M as Main
  participant W as Storage worker
  participant H as Hocuspocus server
  U->>M: "Share (via renderer), native consent dialog, confirm"
  M->>H: "GET /api/info (HTML or TLS error = captive, so Offline), then size check on stateOf plus referenced assets"
  R->>R: "migrate inline images to asset refs (image store §5.5)"
  M->>M: "generate e and the owner secret (randomBytes), derive auth_edit, auth_view (S1)"
  M->>H: "POST /api/shares with lineage, three hashes, schema"
  H-->>M: "share_id"
  M->>W: "remotes row: sharing, safeStorage ciphertexts, version before going live"
  M->>H: "POST assets/missing, then PUT each missing asset, 2 at a time (image store §5.1)"
  M-->>R: "auth_edit and e (registry confirms this window holds the doc)"
  R->>H: "attach provider share:id with the stable awareness, upload until unsyncedChanges 0"
  R->>M: "share.uploaded"
  M->>H: "poll status until committed (30 s max)"
  M->>W: "remotes.status = live"
  M-->>R: "chip Live, link built in main"
```

---

## 9. Errors and diagnostics

`desktop/shared/errors.ts` holds one `ErrorCode` union. Each code has a fixed `{ retryable, severity, copyKey }`.

| Family | Codes |
|---|---|
| Contract | `invalid_argument`, `forbidden`, `build_mismatch` |
| Storage | `not_found`, `already_open`, `document_open`, `library_read_only`, `library_too_new`, `migration_failed`, `disk_full`, `io_error`, `corrupt`, `locked_elsewhere`, `cloud_folder`, `worker_restarting`, `library_unavailable` |
| Content | `doc_too_new`, `unknown_schema`, `import_too_large` |
| App | `backup_failed`, `update_failed`, `update_unverified` (Linux) |
| (Live) Sync and share | the reasons in `lib/sync/refusals.ts` (`document_too_large`, `frame_too_large` for 1009, `client_outdated`, `schema_rejected`, `busy`, `captive_portal`, `sharing_stopped`, `link_reset`, `expired`, `removed`, `view_only`, `comments_full`), plus `shares_disabled`, `upload_failed`, `commit_timeout`, and the image store's `asset_store_full` and `assets_disabled` |

**Diagnostics log.**
- Main holds a ring of 2,000 entries, also written to `logs/diagnostics.jsonl` (2 × 1 MiB, rotated). The worker and the renderer send their entries to main.
- `log(code, fields: SafeFields)` takes only enums, numbers, booleans and `hashedId()` (the first 8 hex characters of an HMAC keyed by `library_id`), so free strings don't type-check.
- **Never logged:** document text, titles or names made from them, tokens, secrets, share links, IP addresses, or full paths (the home folder becomes `~`). An e2e run seeds a known title and checks that it never appears in the log.

**Copy diagnostics** (Help menu): versions (app, Electron, Chrome, Node, OS and arch, `format_version`, `DOC_SCHEMA`, channel); library stats (document count and size, rows waiting for compaction, the last daily copy, mirror and `quick_check` results); the last 200 log entries; crash dumps listed only, and attached after a second consent click.

---

## 10. Startup budget

| | Eager | Deferred or lazy |
|---|---|---|
| Main | lock, protocol and CSP, windows, `doc-handlers`, the worker (started in parallel with the first window), quit coordinator, menus | updater (10 s after the first editable document), daily copy and mirror (on idle), diagnostics export |
| Renderer | the preferences boot script (allowed by CSP hash, fed main's snapshot through the preload), static shell skeleton (painted before JS), `DesktopRoot`, `local-session` | editor chunk (prefetched at `DesktopRoot` mount), list views, search, the Page popover, first run, Help, About, the chip, the asset resolver; (Live) `@hocuspocus/provider` only when a live document opens. Settings is its own window and page (`/settings`) and never loads the editor chunk. |

**Targets.** "Mac" means an M1. "Win" means a mid-range Windows 11 laptop with an SSD. The library has 1,000 documents and 200 MB. The document is 500 KB. The previous exit was clean.

| Mark | Mac | Win |
|---|---|---|
| Process start → window created | ≤ 150 ms | ≤ 250 ms |
| Worker ready (open + pragmas + `format_version`) | ≤ 150 ms | ≤ 300 ms |
| First paint of the skeleton | ≤ 400 ms | ≤ 700 ms |
| Sidebar populated | ≤ 600 ms | ≤ 1.0 s |
| **First editable document, cold** | **≤ 1.2 s** | **≤ 2.0 s** |
| Warm start | ≤ 700 ms | ≤ 1.2 s |
| After an unclean exit | + `quick_check`, ≤ 2 s at 200 MB; "Checking your library…" after 1 s | same |
| Keystroke to paint while commits loop with `fullfsync` | within 10% of Chrome (**S2/S5**, D-A1) | same, with Defender on |

**Measurement:** main records `process.hrtime` marks, and the renderer relays `performance.mark`s. The `electron` project asserts these on the macOS PR runner with 1.5× slack, and runs them nightly on all three OSes.

---

## 11. Testing seams

| Layer | Test | Runs against |
|---|---|---|
| `DocStore` contract: load, append, origins, idempotent resend, compaction with `upToSeq`, flush, `already_open` and `document_open` | one suite | `MemoryDocStore` (fake); the engine on `bun:sqlite` (`bun test`, every PR); the engine on `node:sqlite` in an Electron worker (D-A12 smoke, plus nightly) |
| `DocSession` contract: ready, authoritative, migration-before-bind, deferred release, seed-once | one suite | the web adapter over `collab-session` (memory backend); `local-session` over `MemoryDocStore` |
| Compaction invariant | property test: random appends, compactions and reopens, with the Y.Doc state compared against a reference | engine on `bun:sqlite` |
| Guards and `doc-handlers` | fuzz plus golden messages, sender and registry checks | pure modules |
| Reducer and chip | a table row for each plan §5.5 state; "every refusal ends in a stop or a backoff" | pure |
| Durability T1–T8, T16–T18 | `tests/load/desktop-durability-soak.ts`: SIGKILL Electron during append, compaction, migration, asset writes and image migration; a year of image churn | the storage worker in a windowless Electron (`desktop/storage-harness`, P2.6), verified on `bun:sqlite`; the packaged app once P2.5 lands. T7 (slow hydrate) tests the session layer, not storage: P2.1 covers it in `local-session`'s tests, and W2 again over IndexedDB. |
| `BlobStore` contract and asset GC | one suite plus a property test: GC never deletes a referenced blob | `MemoryBlobStore`; the worker on `bun:sqlite`; `IdbBlobStore` in the web library |
| Preferences boot script | parity with `resolveBoot()` over about 40 stored payloads; the desktop CSP hash matches the script (build test) | happy-dom; build |
| Main | `argv` filter, navigation and `window.open` denial, fuses | `_electron` |

**Fakes** (`tests/helpers/platform-fakes.ts`; `MemoryDocStore` lives in `lib/platform/memory-doc-store.ts` because the dev bridge uses it too, and the `DocStore` contract cases in `tests/helpers/doc-store-contract.ts` are runner-neutral data for `bun test` and the Electron worker alike): `MemoryDocStore` (with `loadDelayMs`, `writeDelayMs` and `failNext`), `MemoryDocumentIndex`, `MemoryBlobStore` (with `failNext` and `missing`), `FakeAppShell` (records flush requests), `FakeClock`.

**Playwright projects**
- **`local`:** `NEXT_PUBLIC_APP_TARGET=desktop` with `NEXT_PUBLIC_DESKTOP_BRIDGE=dev` under `next dev`, with no Hocus (P2.4b).
  - `DesktopRoot` builds `local-session` over `createRpcDocStore(bridge.call)`: the dev bridge (`lib/platform/desktop/dev-bridge.ts`) sends P2.6's `DocStoreCalls` (plus a dev-only `create`) over a loopback WebSocket to `bun desktop/dev/storage-host.ts`. Frames are binary (JSON header, bytes outside it), replies carry a `Result`, and a closed socket rejects every pending call as `library_unavailable`.
  - The host binds 127.0.0.1, takes a random token in the WebSocket subprotocol (checked in constant time), accepts only the dev server's origin, refuses to start under `NODE_ENV=production`, and serves each connection as one window: one holder per document (`already_open`), released when the connection closes, requests run in order. Its backend is `MemoryDocLibrary` today; P2.6 swaps in the engine on `bun:sqlite` behind `DevBridgeBackend`, and P2.5's guards and registry replace its inline checks.
  - Each Playwright worker spawns its own host (`tests/helpers/spawn-storage-host.ts`), so each has its own library; the page gets the host's URL and token by `addInitScript` (`window.__TINYDOCY_DEV_BRIDGE`). Tests wait on `data-server-synced` and save with `window.__TINYDOCY_FLUSH` (dev bridge only). P2.1's `DocStore` contract also runs through the whole bridge path in `bun test`.
  - **What `local` does not prove.** The dev bridge is not the IPC path, so a green `local` run says nothing about main, the preload or the worker. It differs from the real contract (§7) in four ways:
    - It uses P2.6's `DocStoreCalls` op names plus a dev-only `create`, not the `desktop/shared/ipc-contract.ts` channels.
    - It runs on `MemoryDocLibrary`, not `doc-handlers` on the engine: no guard combinators, sender checks or open-document registry. The holds come from the memory library, and the host's checks are inline and looser (no unknown-key or uuid checks).
    - It has its own error shape: `{ code, retryable }` with no message (unknown failures are `internal`), and a dropped socket rejects every pending call.
    - It retries `already_open` for about 500 ms in `DesktopRoot` (a reload's new connection can beat the old one's release), which main's registry won't need.
  - The `electron` project and the D-A12 smoke cover the real path.
- **`electron`:** the packaged internal build with `NEXT_PUBLIC_TEST_HOOKS=1`, which exposes `window.__tiptap_editor` (a static export is a production build, so `NODE_ENV` can't gate it).
  - `TINYDOCY_USER_DATA` and `TINYDOCY_BACKUP_DIR` give each test its own folders.
  - Covers S4 persistence across relaunch, T4 quit and update, fuses and perf marks. Runs on macOS for each PR and on all three OSes nightly.
- **Release check:** the release artifact must contain neither the dev-bridge nor the test-hook marker string. The dev bridge's half is in `checkDesktopExport` (P2.4b).

---

## 12. Future seams (cut now only where they cost nothing)

- **(Live) Sharing:** the `origin` column, `lineage` from day one, a nullable `DocSession.provider`, the stable awareness. **v8 (S1):** main generates link secrets; the server stores only hashes of HKDF-derived tokens, under the labels in `lib/crypto/labels.ts` (S1c).
- **Self-hosted servers:** `SyncAttachment` takes `serverUrl`, and sockets are keyed by URL, not by today's single `sharedSocket`.
- **Multi-window on one document:** out of scope. It breaks the D-A3 invariant, so it would need worker-side compaction with compare-and-set first, or the web library's merge-into-snapshot rule (W-D3), which already works with any number of writers.
- **Mobile:** the engine has no runtime imports and sits behind `SqliteDriver`; `DocStore` doesn't depend on its transport.
- **Library sync** (E2EE only, D37; v2.0, D38): `library_id`, UUID ids, UTC times, lineage, plus the D40 rules: `library_id` is never a device identity (S2) and never leaves the device (S2b); identity is per person and never exported (S7); every metadata write goes through `index.ts` operations (S10); `link_key` is minted at insert (S16). Dropped by D40: a writer column (S9) and preference scopes in code (S11).

**Not done:** a generic RPC framework, a plugin system, or abstracting the shell for a Tauri fallback. `desktop/main` and `desktop/preload` are the only Electron-specific code.
