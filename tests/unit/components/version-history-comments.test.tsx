/**
 * Version History's "Also bring back deleted comments (N)" (comments C8,
 * §11.10): shown only when the version has comments the document lacks
 * now, off by default, and passed to the restore only when ticked.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import * as Y from "yjs";

import { VersionHistoryDialog } from "@/components/desktop/version-history";
import type { DocVersion, DocVersions } from "@/lib/platform/doc-versions";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const TID = "T".repeat(22);
const author = { id: "A".repeat(22), n: "Ana", k: "#E57373" };

function versionState(withComment: boolean): Uint8Array {
  const doc = new Y.Doc();
  const heading = new Y.XmlElement("heading");
  heading.setAttribute("level", "1");
  heading.insert(0, [new Y.XmlText("Plan")]);
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText("then")]);
  doc.getXmlFragment("default").insert(0, [heading, paragraph]);
  if (withComment) {
    const map = doc.getMap("comments");
    map.set(`t:${TID}`, {
      v: 1,
      q: "then",
      c: Date.UTC(2026, 10, 20),
      au: author,
    });
    map.set(`m:${TID}:${TID}`, {
      au: author,
      b: "Deleted since",
      c: Date.UTC(2026, 10, 20),
    });
  }
  return Y.encodeStateAsUpdate(doc);
}

const version: DocVersion = {
  id: 1,
  createdAt: Date.UTC(2026, 10, 20),
  kind: "labelled",
  label: "Draft",
  sizeBytes: 10,
};

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

async function render(
  withComment: boolean,
  who: { myId?: string; manageAll?: boolean } = {},
  /** Who asks when Restore is pressed, if it changed since the preview. */
  later?: { myId?: string; manageAll?: boolean },
) {
  let asked = 0;
  const versions: DocVersions = {
    list: async () => [version],
    read: async () => versionState(withComment),
    save: async () => 1,
  };
  const restored: (Map<string, unknown> | null)[] = [];
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => {
    root?.render(
      createElement(VersionHistoryDialog, {
        versions,
        docId: "doc",
        title: "Plan",
        onClose: () => {},
        onRestore: (_v, _json, comments) => restored.push(comments),
        commentsNow: async () => {
          const now = asked++ > 0 && later ? later : who;
          return {
            comments: new Map(),
            myId: now.myId ?? author.id,
            manageAll: now.manageAll ?? false,
            live: false,
          };
        },
      }),
    );
  });
  for (let i = 0; i < 10; i++)
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
  return restored;
}

const option = () =>
  [...document.querySelectorAll("label")].find((label) =>
    label.textContent?.startsWith("Also bring back deleted comments"),
  );
const restoreButton = () =>
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Restore This Version",
  );

describe("Version History: bring back deleted comments", () => {
  it("offers the option with its count, off by default", async () => {
    const restored = await render(true);
    expect(option()?.textContent).toBe("Also bring back deleted comments (1)");
    await act(async () => restoreButton()?.click());
    expect(restored).toEqual([null]);
  });

  it("passes the missing comments when ticked", async () => {
    const restored = await render(true);
    await act(async () => option()?.querySelector("input")?.click());
    await act(async () => restoreButton()?.click());
    expect([...(restored[0]?.keys() ?? [])].sort()).toEqual(
      [`m:${TID}:${TID}`, `t:${TID}`].sort(),
    );
  });

  it("leaves out someone else's thread unless you manage all (§7.4)", async () => {
    await render(true, { myId: "Z".repeat(22) });
    expect(option()).toBeUndefined();
    expect(document.body.textContent).toContain(
      "1 deleted comment thread by others won't come back: only the sharer can restore others' comments.",
    );
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    await render(true, { myId: "Z".repeat(22), manageAll: true });
    expect(option()?.textContent).toBe("Also bring back deleted comments (1)");
  });

  it("plans again when Restore is pressed (#372 re-review)", async () => {
    // Allowed at preview (the sharer), not any more at Restore.
    const restored = await render(
      true,
      { myId: "Z".repeat(22), manageAll: true },
      { myId: "Z".repeat(22), manageAll: false },
    );
    await act(async () => option()?.querySelector("input")?.click());
    await act(async () => restoreButton()?.click());
    for (let i = 0; i < 5; i++)
      await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
    expect(restored[0]?.size ?? 0).toBe(0);
  });

  it("isn't offered when nothing is missing", async () => {
    await render(false);
    expect(option()).toBeUndefined();
  });
});
