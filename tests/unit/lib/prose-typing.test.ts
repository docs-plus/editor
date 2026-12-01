/**
 * Phone keyboards (phones and tablets design §5.7, M19): the editor's typing
 * attributes, chosen once per build by `NEXT_PUBLIC_PROSE_AUTOCORRECT`.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import type * as DocumentEditorConfig from "@/components/document-editor/document-editor-config";
import type * as ProseTyping from "@/lib/prose-typing";

import { importFresh, resetModules } from "../../helpers/import-fresh";

afterEach(() => {
  delete process.env.NEXT_PUBLIC_PROSE_AUTOCORRECT;
  delete process.env.NEXT_PUBLIC_APP_TARGET;
  resetModules();
});

const load = (flag?: string, target?: string) => {
  if (flag !== undefined) process.env.NEXT_PUBLIC_PROSE_AUTOCORRECT = flag;
  if (target !== undefined) process.env.NEXT_PUBLIC_APP_TARGET = target;
  return importFresh<typeof ProseTyping>("@/lib/prose-typing");
};

describe("prose typing attributes", () => {
  it("keeps autocorrect and autocapitalize off by default", async () => {
    for (const flag of [undefined, "off", "", "yes"]) {
      const m = await load(flag);
      expect(m.PROSE_TYPING_ATTRIBUTES).toEqual({
        autocorrect: "off",
        autocapitalize: "off",
      });
      expect(m.CODE_TYPING_ATTRIBUTES).toBeNull();
      resetModules();
      delete process.env.NEXT_PUBLIC_PROSE_AUTOCORRECT;
    }
  });

  it("`on`: sentences and the browser's autocorrect; code opts out", async () => {
    const m = await load("on");
    expect(m.PROSE_TYPING_ATTRIBUTES).toEqual({ autocapitalize: "sentences" });
    expect(m.CODE_TYPING_ATTRIBUTES).toEqual({
      autocorrect: "off",
      autocapitalize: "off",
      spellcheck: "false",
    });
  });

  it("`caps`: sentences with autocorrect still off (the M18 fallback)", async () => {
    const m = await load("caps");
    expect(m.PROSE_TYPING_ATTRIBUTES).toEqual({
      autocorrect: "off",
      autocapitalize: "sentences",
    });
    expect(m.CODE_TYPING_ATTRIBUTES).not.toBeNull();
  });

  it("leaves the desktop build unchanged", async () => {
    const m = await load("on", "desktop");
    expect(m.PROSE_TYPING_ATTRIBUTES).toEqual({
      autocorrect: "off",
      autocapitalize: "off",
    });
    expect(m.CODE_TYPING_ATTRIBUTES).toBeNull();
  });
});

describe("code opt-outs in the editor", () => {
  const buildEditor = async (flag?: string) => {
    if (flag !== undefined) process.env.NEXT_PUBLIC_PROSE_AUTOCORRECT = flag;
    const { buildDocumentEditorExtensions } = await importFresh<
      typeof DocumentEditorConfig
    >("@/components/document-editor/document-editor-config");
    const extensions = buildDocumentEditorExtensions({
      documentId: "prose-typing-test",
      ydoc: new Y.Doc(),
      awareness: {} as Awareness,
      getProvider: () => null,
      canWrite: () => true,
      onFoldChange() {},
      onFilterChange() {},
      onTocUpdate() {},
    }).filter((ext) => !ext.name.startsWith("collaboration"));
    return new Editor({
      element: document.createElement("div"),
      extensions,
      content:
        "<h1>Title</h1><p>Prose with <code>inline</code></p><pre><code>block</code></pre>",
    });
  };

  it("marks code blocks and inline code when prose typing is on", async () => {
    const editor = await buildEditor("on");
    try {
      const pre = editor.view.dom.querySelector("pre");
      const code = editor.view.dom.querySelector("p code");
      for (const el of [pre, code]) {
        expect(el?.getAttribute("autocorrect")).toBe("off");
        expect(el?.getAttribute("autocapitalize")).toBe("off");
        expect(el?.getAttribute("spellcheck")).toBe("false");
      }
      // Prose carries nothing of its own: it inherits the root's.
      expect(
        editor.view.dom.querySelector("p")?.hasAttribute("autocorrect"),
      ).toBe(false);
    } finally {
      editor.destroy();
    }
  });

  it("adds nothing to code by default", async () => {
    const editor = await buildEditor();
    try {
      const pre = editor.view.dom.querySelector("pre");
      const code = editor.view.dom.querySelector("p code");
      expect(pre?.hasAttribute("spellcheck")).toBe(false);
      expect(code?.hasAttribute("autocorrect")).toBe(false);
    } finally {
      editor.destroy();
    }
  });
});
