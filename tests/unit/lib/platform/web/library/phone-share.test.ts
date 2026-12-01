import { describe, expect, it } from "bun:test";

import {
  canShareFile,
  canShareText,
  folderImportAvailable,
  phoneExportDoneText,
  shareFile,
  shareText,
} from "@/lib/platform/web/library/phone-share";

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
