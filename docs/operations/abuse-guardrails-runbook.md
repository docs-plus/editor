# Abuse Guardrails Runbook

## Scope

This runbook covers operational handling for TinyDocy demo abuse guardrails:

- HTTP delete throttling
- WebSocket connection/document guardrails
- Retention purge safety

## Runtime

- Hocuspocus 4 always runs via `bun run hocus`: `Bun.serve` + `Hocuspocus.handleConnection`,
  `bun:sqlite` persistence (`lib/hocus-persistence.ts`), guardrail hooks, optional extensions.
- `SIGINT`/`SIGTERM` flush pending document stores before exit (bounded at 10s).

## Key Configuration

- `NEXT_PUBLIC_MAX_TABS_PER_CLIENT=50`
- `HTTP_MUTATION_RATE_LIMIT=30`
- `WS_CONNECTION_LIMIT=10`
- `DOC_CREATION_RATE_LIMIT=10`
- `MAX_TOTAL_DOCUMENTS=2000`
- `MAX_DOC_SIZE_BYTES=1048576` (production: 8 MiB, `8388608`, since 2026-12-08, #511;
  encoded Yjs state; oversized stores are skipped and the
  document unloads once its last client leaves). Enforced on incoming updates too:
  a client whose update would push a document past its cap is disconnected
  (`ws_update_too_large`) before the document grows in memory. The count includes
  history: every deleted paragraph stays as a tombstone of about 19 bytes (Yjs keeps
  it so concurrent and offline edits merge), so paste-and-clear cycles can reach the
  cap with almost no content left (#431: 40 cycles of an 8 KiB paste of one-word
  lines store 2 MiB, 0.1 KiB of it content; `bun scripts/measure-paste-clear-growth.ts`).
  That is real memory and storage, so it stays counted; the refused document's notice
  offers **Copy to a new document**, its content without history in a new tab. The
  count is the last stored size plus every update since (stores are debounced, at most
  10 s apart while edits continue), so a burst of several MiB of pastes in one window
  is refused below the real size; the store after it brings the count back down.
- `MAX_PLAYGROUND_DOC_SIZE_BYTES=4194304`, `MAX_TABS_DOC_SIZE_BYTES=262144`: caps for
  the shared `playground` and `global-tabs` documents (no shared document is unlimited)
- `HOCUS_MAX_PAYLOAD_BYTES` (larger frames close with 1009) defaults to the largest
  document cap plus 64 KiB, at least 2 MiB (production: 8,454,144), and
  `HOCUS_BACKPRESSURE_LIMIT_BYTES` (outbound buffer per socket; past it a slow reader
  is disconnected) to twice that, at least 8 MiB. A client sends a whole document as
  one frame (Copy to a new document, a share's first upload, a large paste) and gets
  one on its first sync, so neither may sit below a document cap: the closed socket
  reconnects into the same close, and the throttle bans it. Leave both unset.
- Memory: Hocus holds a loaded document as Yjs structs, many times its encoded size:
  about 60x for ordinary text, about 130x for a hostile shape. One 7.5 MiB document
  of 63,000 short paragraphs took the server from about 50 MiB to about 450 MiB RSS;
  one 8.28 MB update of 193,000 one-letter paragraphs (one anonymous connection) took
  it from 54 MiB to about 1,080 MiB, so about **1 GiB per hostile document at the
  8 MiB cap** (2026-12-08, macOS, Bun 1.4.5). The size cap is per document, and the
  connection and document limits count, not bytes: without a budget, a few addresses
  reloading stored hostile documents (they persist `RETENTION_DAYS` and reload
  without creating) can grow Hocus without bound. RSS doesn't drop after they
  unload; the freed heap is reused. PM2's `max_memory_restart` measures only the
  `bun run hocus` wrapper, not the server it starts.
- `HOCUS_MAX_LOADED_DOC_BYTES` (default 0, no budget; production `33554432`, 32 MiB):
  the memory budget. Hocus sums every loaded document's encoded size as the size cap
  counts it (last stored size plus updates since). Past the budget it refuses to load
  another document and refuses updates that add content, both with reason
  `server_busy` (close code 4503); deletions pass, as at the size cap. A document's
  stored size is held from the start of its load, so concurrent loads can't all pass
  at once. The tab list and Playground are outside it (a fixed few, each under its own
  cap; refusing the tab list would stop the whole app), but their bytes count. With
  32 MiB, four hostile documents at the cap fit and a fifth is refused: measured RSS
  1,937 MiB with three, 2,513 MiB with four (same setup as above), so plan for about
  2.5–4 GiB. Clients stop syncing the refused document instead of reconnecting
  (Throttle would ban a loop): the editor turns read-only with "The server is busy
  right now…" and **Reload**; the `/s/` page retries with backoff (2 s doubling to
  30 s) and pauses with Retry after five refused edits; desktop live share pauses as
  busy and retries with its backoff (up to 5 minutes). **Size it to the host's free
  RAM**: Hocus can reach about 80–130x the budget. To shed memory now, lower it in
  `ecosystem.config.cjs` and restart `editor-hocus` with `--update-env` (loaded
  documents stay until their clients leave; new loads and growth are refused until
  the total is under the new budget). Hocus warns at startup if the budget is below
  the largest document cap (such a document could never load). `ws_server_busy` and
  `ws_guardrail_rejected` with `reason: server_busy` lines mean it is refusing.
- `MAX_AWARENESS_STATE_BYTES=4096`
- `WS_SOCKETS_PER_IP` (default 3x `WS_CONNECTION_LIMIT`; production `12`),
  `MAX_WS_SOCKETS=5000`, `WS_UPGRADE_RATE_LIMIT=60` per minute: admission at the
  WebSocket upgrade, before any document auth; rejected upgrades get HTTP 429/503.
  An upgrade refused by `WS_SOCKETS_PER_IP` is a bare HTTP 429, so the person sees the
  document connecting or the server unreachable, not the busy notice.
  Bun buffers a whole frame, up to `HOCUS_MAX_PAYLOAD_BYTES` (8,454,144 B in
  production), before Hocus sees any of it, so every open socket can pin one frame's
  worth: 30 unauthenticated sockets from one address each holding an unfinished
  8.3 MB frame took Hocus to 292 MiB (2026-12-08). Production allows 12 per address
  (about 100 MB at worst): a browser tab multiplexes every document on one socket,
  and each `/s/` page and each live document open in the desktop app opens one more,
  while the connection limits (10 sandbox and 10 share documents per address) bound
  what one address can open anyway. Many people behind one address (an office NAT)
  share the 12; raise it if `ws_upgrade_rejected` with `ws_sockets_per_ip` shows
  honest traffic.
- `HOCUS_AUTH_TIMEOUT_MS=10000`: a socket that sends no Auth frame in this time is
  closed (4408, `ws_auth_timeout`). Only a complete Auth frame stops the timer; other
  frames (junk, or awareness queued before auth) leave it running. Known limit: the
  timer only sees complete frames, and an authenticated socket (any token passes for
  sandbox documents) can still hold one unfinished frame up to
  `HOCUS_MAX_PAYLOAD_BYTES` for as long as it stays open; `WS_SOCKETS_PER_IP` and
  `MAX_WS_SOCKETS` bound that.
- `HOCUS_ALLOWED_ORIGINS` (comma list; `ecosystem.config.cjs` sets
  `https://tiny.docs.plus,app://tinydocy`): browser origins allowed to open sockets.
  `app://tinydocy` is the desktop app's window, which opens a live shared document's
  socket. Clients without an `Origin` header (load tests, scripts) are allowed.
- `HOCUS_HOST=0.0.0.0`: bind address. Set it to the address the reverse proxy reaches
  (for example the Docker bridge IP) so the firewall is not the only boundary.
- `RATE_LIMIT_MAX_KEYS=50000`: per-limiter key cap; new keys fail closed when full.
  IPv6 clients are keyed by their /64.
- `HOCUS_ALLOW_ISOLATED_TABS_DOCS=1`: **dev and tests only** (`make dev`, Playwright).
  Allows per-test `global-tabs-<id>` documents. The server refuses to start with it in
  production.
- `HOCUS_MIN_CLIENT_SCHEMA=0`: raises the minimum `schema` a client must send above
  the built-in floor of 2 (`SCHEMA_FLOOR`); lower values have no effect. Bundles
  below the effective minimum are refused with `client_outdated`, and the
  per-minute `client_schema` aggregate is always logged. Never set it above the highest schema any shipped bundle sends
  (currently 2), or release N clients are refused too. Never set it below a value it has had in production; see the
  [schema rollout runbook](schema-rollout-runbook.md).
- `HOCUS_ROOT_ALLOWLIST=log`: the root allowlist per document kind (comments
  design §7.1). Tab lists may write `tabs` and `meta`, sandbox documents and the
  Playground `default`, shares `default` and `comments`; the check covers inserted
  items and items an update newly deletes. `log` (the default) applies such
  updates and logs `ws_root_rejected` with `enforced: false`; `on` refuses them
  with `4422` `schema_rejected`; `off` skips the check. Before `on`, audit a copy
  of the database (read-only; it never writes, and refuses a file whose `-wal`
  holds unmerged pages):

  ```bash
  sqlite3 /opt/projects/editor.docs.plus/db.sqlite ".backup /tmp/audit.sqlite"
  bun scripts/audit-doc-roots.ts /tmp/audit.sqlite
  ```

  Exit 0 means every stored root is allowed. Exit 2 lists roots outside the
  allowlist per kind, with up to 20 document names (`--limit N`, `--json`):
  those documents keep the roots, but writes to them would be refused, so
  read a few before switching to `on`.
- `HOCUS_COMMENTS=off` (`on`, `readonly` or `off`; comments design §7.3–§7.7):
  the comments validator for shares (`lib/comments/validate.ts`). `off` refuses
  every comment write except deletes; `readonly` refuses new threads, replies
  and edits; `on` accepts writes that pass the validator and the caps (320
  threads, 120 messages per thread, 3,200 messages, 384 KiB of live comment
  values per share). `HOCUS_COMMENT_THREADS_PER_MINUTE=10` and
  `HOCUS_COMMENT_MESSAGES_PER_MINUTE=40` rate each connection's live writes.
- `RETENTION_DAYS=30` (idle documents are deleted and tombstoned)
- `PURGE_KEEP_DOCUMENTS`: exact document names (comma-separated, at most 64) the
  purge never deletes or tombstones; production lists the showcase's ids. Exact names
  only, no prefixes or patterns, so a visitor can't name a document out of retention.
- `TOMBSTONE_RETENTION_DAYS=90`: how long a deleted or expired document name stays
  blocked. It must outlive any offline copy a browser may still hold; otherwise that
  copy could recreate the document on reconnect.
- `CLOSED_RETENTION_DAYS=7`: how long a closed tab stays restorable. Closing
  (`DELETE /api/documents/<id>`) is a soft delete: the document stays stored and is
  hidden from Recently closed and refused by restore once older than this; the daily
  retention purge then deletes and tombstones it. Closed documents still count toward
  `MAX_TOTAL_DOCUMENTS` until they are purged. Set the same value for `editor-next`
  (`ecosystem.config.cjs`) and in the purge cron's env.
- `CLOSED_DOCUMENTS_LIST=0` turns off `GET /api/documents/closed` (Recently closed
  returns no documents and `disabled: true`); restore keeps working.
- `TRUSTED_PROXY=0` (`1` only when a reverse proxy fronts every request;
  `ecosystem.config.cjs` sets `1`; see Client IP Extraction Policy)
- `HOCUS_LOGGER=0` to disable Hocuspocus Logger extension
- `HOCUS_THROTTLE=0` to disable Hocuspocus Throttle extension
- `HOCUS_THROTTLE_MAX_ATTEMPTS`, `HOCUS_THROTTLE_WINDOW_SECONDS`, `HOCUS_THROTTLE_BAN_MINUTES`
- `HOCUS_REDIS=1` to enable Hocuspocus Redis pub/sub extension (opt-in)
- `HOCUS_REDIS_HOST` (default: `127.0.0.1`)
- `HOCUS_REDIS_PORT` (default: `6380`, non-default to avoid host Redis conflicts)
- `HOCUS_TABLE_FILL_ON_LOAD` (#423): `1` fills a loaded document's large ragged
  tables, `0` doesn't. Default: on, but off with `HOCUS_REDIS=1`, because the
  fill assumes the loading process is the document's only writer and Redis can
  run several. Production runs one instance with Redis and sets `1` in
  `ecosystem.config.cjs`; set `0` there before running a second instance.

Redis deployment notes:

- `ecosystem.config.cjs` starts Redis via `editor-redis`, which requires a host-installed `redis-server` binary.
- Redis extension supports cross-instance signaling, but SQLite remains the persistence layer.
- Keep Hocuspocus to one instance per SQLite file unless persistence is moved to shared storage.

## Severity Levels

- **P1**: total document cap reached, users cannot create new docs
- **P2**: sustained throttle spike (`429`, `ws_guardrail_rejected`,
  `ws_upgrade_rejected` or `ws_throttle_ban`) for 5+ minutes, or any
  `tabs_doc_repaired` or `editor_root_swept` with `phase: "update"`
- **P3**: retention purge failure

## Detection and Triage

Search logs for these JSON event names:

- `documents_delete_throttled`
- `documents_delete_invalid_id`
- `documents_delete_failed`
- `retention_purge_dry_run` (`PURGE_MODE=dry-run`: what a purge would delete)
- `retention_purge_skipped` (`PURGE_MODE=off`)
- `retention_purge_keep_ignored` (`PURGE_KEEP_DOCUMENTS` entries that aren't valid
  document names, or past the 64th; they are left out)
- `retention_purge_registered` (a deploy registered the app; nothing ran)
- `retention_purge_backup_written` / `retention_purge_backup_failed` (an `on`
  run's backup; a failed backup deletes nothing)
- `retention_purge_completed`
- `retention_purge_completed_retry`
- `retention_purge_failed` (the document purge threw; share expiry and the
  asset sweep still ran, and the run exited 1)
- `share_expiry_completed` / `share_expiry_failed` (expired shares ended
  after an `on` purge; the dry run lists them in
  `retention_purge_dry_run.shareExpiry`). `busyIds` are shares skipped
  because the write lock stayed taken (ended by the next run)
- `share_asset_sweep_completed` / `share_asset_sweep_failed` (the share asset
  sweep after an `on` purge; the dry run's counts are in
  `retention_purge_dry_run.assetSweep`). `skippedDeletes` counts writes that
  stayed busy (tried again tomorrow); `sharesNotStored` (live
  shares with no stored document yet) and `sharesUnreadable` count shares
  whose links were kept
- `share_asset_sweep_assets_symlink` (`assets/` next to `DB_PATH` is a
  symlink, so the sweep skipped its disk walk: files with no row and
  `tmp/` leftovers are not cleaned up until it is a real folder)
- `document_store_rejected` (document over its size cap; not persisted)
- `document_deleted` (successful DELETE; the name is tombstoned so an open session
  cannot write it back)
- `documents_delete_system_rejected` (attempt to delete `playground` or `global-tabs`)
- `ws_guardrail_rejected` with `reason`: `ws_connection_limit_exceeded`,
  `invalid_document_name`, `document_deleted`, `doc_creation_rate_limit_exceeded`,
  `max_total_documents_exceeded`, `server_busy` (a load refused by the memory budget,
  `HOCUS_MAX_LOADED_DOC_BYTES`; fields `heldBytes`, `storedBytes`, `limit`)
- `ws_upgrade_rejected` with `reason`: `ws_origin_rejected`, `ws_sockets_per_ip`,
  `ws_server_full`, `ws_upgrade_rate`
- `ws_throttle_ban` (Throttle banned an IP; `scope` is `sandbox`, or `shares` for share documents, which have their own allowance, `SHARE_THROTTLE_*`), `ws_auth_timeout`
- `ws_update_too_large`, `ws_awareness_too_large`
- `ws_server_busy`: an update that adds content refused by the memory budget
  (`HOCUS_MAX_LOADED_DOC_BYTES`); fields `documentName`, `estimatedBytes`, `limit`.
  Many of them, or of `server_busy` load refusals, mean the budget is full: look for
  large documents held open (one address with many `ws_server_busy` lines is likely
  probing), and lower the budget if Hocus RSS is too high for the host
- `table_fill_skipped` (#423): Hocus loaded a document holding ragged tables
  (rows with too few cells; only a client writing Yjs by hand makes them) and
  skipped, for their size, some it would fill. Hocus fills only tables whose fill is past the
  editor's own limit (`TABLE_FILL_CLIENT_MAX_BYTES`, 64 KiB; smaller ones are
  filled by a window with its next edit there), whose fill is at most one cell
  per row and whose spans the editor keeps as stored, in document order while
  each estimated update fits half of the room left under the document's size
  cap (`TABLE_FILL_HEADROOM_SHARE`, `lib/table-fill-load.ts`). A skipped table
  stays as stored: every window shows it with a note, its layout locked (no
  row, column, merge or split commands; typing in its cells works), and the
  document stays editable. Nothing of it is written. Fields: `documentName`,
  `maxDocBytes`, `docBytes`, `limitBytes`, and for the skipped tables
  `tables`, `cells` and `estimatedBytes`, plus `filledTables`; never content.
  Logged once per document per Hocus process (a document loads again each time
  a client connects after the last one left). A fill that fits is written
  once, under the server's client id, before any client syncs, and logged at
  info level as `[hocus] filled N cell(s) in M ragged table(s) in "<name>"`.
  A table skipped for its size fills on a later load if the document has
  shrunk. A table past one cell per row, or with spans the editor bounds, is
  never filled here and not logged; past 64 KiB of fill it stays locked.
  A table whose column widths alone disagree past 64 KiB is not locked; no
  window sets them, and the load fill sets them like any other.
  - Cost: each load reads each top-level block that holds a table once,
    text included, to decide what windows show (about 8 ms at 2.7 MB). A
    table with spans, column widths or uneven rows also gets a skeleton and a map of it in linear time
    (`lib/table-fill-map.ts`; prosemirror-tables' own map is quadratic in rows
    under a rowspan and took 6-7 s per load at 30,000 rows). Only a table past
    the windows' limit gets its fill built, and when any is planned the
    document is encoded once to measure it. 30,000 rows under a rowspan cost
    about 40-90 ms per load, whole or filled. A skipped table pays that again
    on every load (each time a client connects after the last one left), with
    no log after the first.
  - One writer: the fill is not idempotent. With `HOCUS_TABLE_FILL_ON_LOAD`
    off (the default under `HOCUS_REDIS=1`) Hocus fills nothing on load and
    says so once at startup. If Hocus stops after clients received a fill but
    before its debounced store, the next load fills the table again and
    those clients send the first fill back: each filled row then has an
    extra empty cell, shown as an empty column. Nothing logs it.
  - Span budget: windows bound every table they show, in document order,
    with one shared budget; Hocus spends it the same way on each table a
    window shows, filled or not (one with widths it can't read, or one a
    window shows only in part).
  - Which tables windows show (#450): Hocus decides it with the editor's own
    schema, as y-tiptap does (`lib/table-fill-shown.ts`): a node whose
    children don't fit its content rules is dropped with everything in it,
    as is an element of a name the schema lacks or a text holding an embed
    or a mark it lacks. Only a table a window shows as Yjs holds it (no row
    or cell dropped) is filled; one shown only in part spends the budget and
    is left to the windows' schema repair. Hocus loads that schema (the
    headless one: about 12 MB of memory and 20 ms, next to an idle Hocus's
    55 MB) only with the first loaded document that holds a table, and
    only with `HOCUS_TABLE_FILL_ON_LOAD` on; a document without a table is
    passed over after one look at its elements. If the schema fails to
    load, each document logs `table_fill_failed` once and loads as stored,
    and the next document with a table tries the import again. Hocus models
    the window's first pass, not its schema repair: the repair's top-level
    fit can wrap stray top-level rows into a table that spends the span
    budget, so such hand-written shapes can still disagree (the windows lock
    or narrow the table; growth stays within the allowance). The guard
    refuses an element named `text` (y-prosemirror never writes one), which
    the repair would delete.
- `table_fill_failed` (#423): Hocus's load-time fill threw on a document.
  The document loads as stored, with no fill (a throw while planning writes
  nothing; one while writing keeps what was written, as one transaction),
  and windows lock its ragged tables as for a skip. Fields: `documentName`,
  `maxDocBytes` and `error`, the error's name only (its message can quote
  the document). Logged once per document per Hocus process. A bug to
  report: no stored shape should reach it.
- `ws_sync_check_refused`: a sync check left unanswered (`why`: `rate` or
  `malformed`), once per document per window; see "Sync checks" under
  `ws_update_overlap` below.
- `ws_awareness_foreign_client`: an awareness state naming a client id another connection owns was dropped (someone trying to overwrite another person's presence, P4.7). Logged once per document per minute, with `held` counting the drops since the last line. Removals of such ids are dropped silently: ordinary clients send them when another person's computer sleeps.
- `ws_unknown_schema_name` (an update or frame named a node or mark outside
  `lib/schema-names.ts`, put non-element content at the top of a document
  (`#text`), referenced its own client's future clock (`#forward-reference`,
  only a forged update does that), re-sent part of a struct the server has with another parent
  or key (`#overlap`, only a forged update does that), wrote a map entry or
  element attribute Yjs never writes: one with a right origin, an item whose
  right origin is one, or one holding more than one live value
  (`#forged-map-entry`, #399: a forged update, with one exception below), or could not be
  decoded, with `names: []` (this includes an update with two struct blocks
  for one client, which only a forged update has); that document's
  connection is closed with `4422` `schema_rejected`, while the socket and its
  other documents stay open). Alert at more than a handful per hour or any
  multi-IP burst after a deploy; see the [schema rollout runbook](schema-rollout-runbook.md).
  The `#forged-map-entry` exception: someone plants a forged entry at
  another person's own next clocks (their client id is visible in
  awareness), and that person's device copy still holds it from a sync
  made before sync step 2 left pending structs out. Their reconnect then
  re-sends it above clocks of theirs the server hasn't integrated (the
  edit it carries, or earlier edits the server still holds pending) and is
  refused, because collecting it would take those clocks too. The logged
  `ip` is the victim's, not the forger's; it stops once that copy reloads
  from the server or expires (14 days).
- `ws_update_overlap` (an update rewrote clocks the server has integrated
  for its client with another placement (`kind: "placement"`), or with the
  same placement and other live content (`kind: "content"`), wrote over or
  next to clocks the server holds collected (`kind: "gc"`, #421, see
  below), or ran past a collected clock (`kind: "collected"`); closed with
  `4423` `update_overlap`). Nothing of a refused update is applied.
  - Retries: clients rejoin with backoff at most five times in a row, then
    pause.
  - Honest clients: one sees it when its sync step 2 races a change to the
    same clocks, and recovers on the next try. It also sees it when
    someone wrote its next clocks first (#414: client ids aren't
    authenticated, and awareness shows each person's id and next clock).
  - Recovery from a squat: a `placement`, `content` or `gc` refusal first sends
    the client a stateless hint with the client id and the first squatted
    clock. The client moves its own items from that clock to a fresh
    client id (`lib/sync/overlap-recovery.ts`), queues a delete of
    whatever the server holds at those clocks, and rejoins. Comment
    anchors on the moved text move with it. The person keeps every edit
    and needs no reload.
  - Squats while away: a session also re-sends, on every reconnect, its
    own clocks the server holds past their last acknowledgement, up to
    the server's state (`lib/sync/overlap-verify.ts`). A squat made while
    it was offline is then refused with a hint like a live one, instead of
    being skipped. In that case the logged `ip` is the victim's. A reload
    writes under a fresh id, so the device copy keeps the ids earlier page
    loads wrote under with their acknowledged clocks (the 32 most recent,
    #422), and a restored session checks those as its own too. Which tab
    owns an id is decided on the device by a Web Lock
    (`tinydocy-client/<document>/<id>`), never by awareness, so faked
    presence can't block a recovery and two restored tabs can't both
    re-issue one id. Without Web Locks the rule from before #422 applies:
    stored ids aren't taken in, the reconnect re-sends everything the
    server holds of an earlier load's id, and a hint re-issues it (as
    before #422; the provider has cleared other clients' awareness by
    then). A lock manager that rejects requests counts as none.
  - Squats the server can't see: a plant with the person's own placement
    and deleted content agrees with anything they write there, so their
    frames are skipped as repeats, with no line at all. The session
    catches it instead: it compares every update it receives under an id
    it wrote with its own items at those clocks, before Yjs applies it,
    and on a mismatch re-issues at once and sends a delete over the
    squatted clocks. Nothing is logged on the server for it. Under an id
    taken in from the device copy, deleted content over the copy's live
    items counts as a delete the copy missed, not a squat: an earlier page
    load's last deletes can reach the server and not the copy, and
    Hocuspocus broadcasts a document's stored state as it loads it. A
    collected struct there counts so only when a block above the item is
    deleted in the copy or in that frame, with every block in between
    collected in that frame (Yjs collects content only under a deleted
    block); over live offline edits it is still a squat. Deleted content
    over a live map entry (an attribute) is no squat either when the same
    frame deletes that entry and holds an entry at the same key, written
    from the same state under a higher client id (#444): two windows
    setting a title's id at once, merged into one broadcast. The frame's
    delete of the entry is what keeps every side converged, whatever the
    other entry becomes; the higher id only narrows the exemption, so the
    delete-set check must stay. Text and list items are still checked in
    full.
  - Collected plants (#421, `lib/security/collected-plants.ts`): a GC
    struct carries no placement or content, so a plant needs only the
    person's id and next clock. Hocus ends up holding their clocks
    collected through a GC struct, through items under their id that
    integrate collected (anchored on a collected struct, or written into a
    deleted paragraph), or through items under their id in a paragraph the
    attacker deletes then or later. None of these can be told from honest
    traffic (text deleted with its paragraph goes out collected; deleting a
    paragraph collects what others typed in it), so every collected struct
    counts as a possible plant, the ones the guard collects itself too
    (forged map entries: an attacker can steer it into collecting someone's
    next clocks). An update that places an item over a collected
    struct in a type that is live on the server, or writes new clocks
    anchored on its own client's last clocks, collected (unless it sits in
    a deleted type, or the same connection wrote those clocks), is refused
    with `kind: "gc"` and a hint from the first of those collected clocks,
    and the session re-issues as above. Sync step 2 also leaves collected
    structs out of its delete set, so a person reconnecting doesn't see
    their own text deleted first; honest copies lose nothing, since Yjs collects
    only under a deleted item the delete set still names. This used to
    drop the person's keystrokes silently and then delete them on their
    side.
    - Honest `gc` lines: someone types on after their last text right
      after a reconnect (or from another tab sharing the offline copy),
      when another person deleted its paragraph meanwhile. The server
      can't tell it from typing past a plant. That session re-issues that
      text and what follows it, rejoins, and the paragraph stays deleted.
      A lone line like that is not abuse; repeated lines for one person's
      ids are. Typing on while connected, as the delete arrives, passes.
    - Nothing is stored: the checks read the document. Builds of this
      change before release created `collected_runs` or
      `guard_collected_runs`; Hocus drops both on start.
    - A device copy synced before #399 (2026-12-02) may hold a forged map
      entry live that the server holds collected. It keeps it, and a
      reload doesn't re-send it (the server's state vector holds it). A
      second tab sharing that copy whose sync step 2 raced the release
      does re-send it and is refused with a `gc` hint (the hint now says
      `kind: "gc"`) at an id neither that session nor the copy ever wrote
      under, so it skips the re-issue and keeps the entry locally (#428).
      It used to re-issue the entry as its own and then stop on
      `schema_rejected` on every reload. Copies not saved since 2026-12-02
      expire by 2026-12-16; a copy still being edited keeps the entry.
    - Which connection wrote a client's last clocks is tracked in the
      Hocus process (held weakly, never stored). With `HOCUS_REDIS` across
      several instances, a person whose connection moves to another
      instance counts as reconnected. Production runs one instance.
  - What to look for: lines from one IP that the rejoin doesn't clear are
    a client forging overlaps, and Throttle bans it if it keeps
    reconnecting. A squatter who plants at every fresh id is not limited:
    plants the session catches re-issue at once with no close (each drops
    the person's undo history and costs work that grows with the
    document), and plants the server refuses pause the person after five
    tries. Look for `update_overlap_cut` or connections writing under that
    person's ids.
  - Deleted text planted at a disconnected person's next clocks, anywhere
    in the document (the attacker's own live paragraph will do), is caught
    (#428). Since #442, offline clocks the session never sent are
    re-issued at the sync (below, "Clocks a session never sent"), before
    any refusal; the hold still covers frames that were in flight when the
    socket dropped. Their reconnect's sync step 2 carries only the delete
    over those clocks, and their session holds every received delete
    over the clocks its re-send covers until that re-send is checked. On
    the `placement` refusal it drops them and re-issues; the rejoin's sync
    step 2 brings them again and they hit only the given-up ids. On
    acceptance, which the session learns from a sync check's echo (below),
    they apply (a peer's delete whose acknowledgement the dropped socket
    lost). A close or a new sync ends the hold. Without an answer they are
    dropped and the session syncs again (after 10, 20, 40 and 80 s); then
    the document pauses with the `update_overlap` notice until a reload,
    still never applying them, unless the connection never had a check
    echoed (a Hocus older than #434; see "Sync checks"). Nothing is logged
    for the hold itself; the refusal is an ordinary `placement` line.
  - Sync checks (#428, `lib/sync/sync-check.ts`): after each sync's frames
    (its sync step 2 and any re-send), a session sends a stateless
    `tinydocy:sync_check:<nonce>` (16 to 64 URL-safe characters; the
    client sends 32 hex) and the guard echoes `tinydocy:sync_checked:<nonce>`
    to that connection only, from `beforeHandleMessage`. Hocuspocus runs
    that hook and applies each of a connection's frames one at a time, so
    the echo means every earlier frame was applied; a refused frame closes
    the document and the check behind it is never read. Before echoing, the
    guard flushes the document's pending broadcasts (Hocus batches them to
    the end of the turn), so every update applied before the check reaches
    every connection before the echo (#442: a relaying session counts its
    relay on the echo only if no plant at those clocks came first).
    Sessions move their acknowledged clocks on echoes, not on the
    provider's count.
    - Limits: at most `SYNC_CHECKS_PER_MINUTE` (20) answered per
      connection per minute; an honest session sends one per (re)connect
      and at most three more while a check goes unanswered, about 6 a
      minute at most in steady state. A frame too long to hold one is
      passed to Hocus unread. Never relayed: this
      server defines no `onStateless`, so Hocuspocus forwards a client's
      stateless frames nowhere.
    - Abuse: `ws_sync_check_refused` with `why` (`rate`: past the limit;
      `malformed`: the prefix with a bad nonce), once per document per
      window with `held` counting the rest. An unanswered check costs the
      sender only its own sync (it re-syncs, then pauses, or falls back as
      below). A steady stream
      from one IP is a scripted client; Throttle and the socket gates
      bound it like any other traffic.
    - Every check waits for its echo, held or not: unanswered, the
      session syncs again, as above.
    - Until a connection's first echo, the session also sends an empty
      update (two bytes) right behind each check, unless the connection is
      read-only (#464). Hocus applies it as a no-op (nothing broadcast or
      stored) and acknowledges it. A current Hocus echoes the check before
      it reads that frame, so the echo arrives first; that ends the extra
      frames for the connection (usually one per connection in all).
    - A Hocus older than #434 never echoes (rolled back alone, #443). A
      current Hocus echoes each check from `beforeHandleMessage` before it
      reads the connection's next frame, so the echo of check N always
      reaches the session before the acknowledgement of any frame sent
      after it. The session counts the frames it sends that Hocus
      acknowledges (sync step 2 and updates; never sync step 1, awareness,
      stateless, auth or close frames), so it knows which acknowledgement
      answers a frame sent after the check (`lib/sync/check-overtake.ts`).
      When that acknowledgement comes first (usually the empty update's,
      one round trip after the check), the server read the check and
      ignored it: the session falls back at once (#464). It counts only
      on a socket its provider was attached to as that socket opened (set
      up when it started, or since it saw the previous socket close or
      disconnect, and the `open` came from the socket, not from `attach()`
      on a socket already open): the provider hands acknowledgements to
      whichever session holds the document's name, so on a socket it
      joined already open, an earlier session of the same document
      (released with acknowledgements still on their way, then opened
      again) could hand it one that isn't its own (#494 review and
      re-check). A Hocus rolled back alone drops every socket, so the
      sessions attached across that reconnect count and get the fast
      sign. Every document opened after it on that socket can't count
      and waits for the slow backstop below (about 2.5 minutes): on a
      fresh page load that includes the first editor document once the
      tab list has opened the socket, and any sandbox session whose
      device copy takes longer to load than the socket takes to open.
      So during a Hocus-only rollback most newly opened documents take
      the slow path. When it can't count (it joined the
      socket open, no socket to read, more acknowledgements than frames,
      or a check sent before the connection opened still queued on the
      socket, which would count against the new connection's rate limit),
      it waits instead: a connection whose server answered all four re-syncs with
      no check echoed (after 10, 20, 40 and 80 s, the slow backstop) has a
      server that ignores checks too. Either way, for the rest of that
      connection the session works as before #434: it acknowledges by the
      provider's count, holds nothing (the next sync step 2's deletes
      apply as they come) and doesn't pause. One echo on the connection
      rules both out, and each new connection starts in echo mode again.
    - Why nobody else can trigger the fallback on a current Hocus (#464):
      Hocus sends an acknowledgement only to the connection whose own
      frame it applied (Redis and direct connections send none), so a
      peer can't add one. The session counts its frames from the
      provider's `outgoingMessage` event and the socket's queue, and only
      on a socket its provider was attached to as it opened, where no
      earlier session of the document can be owed anything, so the count of acknowledgements
      still owed can run high (the fallback waits for the backstop) but
      never low. The first check on a connection is never past the rate limit,
      and a malformed check is never the session's, so a current Hocus
      always echoes it, and a later check is only watched until that echo.
      A detach and attach of the same session on one socket keeps its
      count, because its old connection's acknowledgements can arrive
      after the new `open`, for frames it counted;
      frames that reach a connection after the provider's close frame
      are answered after its close message, which ends the session's
      watch. Flushing broadcasts before the echo (#472) is synchronous, so
      it can't delay the echo past a later frame. What would break it: an
      echo sent after an `await` in `beforeHandleMessage`, a hook before
      the guard that answers frames out of order, or anything between Bun
      and the browser that reorders frames within one WebSocket. Keep the
      echo synchronous and the guard's hook first. While Hocus
      is rolled back, #428's planted delete over frames that were in
      flight is open again (clocks the session never sent are still
      re-issued at the sync, #442); roll Hocus forward as soon as possible.
      A Hocus rolled back alone to a version that echoes but doesn't flush
      pending broadcasts before the echo (after #434, before #472) reopens
      #472's same-turn race: a plant applied in the same server turn as a
      relaying tab's sync step 2 can reach that tab after the echo, so the
      relay is counted and the owner's offline text can be lost (about 1 in
      6 under a precisely timed attack). Roll Next and Hocus back together.
  - Clocks a session never sent (#442, `lib/sync/sent-clocks.ts`): a
    session records, per client id, the highest clock it handed to an open
    socket, and takes a snapshot when each connection opens, before the
    provider flushes the frames it queued offline. When the server's sync
    step 1 holds an id's clocks past that snapshot, no peer could have seen
    them: the session re-issues that id from its last acknowledged clock
    before answering, with no refusal, and never re-sends or holds those
    clocks. This catches a plant with the person's exact placement and
    deleted content at their offline clocks, which the server can't tell
    from a repeat. Nothing is logged: the session acts alone, so the trace
    is a fresh client id for that person and the server's deletes over the
    squatted clocks. A re-issue starts at the last acknowledged clock, so text of the
    person's that landed without an acknowledgement moves too: it is kept,
    but can move relative to a peer's text written next to it. After a
    re-issue the session syncs again, since the server's first answer
    predates it.
  - Sent-clock records (#442, `lib/offline/sent-record.ts`): every session
    also writes, synchronously to `localStorage`, the highest clock it
    handed to an open socket, under keys of its own
    (`tinydocy-sent/<client>/<writer>/<document>` = `<clock>:<written at>`):
    its own id on every send while connected; every id it owns when the
    socket flushes and as each copy save captures the document; and
    another tab's id whose offline text it relayed from the copy in its
    sync step 2, once the server echoed the check after it, and only when
    the server held nothing past the device's record of that id and no
    frame with other items at those clocks came in first. A page load that
    takes an id in from the copy starts it from the highest any session
    recorded, so a reload or a discarded tab is covered too, and every sync
    counts what other tabs recorded sending of the session's ids, so an
    honest relay that was echoed isn't re-issued (one whose tab closed
    before the echo is: see below). With no record (copies saved before
    it, storage blocked) an id has no bound and falls back to the re-send's
    check. A write that fails (storage full) drops that id's whole record
    and leaves a tombstone (writer 0): the id has no bound, and no session
    records it again, until the tombstone is 14 days old. Browsers without
    Web Locks write none (no load takes an id in there). Each session holds
    a Web Lock while it lives and writes nothing until it has it; a page
    load that takes ids in folds the keys of sessions that are gone into
    its own, so a document keeps about one key per id and open session; an
    id goes once its newest key is 14 days old, or with its copy.
  - Not caught yet:
    - a plant with the person's exact placement and deleted content over
      frames that were in flight when the socket dropped (they were sent),
      or at the offline clocks of a device-copy id with no sent-clock
      record. The re-send passes as a repeat and the held deletes apply,
      as in the honest lost-acknowledgement case. Only an authenticated
      client id (#428's per-device secret proposal, an owner decision)
      tells them apart;
    - a long squat or collected plant under an id from an earlier page
      load when the copy was saved before #422, the id fell out of the 32
      kept, or the browser has no Web Locks (there, two tabs restoring one
      copy together can also both re-issue an id). A `gc` plant at an id
      from a copy saved before #422 is no longer re-issued at all (the
      session can't tell it from a forged entry, above): the document
      pauses after five refusals until a reload;
    - with `HOCUS_REDIS` across several instances, see the writer
      tracking above (a plant applied on another instance can also reach
      a relaying session after its echo); and the desktop app, which has no
      reconnect re-send;
    - a sent-clock record above what was sent: when the socket flushes,
      the ids a session took in from the copy are recorded at their whole
      state, a moment before its sync step 2 sends their offline text. A
      crash in those milliseconds (longer only when another document's
      frame triggers the flush) leaves a record that hides a later plant at
      those clocks from the next load's check, as before #442.
  - Honest text re-issued (a peer's delete of it undone), the cost of the
    sent-clock records erring toward catching plants:
    - a tab that relayed another tab's offline text from the copy and
      closed or lost its socket before the server echoed it records
      nothing, so the owner's reconnect, or a later load taking the id in,
      re-issues that text (the engineering lead's choice over recording at
      send, which a plant landing while the relay is on its way would
      hide behind; open to the owner);
    - `localStorage` reaches disk asynchronously: after a whole-browser
      crash or a power loss right after a frame goes out, the record can
      come back at an older, lower value that survived on disk, and the
      next load re-issues that text.
  - Order of checks: the schema check and, with `HOCUS_ROOT_ALLOWLIST=on`,
    the root check come first, so an update that also names a disallowed
    node or root closes with `schema_rejected` instead.
- `update_overlap_cut` (an update overlapped structs the server held only
  pending for its client without repeating them exactly: Hocus cut the
  held structs from the first such clock on, `dropped` clocks, and applied
  the update; `ip` is the sender's). `kind: "conflict"`: another placement
  or content, a struct someone planted at the sender's next clocks (#414).
  `kind: "deleted"`: alike but for deleted content on one side, which a
  plant aimed at a person's predicted anchor looks like (#413), and so
  does an honest re-send of the sender's own pending structs deleted
  since; that one re-adds them at once. Pending structs are only held
  until their parent arrives, nobody else has them, and an honest client's
  own update wins over a struct planted there. It used to be refused
  (`ws_update_overlap`), which locked the owner out. One line per squat is
  expected; a steady stream for one document means someone keeps
  planting.
- `pending_deletes_trimmed` (Hocus dropped deletes Yjs held pending over
  clocks no pending struct holds, or over clocks the incoming update
  writes, `trimmed` clocks, before or after an update (`phase: "update"`,
  with the sender's `ip`) or when a stored document loaded
  (`phase: "load"`)). #413: such a delete waits for clocks another person
  hasn't written yet and deletes their keystrokes as they land, even
  over a struct planted there to hold it. An honest client deletes only
  what it holds, so it never makes one. It can relay one, though: Yjs puts
  a document's pending deletes in every encoded state. Examples are a
  device copy synced from an older server, a session that gave up
  squatted clocks (#414), whose queued delete covers clocks the server
  never got, and a re-send of the sender's own pending structs, whose own
  deletes come back with it. So trimming never refuses. A line without
  such a recovery, old copy or re-send nearby means someone aimed deletes
  at another person's next clocks.
- `document_store_dropped_pending` (a document's state wouldn't load with the
  structs Yjs held pending, so Hocus stored it without them and dropped them
  from the live document; honest edits are kept) and
  `document_store_refused_unloadable` (even that wouldn't load; the previous
  stored state stays). Each is logged at most once per document per hour.
  Only a forged update gets a document there, so treat either as an incident:
  - find the document's `ws_unknown_schema_name` lines;
  - run `bun scripts/audit-document-loads.ts` on a copy of the database;
  - restore anything it lists from `backups/`.
- `ws_root_rejected` (an update wrote to, or deleted from, a root its document
  kind doesn't allow; `kind`, `roots` (up to three names, 40 characters each)
  and `enforced`). With `HOCUS_ROOT_ALLOWLIST=on` the connection is closed with
  `4422` `schema_rejected` and every refusal is logged. With `log` the update
  is applied and the line is logged once per document per minute, `held`
  counting the rest. Before switching to `on`, any `enforced: false` line from
  an ordinary client means a root the allowlist is missing.
- `ws_comment_rejected` (a share's update broke the comments validator;
  `code` `schema_rejected` (4422) with a `reason` such as `head_overwrite`,
  `message_overwrite`, `comments_off` or a value check like `body`;
  `code` `comments_full` (4409) with the cap: `threads`, `messages`,
  `messagesPerThread` or `bytes`; or `code` `comments_unresolved` (4425):
  the update overwrote a value the server doesn't have, with content that
  could land in `comments` unchecked). Never logs comment text or names.
  `comments_full` can come from an honest client (a week of offline
  comments). So can `comments_unresolved`, but only when a client
  overwrites a value the server hasn't received yet: it edits a comment
  made offline, or changes an attribute (heading level, alignment, `dir`)
  of an element the server lacks, typically just after a resume or a
  dropped update. Such a client is refused about once per edit, retries
  at most five times in about 30 s and recovers. More than about six from
  one connection in a minute, or `comments_unresolved` on a share nobody
  edits offline, isn't that pattern and deserves a look. The other codes
  only come from a hostile, broken or outdated client.
- `comments_post_apply_repair` (the backstop behind the comments validator
  changed stored comment values that failed the same checks after Yjs
  applied an update: `removed` deleted, `restored` put back to the last value
  the server accepted, `reasons` counted by check, never any text).
  - `phase: "load"`: values stored before the validator.
  - `phase: "update"`: a value got past the validator's prediction of where
    Yjs puts a struct. Only a forged update does that, so any `update` line
    is worth reporting as a validator bug.
  - Logged once per document per minute, with `held` counting the rest.
- `map_entry_split_repaired` (Hocus deleted the live left half of a split
  map entry or element attribute in the same transaction, `removed` halves;
  `ip` is the connection whose update made the split). Honest clients write
  each entry as one item, so only a forged update makes a splittable one.
  Unrepaired, deleting the entry's parent made Yjs throw while collecting it
  and stop emitting updates for the document, so nothing was broadcast or
  stored until it unloaded. Logged once per document per minute, with
  `held` counting the rest. Any line is a client forging updates. Since
  #399 the guard refuses such entries, so a line means a document stored
  before that held one.
- `map_entry_collected` (an accepted update released a pending struct that
  would land as a forged map entry, and Hocus took out that struct's own
  clocks first: `dropped` clocks cut from the pending structs of a client
  id the update writes for (the forger took that id, and cutting keeps its
  owner's next clocks free), `collected` clocks turned into a GC on the
  server and every client otherwise. After a GC, pending structs hanging
  off it become GCs too; after a cut they stay pending and are checked
  again when the owner's next write releases them. Honest pending structs
  below it, even under the same client id, land with the update). The entry's key wasn't known when it arrived, so
  it was held, not refused; honest text typed before a sync step 2 looks
  the same then. Unchecked, the key's value
  differed between the live document and a fresh load of its stored state
  until the document unloaded. Logged once per document per minute, with
  `held` counting the rest. Any line means someone forged an update, but
  the logged `ip` is not theirs: it is the connection whose update released
  the struct, usually an honest person whose next clock it was anchored on.
  Look for the forger among the document's earlier connections.
- `ws_comment_rate` (a connection passed `HOCUS_COMMENT_THREADS_PER_MINUTE`
  or `HOCUS_COMMENT_MESSAGES_PER_MINUTE`; `over` names which; closed with
  `4429` `comment_rate`). A connection's first sync step 2 is exempt, so
  offline comments never trip it; honest clients stop at 6 and 20.
- `hocus_admin_request` (a request on the operator socket, `HOCUS_ADMIN_SOCKET`:
  `method`, `path`, `status`, and for a comment deletion `share_id`,
  `thread_id` and `result`). Every use is logged, never the token. A `401`
  means someone on the server holds the socket with the wrong token.
- `comments_orphans_removed` (Hocus deleted `removed` anchor, status and
  message keys whose thread head was gone when it loaded a share).
- `tabs_doc_repaired` (malformed entries removed from a shared tab list; repeated
  events point to a client writing bad data)
- `editor_root_swept` (Hocus deleted content that is not an element from the
  top of a document's editor fragment, which no client could otherwise open;
  `removed` counts entries, `types` uses fixed labels such as `text` and never
  content). `phase: "load"` cleaned a document stored before the sweep
  existed. `phase: "update"` means a client sent the content ahead of the block
  it follows, so ingress could not place it. `ip` is the connection whose
  update released the content, not necessarily the one that sent it: an
  attacker can arrange for it to be an innocent client's, so never ban or
  block on the IP alone. Update lines are logged at most once per document per
  minute; the sweeps in between are counted in one later line with `sweeps`
  (and no `ip`), written when the next minute's first sweep or the document's
  unload comes. Treat any `update` event as P2; see the
  [schema rollout runbook](schema-rollout-runbook.md).

Hocuspocus Logger output is one JSON line per message (`{"type":"hocus",...}`), so
client-chosen document names cannot forge log lines.

Expected healthy signals:

- Occasional throttles, low invalid-id noise
- Retention purge succeeds with bounded deletions

Failure signals:

- Sharp sustained increase in `documents_delete_throttled`
- Frequent `documents_delete_failed`
- Repeated missing/failed retention events
- Sharp sustained increase in `documents_restore_throttled` or
  `documents_closed_list_throttled`: restore (`POST /api/documents/restore`) and
  the Recently closed list (`GET /api/documents/closed`) each have their own
  `HTTP_MUTATION_RATE_LIMIT` limiter per IP; a restore of many tabs is one unit
- `documents_delete_throttled` with `"ip":"unknown"` in production: client IPs
  are not being resolved, so everyone shares one bucket. Check `TRUSTED_PROXY`
  and the proxy's forwarding headers.

## Immediate Actions

1. Reduce blast radius by tightening/de-tuning env thresholds as needed.
2. If WS runtime instability appears, restart the Hocus process; tune or disable `HOCUS_THROTTLE` / guardrail envs if false positives dominate.
3. If retention fails repeatedly, run purge manually after service stabilization.

## Taking Content Down

Closing a tab no longer takes content down: anyone using the sandbox can restore a
closed tab for `CLOSED_RETENTION_DAYS`. Never close abusive content from the tab bar.
Delete and tombstone it at once with the operator command, on the host:

```bash
cd /opt/projects/editor.docs.plus && DB_PATH=/opt/projects/editor.docs.plus/db.sqlite bun run scripts/delete-document.ts <id>
```

It logs `document_deleted_by_operator` and exits 2 for an invalid or system id. The
same command frees `MAX_TOTAL_DOCUMENTS` capacity at once (a closed document only
frees it when the purge runs). Never reset or overwrite a document's stored Yjs state:
browsers holding an offline copy would push the old content straight back on
reconnect.

## Scheduled Jobs

- Retention: the `editor-purge` PM2 app in `ecosystem.config.cjs` runs
  `scripts/purge-retention.ts` daily at 03:17 (host time); deploys never run it. With
  `PURGE_MODE=on`, after a backup, it deletes and tombstones documents closed more
  than `CLOSED_RETENTION_DAYS` ago (a closed tab that is listed again in the stored
  tab list is kept, with its closure, and decided again on the next run), then
  documents idle for `RETENTION_DAYS`, and drops tombstones older than
  `TOMBSTONE_RETENTION_DAYS`. Names in `PURGE_KEEP_DOCUMENTS` are skipped by both
  purges and logged as `keptNames`. The file ships `on` (since #138), which backs the
  database up first; `dry-run` logs what it would delete (including
  `wouldDeleteClosedNames`) and changes nothing, and under `off` or `dry-run` closed
  documents are hidden after the window but never deleted.
  `CLOSED_RETENTION_DAYS` sits in the shared `storageEnv`, so Next.js and the purge
  agree. See "Scheduled jobs" in `deploy-runbook.md`.
  The same run then sweeps share images (only where shares have run): links a
  share's stored document hasn't referenced for `ASSET_UNREFERENCED_GRACE_HOURS`
  (23, so the next daily run is always past it), then images that have had no link for that long (counted from the run
  that first saw them unlinked), plus files in `assets/` with no row and
  leftover uploads in `assets/tmp/`. Symlinks and unexpected entries are
  skipped and counted (`skippedEntries`), and `assets/quarantine/` (evidence
  kept by `share-admin`) is never touched; a busy delete is skipped
  (`skippedDeletes`) and retried the next day. A dry run counts the same set.
  A live share with no stored document yet keeps its links; once it is past
  its expiry, it doesn't, even if nobody connected to end it. The sweep and
  Hocus judge expiry with the same check and `SHARE_EXPIRY_DAYS` (30), so set
  that only in the shared `storageEnv` (used by `editor-hocus` and
  `editor-purge`), never on Hocus alone: otherwise the sweep could drop the
  links of a share Hocus still serves, or keep an expired one's.
- Rotate PM2 logs (`pm2-logrotate`, 14 days): abuse events contain IP addresses.

## Client IP Extraction Policy

Per-IP guardrails (`WS_CONNECTION_LIMIT`, `DOC_CREATION_RATE_LIMIT`,
`HTTP_MUTATION_RATE_LIMIT`, Hocuspocus Throttle) key on the client IP from
`lib/security/client-ip.ts`.

- Use `X-Forwarded-For`/`X-Real-IP` only when `TRUSTED_PROXY=1`.
- `TRUSTED_PROXY=0` (default): both headers are client-controlled and ignored.
  - WebSocket: the TCP peer address.
  - HTTP (`DELETE /api/documents/[id]`, `POST /api/documents/restore`,
    `GET /api/documents/closed`): Next.js route handlers have no socket
    address, so all requests share the `unknown` key. The limit becomes global
    instead of bypassable by rotating headers.
- `TRUSTED_PROXY=1`: the rightmost `X-Forwarded-For` entry (the address the
  proxy appended; entries to its left are client-supplied), else `X-Real-IP`,
  else (WebSocket only) the peer address.
  - Assumes one proxy hop that appends to `X-Forwarded-For` (Traefik, Caddy,
    HAProxy, nginx `$proxy_add_x_forwarded_for`). Behind a CDN plus a proxy the
    rightmost entry is the CDN edge, so clients share a key per edge.
  - The app ports (`3847`, `3848` under PM2) must be reachable only from the
    proxy. A client that reaches them directly can forge the headers.
- The Hocuspocus server resolves the IP once at the WebSocket upgrade and
  rewrites the request so `X-Real-IP` holds it and `X-Forwarded-For` is
  removed. Guardrail hooks and Throttle all read that value.
- Values that are not a bare IP (for example `203.0.113.5:4711`) become
  `unknown`; IPv4-mapped IPv6 (`::ffff:203.0.113.5`) is unwrapped.
- In non-dev environments (`NODE_ENV` other than `development`), private/reserved
  addresses are treated as unknown client identity. Behind a proxy with
  `TRUSTED_PROXY=0`, every client therefore shares `unknown`.
