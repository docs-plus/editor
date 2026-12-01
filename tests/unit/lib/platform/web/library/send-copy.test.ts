import { afterEach, describe, expect, it } from "bun:test";

import * as Y from "yjs";

import { COMMENTS_ROOT } from "@/lib/comments/model";
import { jsonToYDoc } from "@/lib/headless/headless-schema";
import { IdbDocStore } from "@/lib/platform/web/library/idb-doc-store";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import { webStoresFromLibraryJson } from "@/lib/platform/web/library/library-json";
import {
  canShareFile,
  canShareText,
  folderImportAvailable,
  phoneExportDoneText,
  shareFile,
  shareText,
} from "@/lib/platform/web/library/phone-share";
import { htmlPage, prepareCopy } from "@/lib/platform/web/library/send-copy";
import { decodeTinydoc } from "@/lib/tinydoc/format";
import { createFakeBrowser } from "@/tests/helpers/fake-idb";
import {
  putWebStores,
  richLibraryJson,
} from "@/tests/helpers/library-json-fixture";

const libraries: LibraryDb[] = [];
afterEach(() => {
  for (const library of libraries.splice(0)) library.close();
});

async function setup() {
  const browser = createFakeBrowser();
  const library = await browser.open();
  libraries.push(library);
  await putWebStores(library, webStoresFromLibraryJson(richLibraryJson()));
  const ydoc = jsonToYDoc({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: "Q4 <plan>" }],
      },
      { type: "paragraph", content: [{ type: "text", text: "Ship it." }] },
    ],
  });
  // A comment thread rides in the same Y.Doc; a copy must leave it out.
  ydoc.getMap(COMMENTS_ROOT).set("t1", "secret remark");
  const docs = new IdbDocStore({ library });
  await docs.load("doc-1");
  await docs.append("doc-1", {
    origin: "local",
    update: Y.encodeStateAsUpdate(ydoc),
  });
  await docs.flush?.();
  return library;
}

describe("Send a copy (phones and tablets §3.5, M24)", () => {
  it("makes Markdown with front matter and its text", async () => {
    const library = await setup();
    const copy = await prepareCopy(library, "doc-1", "md", ["work"]);
    expect(copy?.file.name).toMatch(/\.md$/);
    expect(copy?.text).toContain("Ship it.");
    expect(copy?.text).toContain("work");
    expect(await copy?.file.text()).toBe(copy?.text ?? "");
  });

  it("makes a sanitised standalone HTML page", async () => {
    const library = await setup();
    const copy = await prepareCopy(library, "doc-1", "html", []);
    const html = (await copy?.file.text()) ?? "";
    expect(copy?.file.type).toBe("text/html");
    expect(html).toStartWith("<!doctype html>");
    expect(html).toContain("<title>Q4 &lt;plan&gt;</title>");
    // The body's markup is checked in a real browser (the mobile spec);
    // happy-dom's DOMPurify drops some block elements.
    expect(html).toContain("Ship it.</p>");
    expect(html).not.toContain("<script");
    expect(htmlPage('a"<b>', "")).toContain("<title>a&quot;&lt;b&gt;</title>");
  });

  it("makes a TinyDocy copy without comments, under a new lineage", async () => {
    const library = await setup();
    const copy = await prepareCopy(library, "doc-1", "tinydoc", []);
    if (!copy) throw new Error("no copy");
    const decoded = decodeTinydoc(
      new Uint8Array(await copy.file.arrayBuffer()),
    );
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.file.header.lineage).not.toBe("lineage-doc-1");
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, decoded.file.state);
    expect(ydoc.getMap(COMMENTS_ROOT).size).toBe(0);
    expect(ydoc.getXmlFragment("default").toString()).toContain("Ship it.");
  });

  it("returns null for a document with nothing stored", async () => {
    const library = await setup();
    expect(await prepareCopy(library, "missing", "md", [])).toBeNull();
  });
});

describe("the share sheet (PT-D7)", () => {
  const file = new File(["x"], "a.html", { type: "text/html" });

  it("offers Share… only where canShare says yes, and only for HTML", () => {
    const yes = { share: async () => {}, canShare: () => true };
    const no = { share: async () => {}, canShare: () => false };
    expect(canShareFile(yes, "html", file)).toBe(true);
    expect(canShareFile(no, "html", file)).toBe(false);
    // .md and .tinydoc aren't on the shareable list: download only.
    expect(canShareFile(yes, "md", file)).toBe(false);
    expect(canShareFile(yes, "tinydoc", file)).toBe(false);
    expect(canShareFile({}, "html", file)).toBe(false);
    expect(
      canShareFile(
        {
          share: async () => {},
          canShare: () => {
            throw new TypeError("bad");
          },
        },
        "html",
        file,
      ),
    ).toBe(false);
    expect(canShareText(yes)).toBe(true);
    expect(canShareText({})).toBe(false);
  });

  it("is silent on cancel and reports other failures", async () => {
    const abort = {
      share: async () => {
        throw new DOMException("closed", "AbortError");
      },
    };
    const broken = {
      share: async () => {
        throw new DOMException("no", "NotAllowedError");
      },
    };
    const shared: ShareData[] = [];
    const ok = {
      share: async (data: ShareData) => {
        shared.push(data);
      },
    };
    expect(await shareFile(abort, file, "A")).toBe("cancelled");
    expect(await shareFile(broken, file, "A")).toBe("failed");
    expect(await shareText(ok, "A", "# A")).toBe("shared");
    expect(shared).toEqual([{ title: "A", text: "# A" }]);
    expect(await shareText({}, "A", "x")).toBe("failed");
  });

  it("says where a phone's backup went", () => {
    expect(phoneExportDoneText("Exported 3 documents.", "ios")).toBe(
      "Backup downloaded. On iPhone, find it in Files › Downloads.",
    );
    expect(
      phoneExportDoneText(
        "Exported 1 document. 1 document open in another tab was exported from its last save.",
        "android",
      ),
    ).toBe(
      "Backup downloaded. 1 document open in another tab was exported from its last save.",
    );
    expect(phoneExportDoneText("Exported 3 documents.", null)).toBe(
      "Exported 3 documents.",
    );
  });

  it("hides folder import on iOS, iPadOS and Android", () => {
    expect(folderImportAvailable("ios")).toBe(false);
    expect(folderImportAvailable("ipados")).toBe(false);
    expect(folderImportAvailable("android")).toBe(false);
    expect(folderImportAvailable(null)).toBe(true);
  });
});
