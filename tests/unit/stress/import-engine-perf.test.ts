/**
 * The import engine at the onboarding design's size (§4.5: 1,000
 * Markdown files of about 5 KB with links, footnotes and highlights),
 * run by `bun run test:stress` and nightly, skipped by `bun run test`.
 * Conversion and encoding run in-thread here (the app runs them in the
 * import worker), so this measures the whole engine's work per file; it
 * logs the time and allows a margin for loaded runners. Images aren't in
 * it: the image pipeline needs a canvas (the Electron and Chromium suites
 * cover it), and the design names images as the dominant cost.
 */
import { expect, it } from "bun:test";

import { convertDocument } from "@/lib/import/convert-document";
import { encodeDraftJson } from "@/lib/import/encode-draft";
import {
  type CommitDocument,
  preflightImport,
  runImport,
} from "@/lib/import/engine";
import { IMPORT_LIMITS } from "@/lib/import/manifest";

/** Margin over the budget for shared CI runners and loaded laptops. */
const SLACK = Number(process.env.IMPORT_PERF_SLACK ?? 4);
/** §4.5's 60 s for 1,000 files on an M1 is mostly images; text is "a few seconds". */
const BUDGET_MS = 10_000;

function note(i: number): string {
  const paragraph = `Paragraph with **bold**, ==a highlight== and [[Note ${(i + 1) % 1000}]] plus a [link](https://example.com/${i}).`;
  return `---\ntitle: Note ${i}\ntags: [vault, n${i % 7}]\n---\n# Note ${i}\n\n${Array.from({ length: 50 }, () => paragraph).join("\n\n")}\n\nA footnote[^1].\n\n- [ ] task\n- [x] done\n\n[^1]: The note.\n`;
}

it("imports 1,000 notes of about 5 KB within budget", async () => {
  const enc = new TextEncoder();
  const files = Array.from({ length: 1000 }, (_, i) => enc.encode(note(i)));
  const source = {
    label: "Vault",
    entries: files.map((data, index) => ({
      index,
      path: `Folder ${index % 10}/Note ${index}.md`,
      size: data.byteLength,
      modifiedAt: null,
    })),
    read: async (index: number) => files[index].slice(),
  };
  const commits: CommitDocument[] = [];
  const target = {
    findImported: async () => [],
    folderNames: () => [],
    createFolder: async (name: string) => name,
    commit: async (doc: CommitDocument) => {
      commits.push(doc);
      return { outcome: "imported" as const, id: `d${commits.length}` };
    },
  };
  const start = performance.now();
  const preflight = await preflightImport(source, target, {
    limits: IMPORT_LIMITS.desktop,
    docx: false,
  });
  const scanned = performance.now() - start;
  const report = await runImport({
    source,
    target,
    converter: {
      convertDocument: async (name, bytes) => convertDocument(name, bytes),
      encodeDocument: async (json, title) => encodeDraftJson(json, title),
    },
    preflight,
    folderId: null,
    reimport: false,
  });
  const total = performance.now() - start;
  console.log(
    `import engine: 1,000 notes (${(files.reduce((s, f) => s + f.byteLength, 0) / 1024).toFixed(0)} KB) in ${total.toFixed(0)} ms (preflight ${scanned.toFixed(0)} ms, ${(total / 1000).toFixed(1)} ms a note)`,
  );
  expect(report.imported).toHaveLength(1000);
  expect(total).toBeLessThan(BUDGET_MS * SLACK);
}, 120_000);
