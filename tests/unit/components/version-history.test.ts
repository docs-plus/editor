/**
 * Version history's words and decoding (P4.8): a version's name, when it
 * was saved, the pill after a restore, and a stored state as the editor's
 * JSON; and the Updated marker's rule.
 */
import { describe, expect, test } from "bun:test";

import * as Y from "yjs";

import {
  restoredVersionMessage,
  VERSION_COPY,
  versionJSON,
  versionName,
  versionWhen,
} from "@/components/desktop/version-history";
import { buildTreeRows } from "@/lib/library/tree-rows";
import { isUpdated } from "@/lib/library/updated";
import type { DocVersion } from "@/lib/platform/doc-versions";

const at = new Date(2026, 10, 30, 14, 5).getTime();
const version = (over: Partial<DocVersion> = {}): DocVersion => ({
  id: 1,
  createdAt: at,
  kind: "auto",
  label: null,
  sizeBytes: 10,
  ...over,
});

describe("version words", () => {
  test("names: the writer's, else what TinyDocy saved it for", () => {
    expect(versionName(version({ kind: "labelled", label: "Draft" }))).toBe(
      "Draft",
    );
    expect(versionName(version())).toBe(VERSION_COPY.auto);
    expect(versionName(version({ kind: "pre_wipe" }))).toBe(
      VERSION_COPY.preWipe,
    );
  });

  test("when: the day word, then the time", () => {
    const today = new Date(2026, 10, 30, 18, 0);
    expect(versionWhen(at, today)).toMatch(/^Today, .*05/);
    expect(versionWhen(at, new Date(2026, 11, 1, 9))).toMatch(/^Yesterday, /);
  });

  test("the pill names the version", () => {
    expect(
      restoredVersionMessage(
        "Q4",
        version({ kind: "labelled", label: "Draft" }),
      ),
    ).toBe("Restored “\u2068Q4\u2069” to “\u2068Draft\u2069”.");
    expect(restoredVersionMessage("", version())).toMatch(
      /^Restored “\u2068Untitled\u2069” to the version from .+\.$/,
    );
    // A right-to-left name stays inside its isolate.
    expect(
      restoredVersionMessage("خطة", version({ kind: "labelled", label: "v2" })),
    ).toBe("Restored “\u2068خطة\u2069” to “\u2068v2\u2069”.");
  });

  test("a stored state decodes to the editor's JSON", () => {
    const doc = new Y.Doc();
    const heading = new Y.XmlElement("heading");
    heading.setAttribute("level", "1");
    heading.insert(0, [new Y.XmlText("Plan")]);
    doc.getXmlFragment("default").insert(0, [heading]);
    const json = versionJSON(Y.encodeStateAsUpdate(doc));
    expect(json.type).toBe("doc");
    expect(JSON.stringify(json)).toContain("Plan");
  });
});

describe("the Updated marker", () => {
  const entry = (over: object) => ({
    id: "d",
    title: "Doc",
    createdAt: 0,
    ...over,
  });

  test("shows while someone else's change is newer than your last open", () => {
    expect(isUpdated(entry({}))).toBe(false);
    expect(isUpdated(entry({ remoteChangedAt: 5 }))).toBe(true);
    expect(isUpdated(entry({ remoteChangedAt: 5, openedAt: 4 }))).toBe(true);
    expect(isUpdated(entry({ remoteChangedAt: 5, openedAt: 6 }))).toBe(false);
    // Never on the document this window shows.
    expect(isUpdated(entry({ remoteChangedAt: 5 }), "d")).toBe(false);
    expect(isUpdated(entry({ remoteChangedAt: 5 }), "other")).toBe(true);
  });

  test("tree rows carry it for documents", () => {
    const rows = buildTreeRows(
      {
        ready: true,
        items: [
          entry({ id: "a", remoteChangedAt: 5 }),
          entry({ id: "b", remoteChangedAt: 5, openedAt: 9 }),
        ],
        folders: [],
      } as never,
      new Set(),
    );
    expect(rows.map((row) => [row.id, row.updated ?? false])).toEqual([
      ["a", true],
      ["b", false],
    ]);
  });
});
