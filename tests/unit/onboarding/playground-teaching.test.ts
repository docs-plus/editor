/**
 * OB1: the teaching Playground (onboarding design §1.3). Fixed, offline,
 * schema-valid, with the platform's key glyphs and the web's own lines.
 */
import { describe, expect, test } from "bun:test";

import type { JSONContent } from "@tiptap/core";

import {
  buildTeachingPlayground,
  keyGlyphs,
  PLAYGROUND_IMAGE_URL,
  PLAYGROUND_TITLE,
  TEACHING_DIAGRAM,
  TEACHING_HEADINGS,
} from "@/components/document-editor/playground-teaching";
import { proseMirrorFromJSON } from "@/lib/headless/headless-schema";

function walk(node: JSONContent, visit: (node: JSONContent) => void): void {
  visit(node);
  for (const child of node.content ?? []) walk(child, visit);
}

function textOf(node: JSONContent): string {
  let out = "";
  walk(node, (n) => {
    if (n.type === "text") out += n.text;
  });
  return out;
}

function paragraphs(doc: JSONContent): string[] {
  return (doc.content ?? [])
    .filter((node) => node.type === "paragraph")
    .map(textOf);
}

const mac = buildTeachingPlayground({ platform: "darwin", target: "desktop" });
const win = buildTeachingPlayground({ platform: "win32", target: "desktop" });
const web = buildTeachingPlayground({ platform: "darwin", target: "web" });

describe("buildTeachingPlayground", () => {
  test("fits the editor schema, title first", () => {
    for (const doc of [mac, win, web]) {
      expect(() => proseMirrorFromJSON(doc)).not.toThrow();
      const [title] = doc.content ?? [];
      expect(title?.type).toBe("heading");
      expect(title?.attrs?.level).toBe(1);
      expect(textOf(title as JSONContent)).toBe(PLAYGROUND_TITLE);
    }
  });

  test("the nine sections of §1.3, in order, each ending with a Try it line", () => {
    const content = mac.content ?? [];
    const sections = content.filter(
      (node) => node.type === "heading" && node.attrs?.level === 2,
    );
    expect(sections.map(textOf)).toEqual(Object.values(TEACHING_HEADINGS));
    // The paragraph right before each H2 (and the last block) is a Try it line.
    const tryIts = paragraphs(mac).filter((p) => p.startsWith("Try it: "));
    expect(tryIts).toHaveLength(sections.length + 1);
    expect(textOf(content.at(-1) as JSONContent)).toStartWith("Try it: ");
  });

  test("is the same every time, heading ids included (Reset restores it exactly)", () => {
    expect(
      buildTeachingPlayground({ platform: "darwin", target: "desktop" }),
    ).toEqual(mac);
    const ids = new Set<string>();
    walk(mac, (node) => {
      if (node.type === "heading") {
        expect(node.attrs?.id).toBe(node.attrs?.["data-toc-id"]);
        ids.add(node.attrs?.id);
      }
    });
    expect(ids.size).toBe(10);
  });

  test("makes no network request: no remote URL anywhere, one bundled image", () => {
    const images: string[] = [];
    walk(mac, (node) => {
      if (node.type === "image") images.push(node.attrs?.src);
      for (const mark of node.marks ?? [])
        expect(mark.type).not.toBe("hyperlink");
    });
    expect(images).toEqual([PLAYGROUND_IMAGE_URL]);
    expect(JSON.stringify(mac)).not.toMatch(/https?:\/\//);
  });

  test("takes the stored image's src and keeps its alt text", () => {
    const doc = buildTeachingPlayground({
      platform: "darwin",
      target: "desktop",
      imageSrc: "asset:sha256-abc",
    });
    let image: JSONContent | undefined;
    walk(doc, (node) => {
      if (node.type === "image") image = node;
    });
    expect(image?.attrs?.src).toBe("asset:sha256-abc");
    expect(image?.attrs?.alt).toBeTruthy();
  });

  test("the diagram has the Draft node the Try it line names", () => {
    let source = "";
    walk(mac, (node) => {
      if (node.type === "codeBlock" && node.attrs?.language === "mermaid")
        source = textOf(node);
    });
    expect(source).toBe(TEACHING_DIAGRAM);
    expect(source).toContain("Draft");
  });

  test("key glyphs follow the platform: ⌘ on macOS, Ctrl elsewhere", () => {
    const macText = paragraphs(mac).join("\n");
    const winText = paragraphs(win).join("\n");
    expect(macText).toContain("Press ⌘+ twice, then ⌘0.");
    expect(macText).toContain("Press ⌘/ to see every shortcut.");
    expect(winText).toContain("Press Ctrl++ twice, then Ctrl+0.");
    expect(winText).toContain("Press Ctrl+/ to see every shortcut.");
    expect(winText).not.toContain("⌘");
    expect(keyGlyphs(["Mod", "Shift", "/"], "linux")).toBe("Ctrl+Shift+/");
    expect(keyGlyphs(["Mod", "Shift", "/"], "darwin")).toBe("⌘⇧/");
  });

  test("the desktop and web lines of §1.3", () => {
    const desktop = paragraphs(mac);
    expect(desktop).toContain(
      "Try it: Click the title and rename this document. Nothing here can break; Reset Playground in the Document menu puts it back.",
    );
    // New from Template joins this line with templates (TM1).
    expect(desktop).toContain("Try it: Open the File menu and look at Import.");
    const lines = paragraphs(web);
    expect(lines).toContain(
      "Try it: Click the title and rename this document. This is a practice copy: close this tab to start fresh.",
    );
    expect(lines).toContain("Try it: Open ⋯ › Page… and pick Wide.");
    expect(lines).toContain("Try it: Open ⋯ and look at Import.");
  });

  test("says document, never note (UX §9; the template's name aside)", () => {
    for (const doc of [mac, web]) {
      const all = textOf(doc).replaceAll("meeting notes", "");
      expect(all).not.toMatch(/\bnotes?\b/i);
    }
  });
});
