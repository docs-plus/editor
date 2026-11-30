# Design review: `/download` screenshots (brand design B8)

The shots themselves are the deliverable, so they aren't copied here: they
live in [`app/download/_media/`](../../../../app/download/_media/), as 2×
PNG masters in light and dark, with their alt text in `shots.ts`.

| Shot (§4.7) | Files | What it shows |
|---|---|---|
| 1 (frameless stand-in) | `library-document-{light,dark}.png` | Library sidebar (Recent, three documents, two tags), "Trip plan" with its outline |
| 2 | `outline-fold-{light,dark}.png` | "Day by day" folded in the outline and on the page |
| 4 | `settings-page-{light,dark}.png` | Settings › Page: style, text size, width, font |
| 5 | `quick-open-{light,dark}.png` | Quick Open over the Library, "gar" finding "Garden notes" |

Taken by `bun scripts/capture-marketing.ts` from the desktop app's test build
(hidden windows, `--force-device-scale-factor=2`), with fictional sample
documents typed through the UI and tags added over the app's own library
calls. Real UI only, no annotations, Default page font (§3.3, §3.4).

Not here: shot 1 with each OS's native frame (the owner, on real machines),
shot 3 (first-run sheet, OB1) and shot 6 (share dialog, Live milestone). The
demo video's storyboard and transcript draft is `app/download/_media/demo-transcript.md`.
