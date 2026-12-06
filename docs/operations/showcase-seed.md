# Showcase seed runbook

`bun run seed:showcase` fills a sandbox with the showcase: a small set of
documents about one fictional team, listed as tabs right after Playground.
Use it for live demos, screenshots, videos and marketing. Visitors never
see the command and nothing in the app runs it. An operator runs it by hand.

Spec: [`docs/superpowers/specs/2026-12-06-showcase-seed.md`](../superpowers/specs/2026-12-06-showcase-seed.md).
Code: `lib/showcase/writer/` and `scripts/seed-showcase.ts`.

## What it does

1. **Builds and checks everything first.** Each document is checked
   against the editor's schema and against the sandbox's own rules: the
   title heading comes first, the nodes and marks are ones the sandbox's
   Hocus accepts, and every link is a web link. Every `showcase:<slug>`
   reference must resolve. Every comment quote must occur exactly once.
   If anything fails, the command lists every problem and writes nothing.
2. **Writes each document** over an ordinary WebSocket connection, as a
   visitor's browser does. Document ids come from `--namespace` and the
   slug (a UUID derived with SHA-256), so a re-run reaches the same
   documents. The content replaces what is there in one transaction, as
   an edit: blocks that already match are kept, and nothing is appended.
   Each write is confirmed with a sync check (the server echoes it once
   it has applied the write). It is then read back on a fresh connection
   and compared with what was planned.
3. **Lists the tabs** in `global-tabs`: each showcase document right after
   Playground, in story order. Playground and visitors' tabs are never
   moved, renamed or removed. A showcase tab that a visitor closed is
   reopened through `POST /api/documents/restore` (as Undo and Recently
   closed do), then listed again in its story place.
4. **Prints a summary**: each title with its link.

What the sandbox can't show yet, and what the command does instead:

| Content feature | In the sandbox |
| --- | --- |
| Links to other showcase documents | Written as `<site>/?doc=<id>#<heading data-toc-id>`. Opening one switches to that tab and lands on the heading (#497). |
| Smart chips (`docChip`) | Library-only: the sandbox's Hocus refuses them. Each chip becomes its label as linked text pointing at the same target. The summary counts them. **The demo shows no chips.** |
| Comment threads | Sandbox documents may hold only the editor's content (`ALLOWED_ROOTS.sandbox`), and the sandbox doesn't mount comments. Threads are built and anchored on a copy to check the content, and are not written. **The demo shows no comments.** |
| Mermaid source panes | Whether a diagram's source is folded is each browser's own choice (`localStorage`, keyed by the source), not part of the document, so the seed can't fold them. In an editable document every source starts open until a viewer folds it. Fold them by hand before recording a demo. |

## Media

Every embed and media file the showcase shows is listed, with its
licence and where that licence is stated, in
`lib/showcase/content/media.ts`. The content test refuses any other src.
Each embed answered the platform's public oEmbed endpoint on 2026-12-06.

| Where | Kind | Media | Licence |
| --- | --- | --- | --- |
| Launch plan, Launch film | YouTube | [Sintel](https://www.youtube.com/watch?v=eRsGyueVLvQ), Blender Foundation | CC BY 3.0 |
| Launch plan, Launch film | Vimeo | [Big Buck Bunny](https://vimeo.com/1084537), Blender Foundation | CC BY 3.0 |
| Launch plan, Launch film | Spotify | [“Somewhere Sunny”](https://open.spotify.com/track/0LrHzQHk5gYGbMsoVbKDuS), Kevin MacLeod | CC BY 4.0 |
| Weekly sync, Community | SoundCloud | [“Home Was You”](https://soundcloud.com/scottbuckley/home-was-you-cc-by), Scott Buckley | CC BY 4.0 (SoundCloud's licence field and [the composer's library](https://www.scottbuckley.com.au/library/home-was-you/)); the artwork carries no logo |
| Roadmap, How people find a walk | X | [The post X's developer docs embed](https://x.com/Interior/status/463440424141459456), U.S. Department of the Interior | U.S. government work |
| Product spec, During a walk | Image | `/playground/welcome.png`, the Playground's own illustration, resized and wrapped left | MIT, the repository's licence |
| Product spec, During a walk | Audio | `/showcase/arrival-chime.mp3`, generated | CC0 |
| Product spec, What the walk card shows | Video | `/showcase/dawn-to-dusk.mp4`, generated, wrapped right | CC0 |

- **Captions credit each work** (title, author, licence), as CC BY asks.
- **The X post** is the example in X's own oEmbed documentation, a U.S.
  government work. Its player doesn't need X's oEmbed endpoint: when that
  fails, the editor builds the post's quote itself and X's `widgets.js`
  renders it.
- **Loom is left out.** Loom has no licence field, and its own public
  videos are product promotion.
- **Bundled files** live in `public/showcase/` and are written as
  root-relative paths. They load from whichever site opens the document
  (same origin, allowed by `media-src 'self'`), so the server must run a
  build that includes them. `bun scripts/showcase-media.ts` regenerates
  both with ffmpeg from formulas, not recordings.
- **Embeds load third-party players** in the visitor's browser, from the
  hosts the sandbox CSP already allows (`frame-src`). If a platform takes
  an item down, its player shows the platform's own error. Replace the
  entry in `media.ts` and re-seed.
- **Screenshots:** Vimeo serves a bot check to headless Chromium, so take
  screenshots in a headed browser.

## Local use

Start the servers (`make dev`), then:

```sh
bun run seed:showcase --target ws://127.0.0.1:1234 --http http://localhost:3000 --dry-run
bun run seed:showcase --target ws://127.0.0.1:1234 --http http://localhost:3000
```

Open the sandbox: the showcase tabs follow Playground.

`make dev`'s Hocus has Throttle on, so keep the default pacing (one
connection every 5 s). On a Hocus started with `HOCUS_THROTTLE=0`, as the
e2e servers are, `--interval-ms 0` is fine.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `--target <url>` | required | The Hocus WebSocket URL. No default server. |
| `--http <url>` | required | The sandbox's Next.js origin, for the restore API. |
| `--site <url>` | `--http` | The origin written into document links (`?doc=` URLs). |
| `--origin <origin>` | the `--http` origin | The `Origin` header on every request. |
| `--namespace <name>` | `showcase` | Document id namespace (`a-z`, `0-9`, `-`). |
| `--interval-ms <n>` | `5000` | Pause between connections. |
| `--dry-run` | off | Build, check and print the plan. Writes nothing and connects to nothing. |
| `--reset` | off | Also move the showcase tabs back to right after Playground, in story order. |
| `--yes-remote` | off | Required to write to any target or `--http` that isn't localhost. A `--dry-run` connects to nothing and doesn't need it. |
| `--print-ids` | off | Print the `PURGE_KEEP_DOCUMENTS` line for `--namespace` and exit. Needs no other option. |

Exit codes: `0` done, `1` the plan was refused or the server refused a
step, `2` bad options.

## Seeding a demo or production server

1. **Dry run first**, from a checkout of the commit the server runs:

   ```sh
   bun run seed:showcase --target wss://ws.tiny.docs.plus --http https://tiny.docs.plus --dry-run
   ```

   Read the plan: ids, sizes, link and chip counts, and the
   `PURGE_KEEP_DOCUMENTS` line (see "Retention"). A dry run connects to
   nothing, so it needs no `--yes-remote`.
2. **Origin.** Hocus refuses sockets whose `Origin` isn't in
   `HOCUS_ALLOWED_ORIGINS`. The command sends the `--http` origin, which
   is what a visitor's browser sends. Pass `--origin` only when the site
   is served from another origin.
3. **Rate limits.** The command opens one connection at a time: 2 per
   document (write, then read back) and 2 for the tab list. It never
   reconnects after a refusal. The default 5 s pause keeps it under
   Throttle's 15 attempts a minute (`HOCUS_THROTTLE_MAX_ATTEMPTS`); a ban
   lasts `HOCUS_THROTTLE_BAN_MINUTES`. The first seed also creates one
   document per showcase document, and `DOC_CREATION_RATE_LIMIT` (10 an
   hour per address by default) can stop it part way. The documents
   already written are kept: re-run after the hour.
4. **Run it** with `--yes-remote`. Remote targets must use `wss://` and
   `https://`.
5. **Check** the sandbox in a private window: the tabs, then open each
   document.

The command needs no secret: it can do only what any visitor can do.

## Re-runs and `--reset`

- **A re-run** restores the showcase content exactly. A visitor's edits
  to a showcase document are replaced, and a document that hasn't changed
  isn't written. It re-lists any showcase tab a visitor closed, updates
  changed titles, and removes extra copies of a showcase tab. Tabs a
  visitor moved stay where they are.
- **`--reset`** does all of that and also moves the showcase tabs back to
  right after Playground, in story order. Visitors' tabs keep their own
  order after them.

**Never delete a showcase document to reset it.** A deleted name is
tombstoned and can never come back (`TOMBSTONE_RETENTION_DAYS`). The
command would stop with `document_deleted`. Re-run instead, or seed a
fresh set under another `--namespace`.

## Retention

The daily purge (`editor-purge`) deletes and tombstones every sandbox
document nobody has edited for `RETENTION_DAYS` (30). Opening a document
doesn't count, and a re-run with unchanged content writes nothing, so
without help the showcase would be purged about 30 days after it is
seeded, and its names blocked for `TOMBSTONE_RETENTION_DAYS` (90).

`PURGE_KEEP_DOCUMENTS` prevents that. It is a comma-separated list of
exact document names that the purge never deletes or tombstones, whether
idle or closed past the restore window (a kept document that was closed
only loses its closure, so a re-run lists it again). Only exact names
count, never prefixes or patterns, so a visitor can't escape retention by
choosing a name. Entries that aren't valid document names, or past the
first 64, are ignored and logged (`retention_purge_keep_ignored`). Each
run logs the kept documents it skipped (`keptCount`, `keptNames`).

- **Production** keeps the default `showcase` namespace: the eight ids are
  in `editor-purge`'s env in `ecosystem.config.cjs`, and a unit test checks
  they match the seed. The deploy applies them (`startOrRestart
  --update-env`).
- **Another namespace or server:** print its line with
  `bun run seed:showcase --print-ids --namespace <name>` (a `--dry-run`
  prints it too) and set it in that server's `editor-purge` env.

## When it stops

The command stops at the first refusal, prints the server's reason with
what to do, and exits `1`. Everything written before that step stays.
A re-run continues safely.

| Reason | Meaning |
| --- | --- |
| `ws_origin_rejected` | The `Origin` isn't in `HOCUS_ALLOWED_ORIGINS`: fix `--origin` or `--http`. |
| `throttled` | Throttle refused the connection and may have banned the address. Wait, then raise `--interval-ms`. |
| `ws_upgrade_rate`, `ws_sockets_per_ip`, `ws_connection_limit_exceeded` | Too many sockets or connections from this address. Close other sandbox tabs, wait, re-run. |
| `doc_creation_rate_limit_exceeded` | The new-document rate is used up. Re-run after an hour. |
| `document_too_large` | A document is over `MAX_DOC_SIZE_BYTES`. Shorten the content. |
| `document_deleted` | That id is tombstoned. Use another `--namespace`. |
| `schema_rejected` | The server refused a node or mark. The content and the server's build don't match. |
| `client_outdated` | The server needs a newer client schema. Update the checkout. |
| `mismatch` | The read-back differs from the plan (someone edited meanwhile). Re-run. |
