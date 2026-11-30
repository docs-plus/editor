/**
 * P4.3 toolbar floor: in a live share, an action whose `minSchema` is above
 * the document's floor is off on every surface, with one reason; without a
 * floor (sandbox, local documents) nothing changes.
 */
import { afterEach, describe, expect, it } from "bun:test";

import type { Editor } from "@tiptap/core";

import { SchemaFloor } from "@/extensions/schema-floor/schema-floor";
import { availability, runAction } from "@/lib/editor-actions/registry";
import { ABOVE_FLOOR_REASON, type Action } from "@/lib/editor-actions/types";
import { computeContext } from "@/lib/editor-context/snapshot";

import {
  createTestEditor,
  DEFAULT_EXTENSIONS,
} from "../../helpers/create-test-editor";

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
});

let runs = 0;
const action = (minSchema?: number): Action =>
  ({
    id: "test.newMark",
    label: "New mark",
    group: "mark",
    contexts: "any",
    minSchema,
    enabled: () => true,
    run: () => {
      runs++;
      return true;
    },
  }) as unknown as Action;

function make(floor?: number) {
  editor = createTestEditor({
    content: {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Title" }],
        },
        { type: "paragraph", content: [{ type: "text", text: "Body" }] },
      ],
    },
    extensions:
      floor === undefined
        ? DEFAULT_EXTENSIONS
        : [...DEFAULT_EXTENSIONS, SchemaFloor.configure({ floor })],
  });
  return editor;
}

describe("schema floor gate (P4.3)", () => {
  it("disables an action above the floor, with one reason, and never runs it", () => {
    const e = make(3);
    expect(computeContext(e).schemaFloor).toBe(3);
    expect(availability(action(4), computeContext(e))).toEqual({
      reason: ABOVE_FLOOR_REASON,
    });
    runs = 0;
    expect(runAction(e, action(4))).toBe(false);
    expect(runs).toBe(0);
  });

  it("keeps actions at or below the floor, and actions with no minSchema", () => {
    const e = make(3);
    expect(availability(action(3), computeContext(e))).toBe(true);
    expect(availability(action(), computeContext(e))).toBe(true);
  });

  it("changes nothing where no floor is set (sandbox, local documents)", () => {
    const e = make();
    expect(computeContext(e).schemaFloor).toBeUndefined();
    expect(availability(action(99), computeContext(e))).toBe(true);
  });
});
