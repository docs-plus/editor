# Upstream note: a host `pre` rule keeps a folded Mermaid source open

Ready to file against `@docs.plus/extension-mermaid` (seen on 2.3.0) as a
suggestion, not a defect. Not filed yet. TinyDocy fixed its side in #508:
`components/tiptap-node/code-block-node/code-block-node.scss` no longer
gives the source `pre` the code-block box. Nothing to drop when a release
changes this.

---

**Title:** Fold depends on the host not styling `pre`: a host code-block
rule leaves an empty band under the head

## Summary

Every package rule sits under `:where()` so any host rule wins, which is
documented and right for colours and spacing. The source fold, though,
works only if the source `pre` has no vertical margin, padding or border:
it tweens the pane's row to `0fr` and sets the `pre`'s `padding-block` to
0. A host that styles code blocks with a plain `pre` rule (most editors:
margin, padding and a border) wins over both, so:

- **Folded:** the row can't shrink below the `pre`'s margin, padding and
  border. In TinyDocy that left an empty band of about 82 px between
  "Mermaid source · N lines hidden" and the diagram.
- **Open:** the source shows as a second bordered, inset box inside the
  block.

## Suggestion

Either of:

1. Give the folded state's layout reset real specificity, since it is
   behaviour rather than a default, e.g.
   `.mermaid-diagram[data-source='folded'] .mermaid-diagram__source > pre { margin-block: 0; padding-block: 0; border-block-width: 0; }`
   (and `min-height: 0` on the open state).
2. Or say in the README that host `pre` rules reach the source pane, and
   show the exclusion hosts need:
   `pre:not(:where(.mermaid-diagram__source > pre)) { … }`.

## Reproduce

Any host stylesheet with
`.ProseMirror pre { margin: 1.5em 0; padding: 1em; border: 1px solid; }`,
then insert a Mermaid block and fold its source.
