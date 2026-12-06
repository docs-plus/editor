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
| Links to other showcase documents | Written as `<site>/?doc=<id>#<heading data-toc-id>`. They switch tabs once the sandbox reads `?doc=` (a separate change). |
| Smart chips (`docChip`) | Library-only: the sandbox's Hocus refuses them. Each chip becomes its label as linked text pointing at the same target. The summary counts them. |
| Comment threads | Sandbox documents may hold only the editor's content (`ALLOWED_ROOTS.sandbox`), and the sandbox doesn't mount comments. Threads are built and anchored on a copy to check the content, and are not written. |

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
| `--yes-remote` | off | Required for any target or `--http` that isn't localhost. |

Exit codes: `0` done, `1` the plan was refused or the server refused a
step, `2` bad options.

## Seeding a demo or production server

1. **Dry run first**, from a checkout of the commit the server runs:

   ```sh
   bun run seed:showcase --target wss://ws.tiny.docs.plus --http https://tiny.docs.plus --dry-run
   ```

   Read the plan: ids, sizes, link and chip counts.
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

**Retention.** Like every sandbox document, a showcase document that
nobody edits for `RETENTION_DAYS` (30 by default) is purged and
tombstoned. A re-run with unchanged content writes nothing, so it doesn't
count as an edit. To keep a long-lived demo, raise `RETENTION_DAYS` on
that server, or re-seed under a new `--namespace` once the old one is
gone.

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
