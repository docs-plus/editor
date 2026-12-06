# Upstream issue: sankey labels collide when the layout shrinks to fit

Ready to file against `pele` (obsidianmd/pele; seen on 1.8.0, drawn through
`@docs.plus/extension-mermaid` 2.3.0). Not filed yet. The extension only
mounts Pele and passes no width options, so the report belongs to Pele, not
the extension. TinyDocy works around it (#507) in
`components/document-editor/document-editor.scss` (WIDE DIAGRAMS): a sankey's
host keeps at least 480 px and the preview scrolls sideways. Drop the floor
when a release keeps labels apart at any width.

---

**Title:** sankey: node labels overlap each other and the next column when
`maxWidth` shrinks the layout

## Summary

`mount()` passes the host's content width as `maxWidth`. When the drawn
sankey (layout width plus the labels that stick out past the first and last
columns) is wider than that, the fit step lays it out again at a narrower
width, down to 160 px, until it fits. It checks only the overall width,
never whether the labels still fit between the columns.

Labels are placed beside their node: on the right for a node left of the
middle, on the left otherwise (`x < width / 2`). Between the outer columns
nothing bounds a label to the gap to the next column, so as the layout
narrows a middle-column label runs over the next column's node and over
that column's labels.

## Reproduce

Mount this in an element 308 px wide (a 390 px phone's text column):

```
sankey-beta
Home screen card,Planned walk,48
Home screen card,Browsed trees,22
Shared link,Planned walk,18
Shared link,Browsed trees,12
Planned walk,Finished walk,52
Planned walk,Left early,14
Browsed trees,Planned walk,9
```

Expected: the labels stay readable (beside their node without crossing the
next column, wrapped or shortened, or the diagram keeps a minimum width).

Actual, measured from the drawn SVG's label and node boxes in Chromium:

| Host width | Overlaps                                                                                  |
| ---------- | ----------------------------------------------------------------------------------------- |
| 300 px     | "Browsed trees 34" over "Left early 14"; labels over the nodes of Planned walk, Browsed trees |
| 360 px     | "Browsed trees" and "Finished walk" over the Planned walk node                             |
| 400 px     | "Browsed trees" over the Planned walk node                                                 |
| 420 px up  | none                                                                                       |

The widths depend on the system font: with a wider sans such as Verdana or
DejaVu Sans (Linux), "Browsed trees" and "Finished walk" still cross the
Planned walk node at 420 px and "Browsed trees" at 440 px; 460 px up is clean.

At the default 600 px, and at a desktop column (about 490 px), the same
diagram is clean.

## Suggested fix

Either of:

- Stop the fit at the narrowest width where no label crosses the next
  column (the labels' measured widths are already known when they are
  placed), and let the SVG scale down from there with `max-width: 100%`, as
  other diagram types do when they can't shrink further.
- Or, while shrinking, place each middle-column label on the side with the
  wider gap, and shorten it with an ellipsis (the full name in a `<title>`)
  when it still doesn't fit.

A host can't pass a minimum width today: `maxWidth` is the only width
option `mount()` reads, and setting it disables the resize observer's
re-fit.
