import { afterEach, describe, expect, it } from "bun:test";

import type { Editor } from "@tiptap/core";

import { computeContext } from "@/lib/editor-context/snapshot";
import { REVEAL_LINKED_FROM } from "@/lib/links/linked-from-events";
import { createTestEditor } from "@/tests/helpers/create-test-editor";
import { importFresh, resetModules } from "@/tests/helpers/import-fresh";

/**
 * Links to This Document (search-linking §5, LK4): offered in library
 * hosts (the desktop build here), unavailable until the Linked from
 * section is on the page, and it asks the section to reveal itself.
 */
type Actions = typeof import("@/lib/editor-actions/document-actions");

let editor: Editor | undefined;
afterEach(() => {
  editor?.destroy();
  editor = undefined;
  document.getElementById("linked-from")?.remove();
  delete process.env.NEXT_PUBLIC_APP_TARGET;
  resetModules();
});

async function desktopAction() {
  process.env.NEXT_PUBLIC_APP_TARGET = "desktop";
  await importFresh("@/lib/editor-actions/document-actions-body");
  const { documentActions } = (await import(
    "@/lib/editor-actions/document-actions"
  )) as Actions;
  const action = documentActions.find(
    (stub) => stub.id === "document.linksToThis",
  );
  if (!action) throw new Error("no action");
  editor = createTestEditor({});
  return { action, ctx: computeContext(editor) };
}

describe("document.linksToThis", () => {
  it("is offered in the desktop build, with an icon and a label", async () => {
    const { action, ctx } = await desktopAction();
    expect(action.label).toBe("Links to This Document");
    expect(action.offered?.(ctx)).toBe(true);
    expect(action.icon).toBeDefined();
    expect(action.mutates).toBe(false);
  });

  it("is unavailable, with a reason, while nothing links here", async () => {
    const { action, ctx } = await desktopAction();
    expect(action.enabled(ctx)).toEqual({
      reason: "No other document links here.",
    });
  });

  it("asks the section to reveal itself", async () => {
    const { action, ctx } = await desktopAction();
    const section = document.createElement("section");
    section.id = "linked-from";
    document.body.append(section);
    expect(action.enabled(ctx)).toBe(true);
    const revealed = new Promise<void>((resolve) =>
      window.addEventListener(REVEAL_LINKED_FROM, () => resolve(), {
        once: true,
      }),
    );
    expect(action.run(editor as Editor, undefined)).toBe(true);
    await revealed;
  });
});
