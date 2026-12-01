/**
 * Every import string (IM1; onboarding §5.2): the report sheet, the pills,
 * the preflight, refusals and the single-file "imported before" sheet.
 */
import { describe, expect, test } from "bun:test";

import {
  alreadyImportedLines,
  cancelledLines,
  donePill,
  emptyReport,
  type ImportReport,
  needsReport,
  preflightLines,
  refusalLines,
  reportLines,
  reportText,
  trashedPill,
} from "@/lib/import/report";

function report(over: Partial<ImportReport>): ImportReport {
  return { ...emptyReport("Vault", 340), ...over };
}

const docs = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `d${i}`,
    path: `${i}.md`,
    title: `${i}`,
  }));

describe("the report sheet", () => {
  test("Done with notes, as the design writes it", () => {
    const r = report({
      imported: docs(336),
      noteLinks: 52,
      noteLinkExample: "[[Project]]",
      droppedProperties: 9,
      mergedDocuments: 12,
      skipped: [
        ...["a", "b", "c", "d"].map((n) => ({
          path: `${n}.pdf`,
          kind: "unsupported" as const,
          reason: "unsupported" as const,
          size: 1,
        })),
        {
          path: "huge.md",
          kind: "markdown",
          reason: "too_large",
          size: 14 * 1024 * 1024,
          limit: 5 * 1024 * 1024,
        },
      ],
    });
    expect(reportLines(r)).toEqual({
      title: "Imported 336 of 340 files into “Vault”.",
      changed: [
        "52 links between notes were kept as text, like [[Project]].",
        "9 properties other than title, tags and dates weren't imported.",
        "Folders deeper than 4 levels were merged into their parent folder (12 documents).",
      ],
      notImported: [
        "a.pdf: this file type isn't supported.",
        "b.pdf: this file type isn't supported.",
        "c.pdf: this file type isn't supported.",
        "d.pdf: this file type isn't supported.",
        "huge.md: too large to import (14 MB; the limit is 5 MB).",
      ],
    });
    expect(needsReport(r)).toBe(true);
    expect(reportText(r)).toContain("Not imported:\n• a.pdf");
  });

  test("more than 20 unsupported files are listed by kind", () => {
    const skipped = Array.from({ length: 21 }, (_, i) => ({
      path: `${i}.pdf`,
      kind: "unsupported" as const,
      reason: "unsupported" as const,
      size: 1,
    }));
    expect(reportLines(report({ skipped })).notImported).toEqual([
      "21 PDF files: this file type isn't supported.",
    ]);
  });

  test("one file that wasn't imported is the title", () => {
    const r = {
      ...emptyReport(null, 1),
      skipped: [
        {
          path: "report.pages",
          kind: "unsupported" as const,
          reason: "unsupported" as const,
          size: 1,
        },
      ],
    };
    expect(reportLines(r).title).toBe("“report.pages” wasn't imported.");
  });
});

describe("pills and sheets", () => {
  test("done pills", () => {
    expect(donePill(report({ imported: docs(340) }))).toBe(
      "Imported 340 documents into “Vault”.",
    );
    expect(
      donePill({
        ...emptyReport(null, 1),
        imported: [{ id: "x", path: "notes.md", title: "N" }],
      }),
    ).toBe("Imported “notes.md”. The original file isn't changed.");
    expect(needsReport(report({ imported: docs(3) }))).toBe(false);
    expect(needsReport(report({ imported: docs(3), removedLinks: 1 }))).toBe(
      false,
    );
  });

  test("cancelled and trashed", () => {
    const r = report({
      imported: docs(37),
      documents: 340,
      folderId: "f",
      cancelled: true,
    });
    expect(cancelledLines(r)).toEqual({
      title: "Import stopped.",
      message: "37 of 340 documents were imported into “Vault”.",
    });
    expect(trashedPill(r)).toBe("Moved “Vault” and 37 documents to Trash.");
  });

  test("preflight", () => {
    expect(
      preflightLines({
        label: "Vault",
        files: 340,
        documents: 312,
        images: 28,
        skipped: 4,
        skippedKinds: ["PDF"],
        duplicates: 12,
      }),
    ).toEqual({
      title: "Import 340 files from “Vault”?",
      message:
        "They'll go into a new folder, “Vault”. The original files aren't changed.",
      bullets: [
        "312 documents",
        "28 images used by them",
        "4 files will be skipped (PDF)",
      ],
      duplicates: "12 of these were imported before. Import them again",
      duplicatesNote:
        "Files changed since the last import come in as new documents. Your earlier copies aren't changed.",
    });
  });

  test("refusals and the imported-before sheet", () => {
    expect(
      refusalLines("Vault", {
        reason: "too_many_files",
        count: 14_200,
        max: 10_000,
      }),
    ).toEqual({
      title: "“Vault” is too large to import at once.",
      message:
        "It has 14,200 files; TinyDocy imports up to 10,000 at a time. Import its folders one by one.",
    });
    expect(
      refusalLines("Export.zip", { reason: "too_large", max: 2 * 1024 ** 3 })
        .message,
    ).toBe("It holds more than 2 GB.");
    expect(refusalLines("Downloads", { reason: "nothing" }).title).toBe(
      "Nothing in “Downloads” can be imported.",
    );
    const now = Date.UTC(2026, 10, 30, 12);
    expect(
      alreadyImportedLines(
        "notes.md",
        "Notes",
        Date.UTC(2026, 10, 12, 12),
        now,
      ),
    ).toEqual({
      title: "“notes.md” was imported before, as “Notes” on 12 Nov.",
      message: "Open it, or import the file again as a new document.",
    });
  });
});
