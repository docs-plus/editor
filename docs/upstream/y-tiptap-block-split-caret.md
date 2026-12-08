# Upstream issue: a collaborator's Enter before your caret moves it to the end of the first half

Ready to file against `@tiptap/y-tiptap` (seen on 3.3.1). Not filed yet.
TinyDocy carries the fix in its y-tiptap patch
(`patches/@tiptap%2Fy-tiptap@3.3.1.patch`, `blockSplitOrJoined` and
`blocksAround`, #523). Drop that hunk when a release fixes it
(`tests/unit/ci/tiptap-patches.test.ts` names its markers). The fix reuses
the edit mapping of the companion report,
`docs/upstream/y-tiptap-hard-break-caret.md` (`mapThroughEdit`).

---

**Title:** A remote block split (Enter, a pasted paragraph) or join before
the caret restores the local caret in the wrong block

## Summary

Two editors are open on one document. In editor B, the caret is in the
middle of a paragraph. In editor A, in the same paragraph before B's
caret, the user presses Enter or pastes two paragraphs. B's caret should
stay before the same letter, which is now in the second paragraph.
Instead it jumps to the end of the first half. B's next keystroke lands
there.

Example: B's caret is after `quick` in `quickbrown`. A presses Enter after
`qu`. B types `!` and gets `qu!` / `ickbrown` instead of `qu` /
`ick!brown`. A paste of `X` / `Y` after `qu` gives `qu!X` / `Yickbrown`
instead of `quX` / `Yick!brown`.

A join has the same problem. If A presses Backspace at the start of B's
paragraph, B's caret is lost and goes to the end of the document:
`abcd` / `qui^ckbrown` (`^` B's caret) gives `abcdquickbrown` and then `!`
at the very end.

No concurrency is needed. The two editors can be fully synced before each
step. Hard breaks and mentions in the paragraph make no difference.

## Root cause

`updateYFragment` writes a split as an edit to one Yjs element and a new
element. For `quickbrown` → `qu` / `ickbrown`, both sides of the
equality check score 0, so the left element is updated in place: its text
loses `ickbrown`, and a new element holds a new Yjs text `ickbrown`. When
the paragraph has inline nodes, the right element can win instead, and
then the first half's letters move. Either way, one half's letters are
deleted and typed again in another Yjs text.

The local selection is restored from Yjs relative positions
(`restoreRelativeSelection`), which are anchored to the letter before the
caret (`assoc: -1`). If that letter moved, it was deleted. The position
resolves to the place where the deletion happened, which is the end of the
first half. Upstream's recovery then accepts that place:

- `isMisresolvedAfterStructuralChange` sees that the block's text changed.
- `findAbsolutePositionAfterStructuralChange` looks for the old block by
  its text and finds the first half (`quickbrown` starts with `qu`).
- It returns the old offset clamped to that block, which is the same end
  of the first half.

A join deletes the caret's whole element and adds its letters to the block
before. The relative position then resolves to `null`, or to a position
outside any text block. The recovery finds no block, and the selection
mapped through the full-document replace ends up at the end of the
document.

When the anchor letter stays in its Yjs text, Yjs already gets the answer
right. This happens when the split is after the caret or exactly at it.
The recovery can still undo that answer. For example, it pulls a caret
that Yjs correctly placed in the second half (when the right element was
updated) back to the end of the first half, because the first half is the
block whose text the old block starts with.

## Proposed fix

When the caret's text block changed and its neighbouring text blocks are
not the old ones (`blockSplitOrJoined`), or when the position was lost,
compare runs of blocks:

- the run of text blocks the change replaced around the caret's old block,
- the run of new text blocks around where Yjs put the position.

Each run ends at a text block that both documents hold. Those are the same
node objects, because `_typeChanged` reuses the cached ProseMirror node of
every Yjs type the change did not touch. A run also ends at a block
without text, or at the document's edge. Write each run as tokens, with
one extra token (`BLOCK_BREAK`) between blocks (`blocksAround`). Then map
the caret's offset from the old run into the new run through the edits
that add and remove the fewest letters, then the fewest inline nodes and
block boundaries (`mapThroughEdit`, from the companion report).

- An Enter adds one boundary.
- A paste of paragraphs adds letters with boundaries between them.
- A join removes a boundary.
- A deletion from one block into a later one removes the letters and the
  boundaries in between.

A lost position starts from the text block near its old position. If that
block is one both documents hold, it starts from the changed block next to
it. Upstream's recovery still wins when it finds the block outside the
run (a moved block).

Upstream's recovery matches a block by its text and that text's
occurrence, so with another paragraph holding the caret block's old text
(`quickbrown` / `middle` / `quickbrown`), it finds that paragraph once the
caret's block is split or joined, and the caret jumps there. It recurses
into the caret's list or quote the same way, so in a list `quickbrown` /
`middle` / `quickbrown` it finds the other item after a split or join
(#529). A moved block is
always a new node (its Yjs type is new), so a text block the recovery
finds outside the run that is the same node object in both documents (any
of the old document's other text blocks at any depth, looked up by
identity, since one update can add or remove blocks on both sides of it)
is only a duplicate. The check compares the text block itself, not its
top-level block: a split list item makes its list a new node too. That
match is dropped (`unchangedElsewhere`), and the edit mapping decides.
Walking the old document's text blocks (one `descendants` walk, which
skips text blocks' children but can't stop early) runs only when the
recovery found a block outside the run, after upstream's lookup already
read every block's text.

A remote keystroke in the caret's own block keeps its neighbours. It costs
four neighbour lookups and nothing more. A split or join reads both runs'
tokens once. It shares the selection's table budget (`MAX_EDIT_CELLS`) and
caps a run at 256 blocks and 2^20 tokens; past those limits, upstream's
recovery decides. A change that, once the runs' common start and end are
stripped, only adds or only removes tokens (a paste or a deletion of any
size) costs no table: its cost is the sum of those tokens.

A lost position is looked for at its old number in the new document. After
a large deletion before it, that can land far after the old block; the runs
from there stop at 256 blocks each, and upstream's recovery decides.

## Results

The judge fuzz in TinyDocy (`judgeBlocksCase` in
`tests/unit/lib/y-remote-caret-judge.test.ts`) sets up 2 or 3 paragraphs,
some with a break or chip, some edited first so their Yjs texts are split.
In a third of the documents, one paragraph's text is copied into another
paragraph. It places a caret or a range and makes one remote change. The change is a
split, a join, a paste of 2–3 paragraphs or a deletion into a later block,
sometimes two of these, plus up to two text edits. Each end of the
selection is judged against ProseMirror's mapping of the collaborator's
steps. At 2,000 seeds per alphabet:

| Letters | Cases | 3.3.1 wrong | Patch before wrong | After wrong | Fixed | Worse | Worse, outside every reading |
|---|---:|---:|---:|---:|---:|---:|---:|
| `a` | 2,000 | 924 | 919 | 558 | 393 | 32 | 16 |
| `ab` | 2,000 | 816 | 811 | 333 | 511 | 33 | 22 |
| `aab` | 2,000 | 811 | 803 | 334 | 492 | 23 | 9 |
| space | 2,000 | 955 | 951 | 572 | 404 | 25 | 15 |
| `quickbrown` | 2,000 | 805 | 785 | 151 | 648 | 14 | 11 |
| **Total** | **10,000** | **4,311** | **4,269** | **1,948** | **2,448** | **127** | **73** |

"Patch before" is TinyDocy's patch without this hunk. Fixed and Worse
compare against it. 3.3.1's answer is outside every reading of the change
in 3,408 cases, the earlier patch's in 3,356, and this hunk's in 666.
Measured before the duplicate check looked blocks up by identity (which
then fixed five more cases and made none worse): against 3.3.1 itself,
2,488 cases were fixed and 130 worse (76 of them outside every reading),
and of the 3,107 documents with a copied paragraph the earlier patch was
wrong in 1,339 and this hunk in 650 (816 without any duplicate check). The in-block judge (10,000 cases) is
unchanged: one case is fixed (a range end that Yjs lost) and none are
worse. The judge's blocks are top-level paragraphs, where a text block
and its top-level block are the same node, so #529's per-text-block
lookup gives the same answers there.

## Limits

- **A caret inside a deleted span.** When the collaborator deletes a span
  that holds the caret, across blocks, the caret belongs where the span
  was. Yjs's deletion point often says exactly that. To the edit mapping,
  every letter's place in the span costs the same, so it can pick another
  one.
- **Repeated letters.** As in the companion report, in `aaaa` an Enter
  or a deletion reads as before or after the caret alike. In some of
  those cases, Yjs's old answer was the one the collaborator made.
- **An Enter exactly at the caret** keeps the caret on whichever side Yjs
  put it, usually at the end of the first half. Either side is a reading
  of the change.
- **A paste at the start of the selection's block** that begins with
  that block's first letter reads as before or after that letter alike:
  with the caret after `a` in `abc`, a paste of `aX` / `Y` at the block's
  start gives `a!X` / `Yabc`, not `aX` / `Ya!bc`. Yjs's anchor letter
  survives, and Yjs's answer was the collaborator's, but the text's own
  reading (`textReading`) is tried first and wins the tie.
- **Two paragraphs with the same text** where y-tiptap's diff rewrote the
  caret's block into another block's text and kept the copy unchanged in
  the caret's place: the unchanged copy is dropped as a duplicate, so the
  edit mapping can pick the rewritten block (1 case in the 3,107 above).
- **A block present twice as the same node object** (a copy-drag inserts
  a slice that reuses the node) defeats the identity check, as it did
  #527's: by identity the copy is the caret's own old block, so a match
  there isn't dropped and the caret can jump to it. Not fixed here.
- **Cost.** In a 50,000-character paragraph, a split or join costs about
  0.3 ms more per remote change (two linear passes over both runs). A
  remote keystroke costs the same as before.

## Downstream

TinyDocy ships this in its `bun patch` of 3.3.1:

- Two-editor unit tests (`tests/unit/lib/y-remote-block-split-caret.test.ts`)
  cover Enter before, after and at the caret. They also cover breaks and
  chips on either side, a list item, a range selection, pastes of two and
  three paragraphs (and empty ones), Backspace and Delete joins, and a
  deletion across blocks. A split list item with another item, a nested
  item or an item of another list holding its text keeps the caret in
  its own item (#529), and so do a split quoted paragraph and a list
  item joined to the one before by a deletion across them.
- The judge fuzz above runs over five alphabets.
- A Playwright test covers two browser windows
  (`tests/e2e/remote-block-split-caret.spec.ts`).
