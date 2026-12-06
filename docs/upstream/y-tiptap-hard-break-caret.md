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

## Proposed fix

Before the recovery, keep a position whose text block kept its text while
only inline nodes were added or deleted in it. Keep its offset in the
block's **text**, not in the block, and keep it on the same side of any
inline nodes at that offset. This applies only when Yjs and the recovery
agree on the block. Then nothing changes for moved, split or retyped
blocks. In a block without inline nodes, the text offset and the block
offset are the same, so the result never changes there either.

`src/lib/utils/positions/restoreRelativeSelection.ts`:

```ts
/**
 * A text block's inline nodes other than text, as text offset and type,
 * and the offset of block position `offset` in the block's text. A hard
 * break or a mention takes a position but no text.
 */
const inlineLayout = (block: PModel.Node, offset: number) => {
  let pos = 0
  let text = 0
  let textOffset = 0
  const nodes: string[] = []
  block.forEach(child => {
    if (pos < offset) {
      textOffset = text + (child.isText ? Math.min(child.nodeSize, offset - pos) : 0)
    }
    if (child.isText) {
      text += child.nodeSize
    } else {
      nodes.push(`${text}:${child.type.name}`)
    }
    pos += child.nodeSize
  })
  return { textOffset, nodes: nodes.join(' ') }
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
 * A position whose text block kept its text while inline nodes were added
 * or deleted in it keeps its offset in that text, on the same side of the
 * inline nodes there. Applies only when Yjs and the recovery agree on the
 * block; null leaves the position to the recovery.
 */
const placeByTextOffset = (
  newDoc: PModel.Node,
  oldDoc: PModel.Node,
  oldAbs: number,
  resolved: number,
) => {
  const $old = oldDoc.resolve(oldAbs)
  const $new = newDoc.resolve(resolved)
  if (
    !$old.parent.isTextblock ||
    !$new.parent.isTextblock ||
    $old.parent.textContent !== $new.parent.textContent
  ) {
    return null
  }
  const before = inlineLayout($old.parent, $old.parentOffset)
  const after = inlineLayout($new.parent, $new.parentOffset)
  if (before.nodes === after.nodes) {
    return null
  }
  const expected = findAbsolutePositionAfterStructuralChange(oldDoc, newDoc, oldAbs)
  if (expected === null || newDoc.resolve(expected).start() !== $new.start()) {
    return null
  }
  if (after.textOffset === before.textOffset) {
    return resolved
  }
  const side = $old.parentOffset - positionsAtTextOffset($old.parent, before.textOffset)[0]
  const [first, last] = positionsAtTextOffset($new.parent, before.textOffset)
  return $new.start() + Math.min(first + side, last)
}

const recoverSelectionEndpoint = (/* … */) => {
  if (oldAbs == null || oldAbs < 0 || oldAbs > oldDoc.content.size) {
    return resolved
  }
  const byText = resolved === null ? null : placeByTextOffset(newDoc, oldDoc, oldAbs, resolved)
  if (byText !== null) {
    return byText
  }
  // … unchanged
}
```

Notes:

- When a node is inserted exactly at the caret, the caret keeps its text
  offset, and Yjs decides which side of the new node it lands on. That
  matches what happens when a collaborator types at the caret.
- The cost is one pass over the children of the caret's block, and the
  existing `findAbsolutePositionAfterStructuralChange` call, only when the
  block's inline nodes changed.
- We ran `main`'s `undo-selection`, `nested-selection` and
  `concurrent-block-start` tests against 3.3.1 under Bun with happy-dom.
  Some of them fail on 3.3.1 itself in that setup. The same tests pass and
  fail with and without this change.

## Downstream

TinyDocy (docs.plus) ships this as part of its `bun patch` of 3.3.1, with
two-editor unit tests that cover hard breaks and an inline atom node, the
caret before and after the node, deletes, several nodes, a range
selection, nested blocks, a moved block and a 200-seed fuzz. A Playwright
test covers two browser windows.
