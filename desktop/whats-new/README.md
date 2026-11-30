# Desktop release notes

One file per desktop release, `<version>.md`, bundled into the app as
Help › What's New (never fetched) and, from Gate 5, rendered on the web's
`/releases` page. `scripts/desktop-release-notes.ts --version <version>`
writes the first draft from the `- **Desktop:** …` bullets in
`CHANGELOG.md`; the owner edits it in the release-prep PR
([release runbook](../../docs/operations/desktop-release-runbook.md)).

The format (`lib/whats-new/notes.ts` parses it; the unit tests refuse a file
that doesn't parse):

```markdown
# TinyDocy 1.2.0

Released 2026-12-08 · Beta

- **Find and replace** works across the whole document.
- At most 6 bullets, in user voice. Only `**bold**` and
  [https links](https://tiny.docs.plus) are formatted.

Library format 2 · Document schema 3 · Client schema 3
```

A security release says so in a bullet that starts with `**Security:**`.
