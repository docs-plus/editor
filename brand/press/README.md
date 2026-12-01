# TinyDocy press kit

For writers, reviewers and community posts. Everything here may be used to
write about TinyDocy. (Brand design §4.8, B9.)

## In one paragraph (100 words)

TinyDocy is a free, open-source document editor for Mac, Windows and Linux
that keeps your documents on your computer. It works offline, needs no
account, and sends no usage data: the only automatic network request is an
update check, which sends the app version and your system. Documents are
structured: every one starts with a title, and its sections can be folded,
dragged and filtered from an outline beside the page. A Library with
folders, tags and Quick Open keeps them in reach. When you choose, you can
share one document for live editing. TinyDocy is made by docs.plus and is
MIT-licensed.

## In one line

TinyDocy is a free document editor that keeps your documents on your
computer.

## Name

- **Written:** TinyDocy, with a capital T and D and no space. Never
  "Tinydocy", "Tiny Docy" or "TD".
- **Said:** "tiny-docky".
- **Who makes it:** "TinyDocy, by docs.plus". docs.plus is always lower case,
  even at the start of a sentence.
- **What it isn't:** "docs.plus Desktop". docs.plus is a separate group
  product; TinyDocy is a private, local editor.

## Facts

| | |
|---|---|
| Platforms | macOS 13 or later; Windows 10 and 11 (64-bit); Linux (64-bit, `.deb` and AppImage) |
| Price | Free |
| Licence | MIT ([source](https://github.com/docs-plus/editor)) |
| Account | None |
| Where documents live | In a library folder on the computer |
| Network | An update check (app version and system), and nothing else unless you share a document |
| Status | Beta until 1.0.0 |
| Download | tiny.docs.plus/download |
| Release notes | tiny.docs.plus/releases (also an Atom feed) |

Use the privacy sentence as written, never a stronger version: "Nothing you
write leaves this computer unless you share it or keep backups in a cloud
folder. Update checks send only the app version and your system." Every
claim here must be backed by a passing test before the launch;
[claims.md](claims.md) tracks which are.

## Screenshots

Real UI with sample documents, light and dark, 2×, in
[`app/download/_media/`](../../app/download/_media/) (alt text in
`shots.ts`):

- `library-document-{light,dark}.png`: the Library and a document with its
  outline
- `outline-fold-{light,dark}.png`: a section folded from the outline
- `quick-open-{light,dark}.png`: Quick Open
- `settings-page-{light,dark}.png`: Settings › Page

Please don't crop out the interface, add device frames or annotate inside the
image; put captions beside it.

## Mark and lockup

The mark is concept A, "Title page" (brand design §2.2, D34): a page with
a heavy title bar. Every file is generated from `lib/brand/mark.ts` by
`bun scripts/brand-assets.ts`; never edit them by hand.

- `mark-plated.svg` / `.png` (1024 px): the app icon, amber plate
- `mark-unplated.svg` / `.png` (1024 px): the page alone, for light
  backgrounds and small sizes
- Every other variant (dark, sandbox grey, maskable, the hand-tuned 16, 20
  and 24 px frames) is in `brand/masters/`.

The lockup files (mark, "TinyDocy" and "by docs.plus", §3.1) follow with
B7's bundled Inter.

Rules (§3.1): the wordmark is Inter SemiBold; the lockup's gap is half the
mark's height; don't recolour the mark outside the palette, add effects, put
it on photos, or set the wordmark in another font.

## Colour and type

| | Light | Dark |
|---|---|---|
| Brand amber (fills, the mark) | `#bb4d00` | `#bb4d00` |
| Amber for text | `#bb4d00` (5.03 : 1 on white) | `#fe9a00` (9.23 : 1 on the dark background) |
| Paper (share images) | `#fffbeb` | — |

Type: Inter (400, 600, 700) for the interface and the website.

## Contact

**OWNER: press contact address** (until then, the project's
[GitHub](https://github.com/docs-plus/editor) or
[Discord](https://discord.com/invite/25JPG38J59)).
