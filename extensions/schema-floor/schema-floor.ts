/**
 * The schema floor of a live share (plan §6 "Schema floor for shares";
 * P4.3 toolbar floor, P4.6 skew). A share is edited by clients of
 * different builds, and its content must stay within the names the oldest
 * allowed client knows (`minDesktopSchema` from `/api/info`), so a
 * collaborator on an older build never meets a name it can't read and
 * never freezes. Three layers keep a newer client inside the floor:
 *
 * 1. the action registry disables actions whose `minSchema` is above it
 *    (it reads this extension's storage through `lib/schema-floor.ts`);
 * 2. a paste drops marks the floor doesn't know (`transformPasted`);
 * 3. any other local change that would add an unknown mark or node (a
 *    command, a shortcut, an input rule, a stored mark) is filtered out.
 *
 * Changes arriving from Yjs always pass: filtering them would split this
 * editor from the shared document. The server refuses names above the
 * floor in share documents anyway (`hocus-document-guard`). Passed by the
 * host as a host extension, so the editor chunk doesn't carry it.
 */
import { Extension } from "@tiptap/core";
import { isChangeOrigin } from "@tiptap/extension-collaboration";
import {
  Fragment,
  type Mark,
  type Node as PMNode,
  Slice,
} from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import {
  AddMarkStep,
  AddNodeMarkStep,
  ReplaceAroundStep,
  ReplaceStep,
} from "@tiptap/pm/transform";

import { SCHEMA_FLOOR_EXTENSION } from "@/lib/schema-floor";
import { isKnownAt } from "@/lib/schema-names";

export type SchemaFloorOptions = {
  /** The lowest client schema every collaborator of this document has. */
  floor: number;
};

const marksKnown = (marks: readonly Mark[], floor: number) =>
  marks.every((mark) => isKnownAt(mark.type.name, floor));

/** Whether every node and mark in `fragment` is known at `floor`. */
export function fragmentKnownAt(fragment: Fragment, floor: number): boolean {
  let known = true;
  fragment.descendants((node) => {
    if (!isKnownAt(node.type.name, floor) || !marksKnown(node.marks, floor))
      known = false;
    return known;
  });
  return known;
}

/** `fragment` without the marks `floor` doesn't know. */
export function withoutUnknownMarks(
  fragment: Fragment,
  floor: number,
): Fragment {
  const nodes: PMNode[] = [];
  fragment.forEach((node) => {
    const marks = node.marks.filter((mark) => isKnownAt(mark.type.name, floor));
    const next = node.isText
      ? node.mark(marks)
      : node.copy(withoutUnknownMarks(node.content, floor)).mark(marks);
    nodes.push(next);
  });
  return Fragment.from(nodes);
}

export const SchemaFloor = Extension.create<
  SchemaFloorOptions,
  SchemaFloorOptions
>({
  name: SCHEMA_FLOOR_EXTENSION,
  addOptions: () => ({ floor: Number.POSITIVE_INFINITY }),
  addStorage() {
    return { floor: this.options.floor };
  },
  addProseMirrorPlugins() {
    const { floor } = this.options;
    return [
      new Plugin({
        props: {
          transformPasted: (slice) =>
            new Slice(
              withoutUnknownMarks(slice.content, floor),
              slice.openStart,
              slice.openEnd,
            ),
        },
        filterTransaction(tr) {
          if (isChangeOrigin(tr)) return true;
          if (tr.storedMarksSet && !marksKnown(tr.storedMarks ?? [], floor))
            return false;
          return tr.steps.every((step) => {
            if (step instanceof AddMarkStep || step instanceof AddNodeMarkStep)
              return isKnownAt(step.mark.type.name, floor);
            if (
              step instanceof ReplaceStep ||
              step instanceof ReplaceAroundStep
            )
              return fragmentKnownAt(step.slice.content, floor);
            return true;
          });
        },
      }),
    ];
  },
});
