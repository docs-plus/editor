# Showcase seed

**Status:** in progress (2026-12-06). **Owner decisions (2026-12-06):** an operator command only, never visible to visitors and never run on its own; it seeds **sandbox tabs** (shared server documents in the tab bar); the content is **one cohesive story**, a fictional team's workspace where every feature appears naturally.

## Goal

One command fills a TinyDocy sandbox with a polished, believable set of documents that shows off every feature, for live demos, screenshots, videos and marketing. Running it again restores the same showcase.

## Shape

- **Contract:** `lib/showcase/types.ts`. Content is data (`Showcase`); the writer turns it into documents. Neither side imports the other's internals.
- **Content:** `lib/showcase/content/`. The story, the people and each document as ProseMirror JSON, valid against `lib/headless/headless-schema.ts`. Cross-document links use `showcaseHref(slug, headingId?)`, which the writer resolves.
- **Coverage:** a unit test proves every schema node, every mark and the notable attributes appear somewhere in the showcase (the inventory lives next to the content), every document validates against the schema and stays well under the size cap, every comment quote occurs exactly once, and every `showcase:` reference resolves.
- **Media:** every embed kind the sandbox accepts appears with openly licensed media (for X, the platform's own documentation example). Each is credited in its caption and listed with its licence in `lib/showcase/content/media.ts`. Video and audio are small generated CC0 files bundled in `public/showcase/`; the one image is the Playground's own illustration (MIT, the repository's licence). Only Loom is left out, because no openly licensed Loom video could be verified. The coverage test refuses an embed, image or media src that `media.ts` doesn't list. Comments and smart chips are part of the content, but the sandbox refuses them, so the demo shows neither (see the runbook). Mermaid source panes can't be seeded folded: the fold is each browser's own choice, kept in `localStorage`, not a document attribute.
- **Writer:** `lib/showcase/writer/` and `scripts/seed-showcase.ts` (`bun run seed:showcase`). It connects to a Hocus server as an ordinary client, writes each document, builds and checks the comment threads through the comments model (without writing them: the sandbox refuses them), and lists the documents as tabs after Playground, in order.

## The command

```
bun run seed:showcase --target ws://127.0.0.1:<port> [--http http://127.0.0.1:<port>] [--dry-run] [--reset]
```

- `--print-ids [--namespace <name>]` prints the namespace's document ids as a `PURGE_KEEP_DOCUMENTS` line and exits.
- `--target` is required. There is no default server. Writing to a target that isn't localhost also needs `--yes-remote` (a `--dry-run` connects to nothing and doesn't), and the command prints what it will do first.
- `--dry-run` builds and validates everything, prints the plan and writes nothing.
- Running it twice doesn't duplicate anything: the showcase documents have stable ids derived from their slugs (under a `--namespace`, default `showcase`). A re-run rewrites their content in place and re-lists any missing tab. `--reset` also moves the showcase tabs back into order.
- **Retention:** the daily purge never deletes or tombstones the documents named in `PURGE_KEEP_DOCUMENTS` (exact names only); production lists the default namespace's ids in `editor-purge`'s env, so a showcase nobody edits stays.
- It obeys the server's guards (origins, rate limits, size cap) and never needs a secret beyond what any sandbox visitor has.

See `docs/operations/showcase-seed.md` for the runbook (added with the writer).
