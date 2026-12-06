# Upstream issue: a collaborator's hard break before your caret moves your next keystroke one place early

Ready to file against `@tiptap/y-tiptap` (seen on 3.3.1; the three files
involved are identical on `ueberdosis/tiptap` `main` as of 2026-12-04,
`packages/y-tiptap`). Not filed yet. TinyDocy carries the fix in its
y-tiptap patch (`patches/@tiptap%2Fy-tiptap@3.3.1.patch`,
`placeByTextOffset`, #470); drop that hunk when a release fixes it
(`tests/unit/ci/tiptap-patches.test.ts` names its marker).

---

**Title:** Remote inline node (hard break, mention) before the caret
restores the local caret one position early

## Summary

When a collaborator inserts an inline leaf node, such as a hard break or a
mention, earlier in the text block that holds your caret, your caret is
restored one position too early. The next character you type lands before
the last character it should follow.

Example: your caret is at the end of `quickbrown`, and a collaborator
inserts a hard break after `qu`. You type `!` and get `qu⏎ickbrow!n`
instead of `qu⏎ickbrown!`. Each inline node inserted before the caret
moves it one more place. Deleting an inline node before the caret can move
it one place late. For example, with the caret right after a leading
break, deleting the break puts the next keystroke after the first letter.

No concurrency is needed. The two editors can be fully synced before each
step.

## Reproduction

A plain ProseMirror setup with `prosemirror-schema-basic`, in the style of
`tests/integration/nested-selection.test.ts`:

```ts
import { expect, it } from 'vite-plus/test'
import * as Y from 'yjs'
import { TextSelection } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { createTestView } from '../utils/createTestView.js'
import { schema } from '../utils/testSchema.js'
import { syncDocuments } from '../utils/syncDocuments.js'

const shape = (view: EditorView) => {
  const parts: string[] = []
  view.state.doc.firstChild!.forEach(node => parts.push(node.isText ? node.text! : '|'))
  return parts.join('')
}

it.each([
  [2, 'qu|ickbrown!'],
  [9, 'quickbrow|n!'],
])('keeps the caret after a remote hard break at %i', (at, expected) => {
  const docs = [new Y.Doc(), new Y.Doc()]
  const [mine, theirs] = docs.map(doc => createTestView(doc))
  mine.dispatch(
    mine.state.tr.replaceWith(
      0,
      mine.state.doc.content.size,
      schema.node('paragraph', null, schema.text('quickbrown')),
    ),
  )
  syncDocuments(docs[0], docs[1])

  // My caret at the end of `quickbrown`.
  mine.dispatch(mine.state.tr.setSelection(TextSelection.create(mine.state.doc, 11)))
  // A collaborator adds a hard break at `at`.
  theirs.dispatch(theirs.state.tr.insert(1 + at, schema.nodes.hard_break.create()))
  syncDocuments(docs[0], docs[1])

  mine.dispatch(mine.state.tr.insertText('!'))
  // 3.3.1: 'qu|ickbrow!n' and 'quickbrow|!n'.
  expect(shape(mine)).toBe(expected)
})
```

The same happens with other inline leaf nodes (TinyDocy reproduces it
with an inline atom node as well as a hard break) and with a range
selection, whose ends move one place early, so the selected text changes.

## Root cause

`restoreRelativeSelection` resolves each end of the selection from its
Yjs relative position, then passes it to `recoverSelectionEndpoint`, which
replaces it when `isMisresolvedAfterStructuralChange` reports it as
misresolved (`src/lib/utils/positions/isMisresolvedAfterStructuralChange.ts`):

```ts
if ($old.parent.textContent !== $new.parent.textContent) return true
// …
const suspicious =
  $old.parentOffset !== $new.parentOffset || /* type, attrs */
if (bothAtStart || suspicious) {
  const expected = findAbsolutePositionAfterStructuralChange(oldDoc, newDoc, oldAbs)
  return expected !== null && expected !== resolvedAbs
}
```

An inline leaf node takes one position but adds nothing to `textContent`
(it has no `leafText`, as with Tiptap's `HardBreak` and `Mention`, or
`prosemirror-schema-basic`'s `hard_break`). After a remote break before the
caret:

- the block's `textContent` is unchanged, so the check moves on to the
  offset test;
- the caret's `parentOffset` is one higher (Yjs resolved it correctly), so
  the position is `suspicious`;
- `findAbsolutePositionAfterStructuralChange` finds the block by its text
  and `place`s the caret at the **old** `parentOffset`
  (`newBlockStart + 1 + Math.min($oldPos.parentOffset, newBlock.content.size)`).
  That is one position early, so it differs from the resolved position;
- the position is reported as misresolved, and the recovered position
  (one place early) replaces the correct one.

A second case comes from how the block is written. When the break lands
near the end of a text, the letters after the break can end up in a new
`Y.XmlText`. A caret anchored at the end of the old text then resolves to
the end of the letters left behind, which is before the break. The block
and its text are still right, but Yjs's offset is wrong too. Restoring by
`parentOffset` does not fix this. Restoring by the offset in the block's
text does.

A third case comes from text edited in the same remote change as the node,
as when a collaborator's offline edits arrive in one update. Take
`quick|brown` with the caret at 5, and one transaction that adds a break
at 2 and appends `XY`. The block's `textContent` changed, so the position
is misresolved. `findAbsolutePositionAfterStructuralChange` matches the
block by its text's prefix and places the caret at its old block offset,
which gives `qu|ic!kbrownXY`. When the text edit sits in the text the
break splits, Yjs can lose the caret's letter as well. For example, a break
at 9 plus `XY` at 3 with the caret at the end gives `qui!XYckbrow|n`.

## Proposed fix

Before the recovery, handle a position whose text block had inline nodes
added or deleted:

1. Map the position's offset in the block's **text** (inline nodes left
   out) through the block's text edit, if there is one. Find the edit from
   both ends, because repeated letters can put it anywhere between the two
   readings. Keep Yjs's offset when one reading agrees with it and the
   item its relative position is anchored to survived: the letter before
   the position, else the inline node after it, else the first item ever
   in its text (or its block, after a node at the block's end). Otherwise
   use the offset every reading agrees on. Otherwise leave the position to
   the recovery.

   The anchor check matters because writing the block can re-create the
   letter: a node added or deleted next to it can split, merge or empty
   its `Y.XmlText`. Yjs then resolves to the other side of the node, one
   place off, and that offset can match the wrong reading. In
   `aaaaaaaaaa` with the caret at 2, one change that adds a break at 3 and
   appends `a` would otherwise give `aaa|!aaaaaaaa` instead of
   `aa!a|aaaaaaaa`.
2. Place the position at that text offset. Unless a node was added or
   deleted at exactly that offset, keep it on the same side of the inline
   nodes there, which for hard breaks is the line it is on. Where one was,
   either side is acceptable, and Yjs's is kept.
3. Do this only when the recovery finds no block, or finds the one Yjs
   resolved to. When it finds another block, nothing changes, so moved,
   split and retyped blocks keep upstream's handling.

Two properties keep the change small:

- If the block is the same node, no remote change touched it. The function
  returns before doing any work, so the common case of remote edits
  elsewhere allocates nothing.
- Otherwise it makes two passes over the block's children and compares
  the inline nodes with their text offsets. The mapping runs only when
  they differ: a node was added or deleted, or text typed before a node
  moved it in the text. A block with no inline nodes before or after the
  change never gets past the compare.

The recovery's own result is computed at most once and passed to
`isMisresolvedAfterStructuralChange` through an optional parameter.

`src/lib/utils/positions/restoreRelativeSelection.ts`:

```ts
/**
 * A text block's text (text nodes only), its other inline nodes as text
 * offset and type, and the offset of block position `offset` in its text.
 */
const inlineLayout = (block: PModel.Node, offset: number) => {
  let pos = 0
  let text = ''
  let textOffset = 0
  const nodes: string[] = []
  block.forEach(child => {
    if (pos < offset) {
      textOffset = text.length + (child.isText ? Math.min(child.nodeSize, offset - pos) : 0)
    }
    if (child.isText) {
      text += child.text
    } else {
      nodes.push(`${text.length}:${child.type.name}`)
    }
    pos += child.nodeSize
  })
  return { text, textOffset, nodes: nodes.join(' ') }
}

/** The first and last block positions at `target` in a text block's text. */
const positionsAtTextOffset = (block: PModel.Node, target: number) => {
  let first = target === 0 ? 0 : -1
  let last = first
  let pos = 0
  let text = 0
  block.forEach(child => {
    if (child.isText) {
      if (text < target && target <= text + child.nodeSize) {
        first = last = pos + target - text
      }
      text += child.nodeSize
    }
    pos += child.nodeSize
    if (!child.isText && text === target && first !== -1) {
      last = pos
    }
  })
  return [first, last] as const
}

/**
 * The offset in the new text of offset `t` in the old text, given Yjs's
 * offset `y` (-1 when Yjs lost the position's letter). The texts differ by
 * at most one edit, found from either end: Yjs's offset when one placement
 * agrees with it, else the one every placement agrees on, else null.
 */
const mapTextOffset = (oldText: string, newText: string, t: number, y: number) => {
  if (oldText === newText) {
    return t
  }
  const min = Math.min(oldText.length, newText.length)
  const same = (i: number, j: number) => oldText.charCodeAt(i) === newText.charCodeAt(j)
  const fromEnd = (i: number) => same(oldText.length - 1 - i, newText.length - 1 - i)
  let prefix = 0
  while (prefix < min && same(prefix, prefix)) prefix++
  let suffixAfterPrefix = 0
  while (suffixAfterPrefix < min - prefix && fromEnd(suffixAfterPrefix)) suffixAfterPrefix++
  let suffix = 0
  while (suffix < min && fromEnd(suffix)) suffix++
  let prefixBeforeSuffix = 0
  while (prefixBeforeSuffix < min - suffix && same(prefixBeforeSuffix, prefixBeforeSuffix)) {
    prefixBeforeSuffix++
  }
  const shift = newText.length - oldText.length
  if ((y === t && t <= prefix) || (y === t + shift && t >= oldText.length - suffix)) {
    return y
  }
  if (t <= prefixBeforeSuffix) {
    return t
  }
  if (t >= oldText.length - suffixAfterPrefix) {
    return t + shift
  }
  return null
}

/**
 * Whether the item a relative position is anchored to survived the change,
 * so that Yjs's offset is exact: the letter before the position, else the
 * inline node after it, else the first item ever in its text (or in its
 * block, after a node at the block's end). A deleted node or first item
 * reads as lost although Yjs may still be right (see Limits).
 */
const relativePositionKept = (ydoc: Y.Doc, relPos: Y.RelativePosition) => {
  try {
    if (relPos.item !== null) {
      return !Y.getItem(ydoc.store, relPos.item).deleted
    }
    if (relPos.type === null) {
      return false
    }
    const text = Y.getItem(ydoc.store, relPos.type) as Y.Item
    const first = text.deleted ? null : (text.content as Y.ContentType).type._start
    return first !== null && !first.deleted
  } catch {
    return false
  }
}

/** The block's inline nodes changed or moved: its layouts and the mapped offset, else null. */
const inlineNodesMoved = (
  newDoc: PModel.Node,
  oldDoc: PModel.Node,
  oldAbs: number,
  resolved: number,
  kept: () => boolean,
) => {
  const $old = oldDoc.resolve(oldAbs)
  const $new = newDoc.resolve(resolved)
  if ($old.parent === $new.parent || !$old.parent.isTextblock || !$new.parent.isTextblock) {
    return null
  }
  const before = inlineLayout($old.parent, $old.parentOffset)
  const after = inlineLayout($new.parent, $new.parentOffset)
  if (before.nodes === after.nodes) {
    return null
  }
  const target = mapTextOffset(
    before.text,
    after.text,
    before.textOffset,
    kept() ? after.textOffset : -1,
  )
  return target === null ? null : { $old, $new, before, after, target }
}

/** The mapped text offset, on the same side of the inline nodes there. */
const placeByTextOffset = (
  { $old, $new, before, after, target }: NonNullable<ReturnType<typeof inlineNodesMoved>>,
  resolved: number,
) => {
  const [oldFirst, oldLast] = positionsAtTextOffset($old.parent, before.textOffset)
  const [first, last] = positionsAtTextOffset($new.parent, target)
  if (after.textOffset === target && last - first !== oldLast - oldFirst) {
    return resolved
  }
  return $new.start() + Math.min(first + $old.parentOffset - oldFirst, last)
}

const recoverSelectionEndpoint = (
  newDoc: PModel.Node,
  oldDoc: PModel.Node,
  oldAbs: number | null | undefined,
  resolved: number | null,
  kept: () => boolean,
) => {
  if (oldAbs == null || oldAbs < 0 || oldAbs > oldDoc.content.size) {
    return resolved
  }
  let expected: number | null | undefined
  const moved = resolved === null ? null : inlineNodesMoved(newDoc, oldDoc, oldAbs, resolved, kept)
  if (moved !== null) {
    expected = findAbsolutePositionAfterStructuralChange(oldDoc, newDoc, oldAbs)
    if (expected === null || newDoc.resolve(expected).start() === moved.$new.start()) {
      return placeByTextOffset(moved, resolved!)
    }
  }
  const misresolved =
    resolved === null ||
    (oldAbs > 1 && resolved <= 1) ||
    isMisresolvedAfterStructuralChange(oldDoc, newDoc, oldAbs, resolved, expected)
  if (!misresolved) {
    return resolved
  }
  const recovered =
    expected === undefined
      ? findAbsolutePositionAfterStructuralChange(oldDoc, newDoc, oldAbs)
      : expected
  return recovered !== null ? recovered : resolved
}
```

`restoreRelativeSelection` passes each end's check, and recovers a
collapsed caret once (both ends come from the same position):

```ts
const collapsed = relSel.absAnchor === relSel.absHead && anchor === head
anchor = recoverSelectionEndpoint(tr.doc, oldDoc, relSel.absAnchor, anchor, () =>
  relativePositionKept(binding.doc, relSel.anchor),
)
head = collapsed
  ? anchor
  : recoverSelectionEndpoint(tr.doc, oldDoc, relSel.absHead, head, () =>
      relativePositionKept(binding.doc, relSel.head),
    )
```

`isMisresolvedAfterStructuralChange` takes the optional `knownExpected`
and uses it in place of its own `findAbsolutePositionAfterStructuralChange`
call when it is given.

Notes:

- When a node is inserted exactly at the caret, the caret keeps its text
  offset, and Yjs decides which side of the new node it lands on. That
  matches what happens when a collaborator types at the caret.
- The cost is two passes over the children of the caret's block whenever
  a remote change touched that block, including a collaborator typing in
  it. When the inline nodes changed or moved, it adds a text compare, a
  Yjs item lookup and the existing
  `findAbsolutePositionAfterStructuralChange` call (made once now). A
  collapsed caret does this once, not once per end. On a 5,000-character
  paragraph with 100 breaks, with a collaborator typing before the caret,
  restoring a selection end takes 15–30 µs longer than on 3.3.1 (42–46 µs
  there); typing after the caret adds about 7 µs, and a paragraph without
  inline nodes nothing measurable.
- We ran `main`'s `undo-selection`, `nested-selection` and
  `concurrent-block-start` tests against 3.3.1 under Bun with happy-dom.
  Some of them fail on 3.3.1 itself in that setup. The same tests pass and
  fail with and without this change.

## Limits

These cases are left as upstream handles them:

- **Separate text edits on both sides of the caret in the same change as
  the node.** The caret falls inside the span between the edits, so no
  single edit explains it. It goes to the recovery, which can still be
  off. For example, a break at 2, `XY` at 0 and `Z` at 8, with the caret
  at 5, gives `XYqu|!ickbroZwn` (3.3.1 gives the same). Mapping through a
  real text diff would cover it. Tracked as docs-plus/editor#496.
- **Text added at the caret's own text offset on the far side of a node
  next to the caret, or text deleted between a node and the caret.** The
  text can't tell the two sides apart, so Yjs decides, as it does for a
  node added at the caret, while its anchor survived (see the next limit
  when it didn't).
- **An edit in a run of one letter, when Yjs lost the letter the caret
  follows.** In `aaaa` an edit reads as before or after the caret alike,
  and no client can tell which letter the collaborator changed. The
  position goes to the recovery, which restores the old block offset.
  With a node added before the caret, that can pick the reading the
  collaborator didn't make. For example, `aaaaaaaaaa` with the caret at 6,
  and one change that adds a break at 0 and deletes the `a` after the
  caret, gives `|aaaaa^aaaa` (`^` the caret) instead of `|aaaaaa^aaa`.
  3.3.1 gives the same. Where Yjs kept the letter, its offset breaks the
  tie. That follows the collaborator's Yjs diff, which can place the edit
  in another letter of the run than the one they typed at.
- **Cases now worse than 3.3.1.** A small share: in an independent fuzz
  of 25,000 single remote changes (five alphabets, some documents edited
  first, some range selections), the patch fixes 8,754 cases 3.3.1 gets
  wrong and breaks 122 it gets right, about 0.5%, 28 of them outside every
  reading of the change. The anchor check reads Yjs's position as lost
  where it is not, and the fallback is not always the recovery:
  - A caret just before an inline node is anchored to that node, so
    deleting the node reads as lost, although Yjs still resolves it right.
  - A caret at a text's start checks the text's first item ever: an old
    deleted letter, the letter after the caret deleted by the
    collaborator's write of the block, or a text emptied in place all read
    as lost.
  - With Yjs's offset ignored, an insert at exactly the caret's text
    offset always reads as after the caret (`t <= prefixBeforeSuffix`)
    instead of going to the recovery, blind to the nodes.

  Examples (one remote change; `^` the caret, 3.3.1 in brackets):
  `|ba|b`, caret 1, the second break deleted and `aa` typed at 0 gives
  `^aa|bab` (`aa|^bab`); `ba@|aabba`, caret 3, the break deleted and `ab`
  typed at 2 gives `ba^ab@aabba` (`baab@^aabba`); `|aaab|aa`, caret 1, the
  second break deleted and `ab` typed at 0 gives `^ab|aaabaa`
  (`ab|^aaabaa`). Telling "moved by the write" from "deleted" needs the
  caret's neighbouring item IDs taken when the selection is stored, or the
  transaction's delete set. Tracked as docs-plus/editor#496.

## Downstream

TinyDocy (docs.plus) ships this as part of its `bun patch` of 3.3.1, with
two-editor unit tests that cover hard breaks and an inline atom node, the
caret before and after the node, deletes, several nodes, text edited in
the same change, ties in a run of one letter, a range selection, nested
blocks, a moved block, and the three cases above as known limits. A
200-seed fuzz checks that the caret keeps its
offset in the text and its side of the nodes there. A second fuzz runs one
remote change (a node added or deleted, plus text added or deleted
anywhere) over the letters `a`, `ab` and `quickbrown`. Wherever the text
places the caret, that fuzz checks the caret against every reading of the
change. A Playwright test covers two browser windows.

At 3,000 seeds per alphabet, 3.3.1 misplaces the caret in about a third of
these cases. The patch fixes nearly all of them. That fuzz starts from
fresh documents and skips ties, and finds nothing worse than 3.3.1; the
wider fuzz above finds 122 of 25,000 (the last limit).
