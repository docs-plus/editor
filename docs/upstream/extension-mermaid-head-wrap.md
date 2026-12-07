# Upstream note: the folded head wraps onto several lines on a narrow block

Ready to file against `@docs.plus/extension-mermaid` (seen on 2.3.0) as a
defect. Not filed yet. TinyDocy fixed its side in #515:
`components/tiptap-node/code-block-node/code-block-node.scss` overrides the
head's column, truncates the summary and shows the actions as icons on a
narrow head. Drop those rules when a release fixes this.

---

**Title:** Folded head: "Mermaid source · N lines hidden" wraps one word
per line on a narrow block

## Summary

The head is a grid of `1fr auto`. The second column holds the actions
(Syntax, Copy, Hide/Show source with their labels), and it keeps their
full width while they are hidden, since the label and the actions share
the cell. `1fr` cannot shrink below its content's min-content width, so the
folded summary gets what is left and wraps. At 390 px wide (a 340 px
block) the summary had about 60 px and took four lines, and the head grew
from 32 px to 56 px. With touch's 44 px icon buttons it wraps from about
412 px down.

## Suggestion

1. `grid-template-columns: minmax(0, 1fr) auto` on the head, and on the
   summary `min-width: 0; overflow: hidden; white-space: nowrap;
   text-overflow: ellipsis`.
2. Below a head width where labelled actions and the summary no longer fit
   (about 480 px of the head's content box at its 12 px text), show a
   folded head's actions as icons, as
   the touch rule already does. A container query on the head keeps it
   per block: `container: mermaid-head / inline-size` and
   `@container mermaid-head (width < 480px) { .mermaid-diagram__text { display: none } }`.
3. In a right-to-left page the summary is English text: with
   `unicode-bidi: plaintext` it starts with "Mermaid" and the ellipsis cuts
   its end, rather than its start.

## Reproduce

Insert a Mermaid block, fold its source, and set the viewport to 390 px.
