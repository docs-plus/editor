/**
 * P4.6: cross-client schema skew in one live share. A newer client (N+1:
 * it knows `textColor` and `fontSize`) and an older one (N: it doesn't)
 * edit one Y.Doc. With the share's floor at N, the newer client can't
 * write a mark the floor doesn't know, by any route (toolbar action,
 * command, stored mark, paste), so the older client never freezes. The
 * control in `text-style-safety.test.ts` shows the same pair, without a
 * floor, freezing N. Changes from Yjs always pass the floor.
 */
import { afterEach, describe, expect, it } from "bun:test";

import type { AnyExtension } from "@tiptap/core";
import type * as Y from "yjs";

import { SchemaFloor } from "@/extensions/schema-floor/schema-floor";
import { FontSize, TextColor } from "@/extensions/text-style-marks";
import { availability, runAction } from "@/lib/editor-actions/registry";
import { surfaceActions } from "@/lib/editor-actions/surface-actions";
import { ABOVE_FLOOR_REASON } from "@/lib/editor-actions/types";
import { computeContext } from "@/lib/editor-context/snapshot";
import { createSchemaGuard } from "@/lib/schema-guard";
import { SCHEMA_NAME_SINCE } from "@/lib/schema-names";
import {
  type CollabEditorFixture,
  createCollabEditor,
} from "@/tests/helpers/collab-editor";

/** The older build's schema: it knows neither new mark. */
const FLOOR = SCHEMA_NAME_SINCE.textColor - 1;

const fixtures: CollabEditorFixture[] = [];
afterEach(() => {
  for (const f of fixtures) f.destroy();
  fixtures.length = 0;
});
const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function client(server: Y.Doc | undefined, extensions: AnyExtension[]) {
  let guard: ReturnType<typeof createSchemaGuard> | undefined;
  const f = createCollabEditor({
    server,
    extensions,
    onInvalidContent: (error) => guard?.onInvalidContent(error),
  });
  fixtures.push(f);
  guard = createSchemaGuard(f.fragment, {
    repairDelayMs: () => 0,
    onRepairFailed() {},
  });
  guard.bind({ editor: f.editor, canWrite: () => true });
  return { f, guard };
}

const action = (id: string) => {
  const found = surfaceActions.find((a) => a.id === id);
  if (!found) throw new Error(`no action ${id}`);
  return found;
};

function pair() {
  const newer = client(undefined, [
    TextColor,
    FontSize,
    SchemaFloor.configure({ floor: FLOOR }),
  ]);
  const older = client(newer.f.server, []);
  return { newer, older };
}

const sharedXml = (f: CollabEditorFixture) =>
  f.server.getXmlFragment("default").toString();

describe("web N+1 and desktop N in one share (P4.6)", () => {
  it("the toolbar turns colour and size off above the floor", () => {
    const { newer } = pair();
    newer.f.editor.commands.setTextSelection({ from: 8, to: 13 });
    const ctx = computeContext(newer.f.editor);
    for (const id of [
      "color.text.apply",
      "size.increase",
      "size.decrease",
      "size.set",
    ]) {
      expect(availability(action(id), ctx)).toEqual({
        reason: ABOVE_FLOOR_REASON,
      });
    }
    expect(runAction(newer.f.editor, action("color.text.apply"), "red")).toBe(
      false,
    );
  });

  it("commands, stored marks and pastes can't write a mark the floor doesn't know; N never freezes", async () => {
    const { newer, older } = pair();
    const sentByOlder = older.f.outgoing.length;
    const blocks = () => newer.f.server.getXmlFragment("default").length;
    const before = blocks();

    // A command (as a shortcut or a plugin would run it).
    newer.f.editor
      .chain()
      .setTextSelection({ from: 8, to: 13 })
      .setTextColor("red")
      .setFontSize("lg")
      .run();
    // A stored mark, then typing.
    newer.f.editor.chain().setTextSelection(19).setTextColor("teal").run();
    newer.f.editor.commands.insertContent("!");
    // A paste carrying both marks keeps its text and drops the marks.
    newer.f.editor.commands.setTextSelection(20);
    newer.f.editor.view.pasteHTML(
      '<p><span data-text-color="red" data-font-size="lg">pasted</span></p>',
    );
    await settle();

    const xml = sharedXml(newer.f);
    expect(xml).not.toContain("textColor");
    expect(xml).not.toContain("fontSize");
    expect(xml).toContain("hello");
    expect(xml).toContain("!");
    expect(xml).toContain("pasted");

    expect(older.guard.getState()).toBe("ok");
    expect(older.f.binding()?.invalidContentError ?? null).toBeNull();
    expect(older.f.errors).toEqual([]);
    expect(older.f.editor.isEditable).toBe(true);
    expect(older.f.outgoing.length).toBe(sentByOlder);
    expect(blocks()).toBeGreaterThanOrEqual(before);
    expect(older.f.editor.getText()).toContain("pasted");
  });

  it("marks the floor knows still work both ways", async () => {
    const { newer, older } = pair();
    newer.f.editor
      .chain()
      .setTextSelection({ from: 8, to: 13 })
      .toggleBold()
      .run();
    await settle();
    expect(sharedXml(newer.f)).toContain("bold");
    expect(older.f.editor.getHTML()).toContain("<strong>hello</strong>");
    expect(older.guard.getState()).toBe("ok");
  });

  it("never filters a change from Yjs (the editor must not split from the document)", async () => {
    const { newer } = pair();
    newer.f.remote((frag) => {
      const text = (frag.get(1) as Y.XmlElement).get(0) as Y.XmlText;
      text.format(0, 5, { textColor: { color: "red" } });
    });
    await settle();
    expect(newer.f.editor.getHTML()).toContain('data-text-color="red"');
    expect(newer.guard.getState()).toBe("ok");
  });
});
