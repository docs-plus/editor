import type { Node, ResolvedPos } from "@tiptap/pm/model";
import { Selection } from "@tiptap/pm/state";

/**
 * The first non-null `read` of the text blocks before the one holding
 * `$from`, nearest first, at most `limit` blocks back (a long run of empty
 * lines is not worth a longer walk), else null. Used where an empty block
 * takes its direction or script from the text before it (P2.13).
 */
export function readEarlier<T>(
  $from: ResolvedPos,
  read: (block: Node) => T | null,
  limit = 20,
): T | null {
  for (let $pos = $from; limit--; ) {
    const previous = Selection.findFrom(
      $pos.doc.resolve($pos.before()),
      -1,
      true,
    );
    if (!previous) return null;
    $pos = previous.$from;
    const value = read($pos.parent);
    if (value !== null) return value;
  }
  return null;
}
