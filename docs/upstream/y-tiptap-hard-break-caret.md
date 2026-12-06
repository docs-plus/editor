# Upstream issue: a collaborator's hard break before your caret moves your next keystroke one place early

Ready to file against `@tiptap/y-tiptap` (seen on 3.3.1; the three files
involved are identical on `ueberdosis/tiptap` `main` as of 2026-12-04,
`packages/y-tiptap`). Not filed yet. TinyDocy carries the fix in its
y-tiptap patch (`patches/@tiptap%2Fy-tiptap@3.3.1.patch`,
`mapThroughEdit`, #470, #496); drop that hunk when a release fixes it
(`tests/unit/ci/tiptap-patches.test.ts` names its markers). A companion
report covers a collaborator's Enter or paste of paragraphs before the
caret, which the same mapping fixes across blocks (#523):
`docs/upstream/y-tiptap-block-split-caret.md`.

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
added, deleted or moved in its text:

1. Read the block before and after the change as tokens, one per
   position: a letter, or an inline node by its type.
2. Of all the ways to turn the old tokens into the new ones by adding and
   removing tokens, count only the cheapest: the fewest letters, and among
   those the fewest inline nodes (a letter weighs more than all the nodes
   together). The edits can be in as many places as the change has, so a
   collaborator's offline edits on both sides of the caret, arriving in
   one update, are followed too. Each cheapest edit puts the position at
   one offset in the new block.
3. Repeated letters (`aaaa`, `abab`) can let an edit slide along them, so
   several offsets can fit, and no client can tell which letter the
   collaborator typed or deleted there. Of the offsets that fit, take the
   first of:
   - the text's own reading (inline nodes left out): the position keeps
     its offset in the text when the text before it is unchanged, else
     moves with the text's length when the text after it is unchanged
     (Yjs's offset in the text first, while the item its relative position
     is anchored to survived and it is one of those two); there it keeps
     its side of the inline nodes, or Yjs's side where a node was added or
     deleted at that offset;
   - Yjs's offset, while its anchor survived;
   - the recovery's result;
   - Yjs's offset.

   When none fits, keep the edits between the longest common start and
   end of the tokens, and take the offset they give nearest the
   recovery's (else Yjs's).

   The anchor check matters because writing the block can re-create the
   letter: a node added or deleted next to it can split, merge or empty
   its `Y.XmlText`. Yjs then resolves to the other side of the node, one
   place off. The text's reading and the recovery come before Yjs's offset
   because inside a run of one letter Yjs's offset follows the
   collaborator's own diff (which puts typed letters at the end of the
   common prefix), not where they typed.
4. Do this only when the recovery finds no block, or finds the one Yjs
   resolved to. When it finds another block, nothing changes, so moved,
   split and retyped blocks keep upstream's handling.

Three properties keep the change small and its cost bounded:

- If the block is the same node, no remote change touched it. The function
  returns before doing any work, so the common case of remote edits
  elsewhere allocates nothing. A block with no inline nodes before or
  after the change returns after a walk over its children.
- Otherwise it builds the two token arrays and compares the inline nodes
  with their text offsets. The mapping runs only when they differ: a node
  was added or deleted, or text typed before a node moved it in the text.
- The blocks' longest common start and end are found once. Each
  comparison strips them without scanning them again, and fills a table
  only for the span between. A call makes up to about ten comparisons
  (the least cost, two per offset it checks, and the tables it picks
  from), and a range's two ends both map, so all of them share one budget
  of 65,536 cells (`MAX_EDIT_CELLS`, about 0.2 ms) per restored
  selection. Past it, the position goes to the recovery.

The recovery's own result is computed at most once and passed to
`isMisresolvedAfterStructuralChange` through an optional parameter.

`src/lib/utils/positions/restoreRelativeSelection.ts`:

```ts
const NODE = 0x10000

/** One token per position: a letter's code unit, or NODE plus a number per inline node type. */
const inlineTokens = (block: PModel.Node, types: Map<PModel.NodeType, number>) => {
  const tokens = new Int32Array(block.content.size)
  let pos = 0
  let leaves = true
  block.forEach(child => {
    if (child.isText) {
      for (let i = 0; i < child.text!.length; i++) tokens[pos + i] = child.text!.charCodeAt(i)
    } else if (child.nodeSize === 1) {
      let token = types.get(child.type)
      if (token === undefined) types.set(child.type, (token = NODE + types.size))
      tokens[pos] = token
    } else {
      leaves = false
    }
    pos += child.nodeSize
  })
  return leaves ? tokens : null
}

const hasInlineNodes = (block: PModel.Node) => {
  for (let i = 0; i < block.childCount; i++) if (!block.child(i).isText) return true
  return false
}

/** The same inline nodes at the same offsets in the text. */
const sameInlineNodes = (prev: Int32Array, next: Int32Array) => {
  let i = 0
  let j = 0
  for (;;) {
    while (i < prev.length && prev[i] < NODE) i++
    while (j < next.length && next[j] < NODE) j++
    if (i === prev.length || j === next.length) return i === prev.length && j === next.length
    if (prev[i] !== next[j] || i !== j) return false
    i++
    j++
  }
}

/** Table cells the comparisons for one restored selection fill at most, both ends together. */
const MAX_EDIT_CELLS = 1 << 16

type EditBudget = { cells: number }

/**
 * The least cost of turning prev[from, to) into each next[nextFrom, j) (or,
 * backward, into each next[j, nextTo)), indexed by j - nextFrom.
 */
const editCosts = (
  prev: Int32Array, from: number, to: number,
  next: Int32Array, nextFrom: number, nextTo: number,
  weight: number, backward: boolean,
) => {
  const cols = nextTo - nextFrom
  const cost = (token: number) => (token >= NODE ? 1 : weight)
  const at = (j: number) => next[backward ? nextTo - 1 - j : nextFrom + j]
  const row = new Float64Array(cols + 1)
  for (let j = 1; j <= cols; j++) row[j] = row[j - 1] + cost(at(j - 1))
  for (let i = 0; i < to - from; i++) {
    const token = prev[backward ? to - 1 - i : from + i]
    const removed = cost(token)
    let diagonal = row[0]
    row[0] += removed
    for (let j = 1; j <= cols; j++) {
      const above = row[j]
      row[j] = Math.min(above + removed, row[j - 1] + cost(at(j - 1)), token === at(j - 1) ? diagonal : Infinity)
      diagonal = above
    }
  }
  return backward ? row.reverse() : row
}

/** Two blocks' tokens to compare, their common start and end (found once), and the budget left. */
const editContext = (prev: Int32Array, next: Int32Array, budget: EditBudget) => {
  const n = prev.length
  const m = next.length
  let weight = 1 // a letter weighs more than all inline nodes together
  for (let i = 0; i < n; i++) if (prev[i] >= NODE) weight++
  for (let j = 0; j < m; j++) if (next[j] >= NODE) weight++
  let prefix = 0
  while (prefix < n && prefix < m && prev[prefix] === next[prefix]) prefix++
  let suffix = 0
  while (suffix < n - prefix && suffix < m - prefix && prev[n - 1 - suffix] === next[m - 1 - suffix]) suffix++
  return { prev, next, weight, prefix, suffix, budget }
}

type EditContext = ReturnType<typeof editContext>

/**
 * The least cost of turning prev[from, to) into next[nextFrom, nextTo),
 * taking its cells from the budget; Infinity once the budget is spent.
 * Inside the blocks' common start or end the tokens are known to match,
 * so the strips skip them without a scan.
 */
const editCost = (edit: EditContext, from: number, to: number, nextFrom: number, nextTo: number) => {
  const { prev, next, prefix } = edit
  const tail = prev.length - edit.suffix
  const shift = next.length - prev.length
  if (from === nextFrom && from < prefix) {
    const skip = Math.min(prefix, to, nextTo) - from
    from += skip
    nextFrom += skip
  }
  if (from >= tail && nextFrom - from === shift) {
    const skip = Math.min(to - from, nextTo - nextFrom)
    from += skip
    nextFrom += skip
  }
  while (from < to && nextFrom < nextTo && prev[from] === next[nextFrom]) { from++; nextFrom++ }
  if (to > tail && nextTo - to === shift) {
    const skip = Math.min(to - tail, to - from, nextTo - nextFrom)
    to -= skip
    nextTo -= skip
  }
  if (to === nextTo && to <= prefix) {
    const skip = Math.min(to - from, nextTo - nextFrom)
    to -= skip
    nextTo -= skip
  }
  while (from < to && nextFrom < nextTo && prev[to - 1] === next[nextTo - 1]) { to--; nextTo-- }
  const cells = (to - from + 1) * (nextTo - nextFrom + 1)
  if (cells > edit.budget.cells) {
    edit.budget.cells = -1
    return Infinity
  }
  edit.budget.cells -= cells
  return editCosts(prev, from, to, next, nextFrom, nextTo, edit.weight, false)[nextTo - nextFrom]
}

/** Letters shared from the start (or, back, the end), at most limit; inline nodes skipped. */
const commonLetters = (prev: Int32Array, next: Int32Array, limit: number, back: boolean) => {
  const step = back ? -1 : 1
  let i = back ? prev.length - 1 : 0
  let j = back ? next.length - 1 : 0
  let count = 0
  for (;;) {
    while (prev[i] >= NODE) i += step
    while (next[j] >= NODE) j += step
    if (count === limit || prev[i] === undefined || prev[i] !== next[j]) return count
    count++
    i += step
    j += step
  }
}

/** The positions just after the t-th letter, and after the inline nodes there. */
const afterLetters = (tokens: Int32Array, t: number) => {
  let first = 0
  for (let letters = 0; letters < t; first++) if (tokens[first] < NODE) letters++
  let last = first
  while (last < tokens.length && tokens[last] >= NODE) last++
  return [first, last] as const
}

/** The text's own reading (step 3's first item); -1 when the text changed on both sides. */
const textReading = (prev: Int32Array, next: Int32Array, at: number, y: number, kept: boolean) => {
  let letters = 0
  let t = 0
  for (let i = 0; i < prev.length; i++) if (prev[i] < NODE) { letters++; if (i < at) t++ }
  let nextLetters = 0
  let yt = 0
  for (let j = 0; j < next.length; j++) if (next[j] < NODE) { nextLetters++; if (j < y) yt++ }
  const min = Math.min(letters, nextLetters)
  const shift = nextLetters - letters
  const prefix = commonLetters(prev, next, min, false)
  const suffix = commonLetters(prev, next, min, true)
  const target =
    prefix === letters && shift === 0 ? t
    : kept && ((yt === t && t <= prefix) || (yt === t + shift && t >= letters - suffix)) ? yt
    : t <= Math.min(prefix, min - suffix) ? t
    : t >= letters - Math.min(suffix, min - prefix) ? t + shift
    : -1
  if (target < 0) return -1
  const [oldFirst, oldLast] = afterLetters(prev, t)
  const [first, last] = afterLetters(next, target)
  if (yt === target && last - first !== oldLast - oldFirst) return y
  return Math.min(first + at - oldFirst, last)
}

/** Where block offset `at` goes through the change (steps 2 and 3); -1 once the budget is spent. */
const mapThroughEdit = (
  prev: Int32Array, next: Int32Array, at: number,
  y: number, kept: boolean, recovered: number, budget: EditBudget,
) => {
  const n = prev.length
  const m = next.length
  const edit = editContext(prev, next, budget)
  const { prefix, suffix, weight } = edit
  const least = editCost(edit, 0, n, 0, m)
  if (least === Infinity) return -1
  const fits = (to: number) =>
    to >= 0 && to <= m && editCost(edit, 0, at, 0, to) + editCost(edit, at, n, to, m) === least
  const read = textReading(prev, next, at, y, kept)
  const fit =
    fits(read) ? read
    : kept && fits(y) ? y
    : fits(recovered) ? recovered
    : fits(y) ? y
    : -1
  if (budget.cells < 0) return -1
  if (fit >= 0) return fit
  if (at < prefix) return at
  if (at > n - suffix) return at + m - n
  const cells = (n - prefix - suffix + 2) * (m - prefix - suffix + 1)
  if (cells > budget.cells) {
    budget.cells = -1
    return -1
  }
  budget.cells -= cells
  const before = editCosts(prev, prefix, at, next, prefix, m - suffix, weight, false)
  const after = editCosts(prev, at, n - suffix, next, prefix, m - suffix, weight, true)
  const guess = (recovered >= 0 ? recovered : y) - prefix
  let found = 0
  for (let j = 1; j < before.length; j++) {
    const cost = before[j] + after[j]
    const best = before[found] + after[found]
    if (cost < best || (cost === best && Math.abs(j - guess) < Math.abs(found - guess))) found = j
  }
  return prefix + found
}

/**
 * Whether the item a relative position is anchored to survived the change:
 * the letter before the position, else the inline node after it, else the
 * first item ever in its text (or in its block, after a node at the block's
 * end).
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

const inlineNodesMoved = (newDoc: PModel.Node, oldDoc: PModel.Node, oldAbs: number, resolved: number) => {
  const $old = oldDoc.resolve(oldAbs)
  const $new = newDoc.resolve(resolved)
  if (
    $old.parent === $new.parent ||
    !$old.parent.isTextblock ||
    !$new.parent.isTextblock ||
    (!hasInlineNodes($old.parent) && !hasInlineNodes($new.parent))
  ) {
    return null
  }
  const types = new Map<PModel.NodeType, number>()
  const prev = inlineTokens($old.parent, types)
  const next = inlineTokens($new.parent, types)
  return prev === null || next === null || sameInlineNodes(prev, next) ? null : { $old, $new, prev, next }
}

const recoverSelectionEndpoint = (
  newDoc: PModel.Node,
  oldDoc: PModel.Node,
  oldAbs: number | null | undefined,
  resolved: number | null,
  kept: () => boolean,
  budget: EditBudget,
) => {
  if (oldAbs == null || oldAbs < 0 || oldAbs > oldDoc.content.size) {
    return resolved
  }
  let expected: number | null | undefined
  const moved = resolved === null ? null : inlineNodesMoved(newDoc, oldDoc, oldAbs, resolved)
  if (moved !== null) {
    expected = findAbsolutePositionAfterStructuralChange(oldDoc, newDoc, oldAbs)
    const $expected = expected === null ? null : newDoc.resolve(expected)
    if ($expected === null || $expected.start() === moved.$new.start()) {
      const offset = mapThroughEdit(
        moved.prev, moved.next, moved.$old.parentOffset,
        moved.$new.parentOffset, kept(), $expected === null ? -1 : $expected.parentOffset, budget,
      )
      if (offset >= 0) return moved.$new.start() + offset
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

`restoreRelativeSelection` passes each end's check and one budget for
both ends, and recovers a collapsed caret once (both ends come from the
same position):

```ts
const collapsed = relSel.absAnchor === relSel.absHead && anchor === head
const budget = { cells: MAX_EDIT_CELLS }
anchor = recoverSelectionEndpoint(tr.doc, oldDoc, relSel.absAnchor, anchor, () =>
  relativePositionKept(binding.doc, relSel.anchor), budget,
)
head = collapsed
  ? anchor
  : recoverSelectionEndpoint(tr.doc, oldDoc, relSel.absHead, head, () =>
      relativePositionKept(binding.doc, relSel.head), budget,
    )
```

`isMisresolvedAfterStructuralChange` takes the optional `knownExpected`
and uses it in place of its own `findAbsolutePositionAfterStructuralChange`
call when it is given.

Notes:

- When a node is inserted exactly at the caret, either side fits, and the
  text's reading keeps Yjs's side. That matches what happens when a
  collaborator types at the caret.
- Whatever the inputs, the result is the offset one of the cheapest edits
  gives (checked against the full table on random token pairs), so a
  caret never lands where no reading of the change puts it, except when a
  collaborator's change is not one of its cheapest readings (see Limits).
- The cost is a walk over the children of the caret's block whenever a
  remote change touched that block, including a collaborator typing in
  it; a block without inline nodes stops there. When the inline nodes
  changed or moved, it builds two token arrays, reads the text (a few
  passes over the tokens) and checks at most four offsets against the
  least edit cost, each comparison filling a table only for the changed
  span (one row for a typed letter), plus the existing
  `findAbsolutePositionAfterStructuralChange` call (made once now). A
  collapsed caret does this once, not once per end. The tables for one
  restored selection fill at most 65,536 cells together (about 0.2 ms;
  with a few letters and breaks, a caret still maps when a collaborator
  replaces up to about 120 characters around it, a range up to about
  100), so a large remote paste over the caret costs at most that before
  the recovery takes over. On a 5,000-character paragraph with 100 breaks,
  the mapping takes about 20 µs per remote keystroke typed before the
  caret. Applying that whole keystroke to the window takes 150–170 µs
  (135–140 µs typed after the caret), against 95–130 µs with a mapping
  that follows only one text edit; a paragraph without inline nodes costs
  the same as before (about 17 µs). On a 50,000-character paragraph with
  one break, the remaining linear passes over the tokens make a remote
  keystroke about twice as slow as without the mapping (330 µs against
  160 µs in our setup).
- We ran `main`'s `undo-selection`, `nested-selection` and
  `concurrent-block-start` tests against 3.3.1 under Bun with happy-dom.
  Some of them fail on 3.3.1 itself in that setup. The same tests pass and
  fail with and without this change.

## Limits

- **A collaborator who retypes a letter, or moves a node, around the
  caret.** When one change both adds and deletes the same letter next to
  the caret (two `a`s deleted after it and one typed before it), or
  deletes a break or chip and adds one back elsewhere, what they did is
  not one of the change's cheapest readings, and the caret follows one of
  those. For example, `aa@aaa` with the caret at 4, and one change that
  deletes the chip, the two `a`s after the caret and types an `a` at the
  start, gives `aa^aa` (`^` the caret) instead of `aaaa^`. Upstream's
  recovery (the old block offset) happens to get some of these right.
- **Repeated letters or nodes.** In `aaaa` an edit reads as before or
  after the caret alike (as does deleting one of two chips around a
  letter, or typing `w` next to a `w`), and no client can tell which one
  the collaborator changed. The caret takes the text's reading, then
  Yjs's (while its anchor survived), then the recovery's, so it can land
  on the reading the collaborator didn't make. For example, `aaaaaaaaaa` with the
  caret at 6, and one change that adds a break at 0 and deletes the `a`
  after the caret, gives `|aaaaa^aaaa` instead of `|aaaaaa^aaa`. 3.3.1
  gives the same.
- **A large change around the caret.** Once the comparisons for a
  selection would fill more than 65,536 table cells (`MAX_EDIT_CELLS`;
  about 120 characters replaced around a caret, 100 around a range), the
  position is left to the recovery, as upstream does.

## Downstream

TinyDocy (docs.plus) ships this as part of its `bun patch` of 3.3.1, with
two-editor unit tests that cover hard breaks and an inline atom node, the
caret before and after the node, deletes, several nodes, text edited in
the same change on one or both sides of the caret, ties in a run of one
letter, a range selection, nested blocks, a moved block, and the first
limit above. A 200-seed fuzz checks that the caret keeps its offset in
the text and its side of the nodes there. A judge fuzz runs one remote
change (0–2 nodes added or deleted, plus text added or deleted in up to
three places, some documents edited first so their Yjs texts are split
or emptied, carets and ranges) over the letters `a`, `ab`, `aab`, a space
and `quickbrown`, and checks each end against where the collaborator
really edited. A Playwright test covers two browser windows.

Over 5,000 seeds per alphabet, judged against where the collaborator
really edited (ProseMirror's mapping of their steps, either side of an
insert at the caret):

| Letters | Cases | 3.3.1 wrong | Patch wrong | Fixed | Worse | Worse, outside every reading of the edits |
|---|---:|---:|---:|---:|---:|---:|
| `a` | 5,000 | 2,911 | 1,516 | 1,470 | 75 | 7 |
| `ab` | 5,000 | 2,140 | 658 | 1,520 | 38 | 6 |
| `aab` | 5,000 | 2,196 | 694 | 1,545 | 43 | 4 |
| space | 5,000 | 2,843 | 1,519 | 1,399 | 75 | 12 |
| `quickbrown` | 5,000 | 2,167 | 240 | 1,937 | 10 | 0 |
| **Total** | **25,000** | **12,257** | **4,627** | **7,871** | **241** | **29** |

3.3.1's answer is outside every reading of the collaborator's edits in
8,598 cases; the patch's in 535. Most of the patch's remaining misses
are ties (in `aaaa`, which `a` was typed is unknowable), where it is
always one of the cheapest readings. Of the 427 selection ends in the
241 worse cases, 219 are such ties where 3.3.1's old offset happened to
pick the one the collaborator made, and 208 are the retyped letters and
moved nodes of the first limit. Against the version with one text edit
mapped (#493), 40 cases are worse: 36 retyped letters and 4 moved nodes.
