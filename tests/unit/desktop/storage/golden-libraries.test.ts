/**
 * Golden libraries (test strategy §1.9, Q11): every pull request opens a
 * committed library made at each `format_version` with this commit's
 * engine. Each one upgrades to the current format, keeps every document,
 * folder, tag, image and comment thread as the manifest records, leaves
 * no `docs` row without a `link_key`, and its exported `.tinydoc` still
 * reads as a `TINYDOC2` file with the same content.
 *
 * A new format needs its golden in the same pull request:
 * `bun scripts/fixtures/make-golden-library.ts --format <n>`.
 */
import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";

import * as Y from "yjs";

import { LIBRARY_FILE } from "@/desktop/storage/engine/library";
import { FORMAT_VERSION } from "@/desktop/storage/engine/schema";
import { collectAssetRefs } from "@/lib/assets/doc-asset-refs";
import { listThreads } from "@/lib/comments/list-threads";
import {
  decodeTinydoc,
  TINYDOC_MAGIC,
  TINYDOC_VERSION,
} from "@/lib/tinydoc/format";
import {
  GOLDEN_DOCS,
  GOLDEN_ROOT,
  type GoldenManifest,
  type GoldenSummary,
  openUpgraded,
  summarizeLibrary,
} from "@/scripts/fixtures/make-golden-library";

const root = join(process.cwd(), GOLDEN_ROOT);

/** The committed golden for `format` (one per format), or null. */
function goldenFor(format: number): string | null {
  if (!existsSync(root)) return null;
  const found = readdirSync(root).filter((name) =>
    name.startsWith(`${format}-`),
  );
  return found.length === 1 ? join(root, found[0] as string) : null;
}

const withoutFormat = ({ formatVersion: _, ...rest }: GoldenSummary) => rest;

/**
 * Goldens of a released format are frozen: every file, by path and bytes.
 * An unreleased format's golden may still be regenerated until a tag ships
 * it; then its folder is renamed after the release and pinned here.
 */
const FROZEN_SHA256: Record<string, string> = {
  "2-v0.3.0":
    "c8beafb53e7428cd9ab9ef0fd7d2304160c35c25eaaaa7076cedebdea810f663",
};

function folderSha256(dir: string): string {
  const files = readdirSync(dir, { recursive: true })
    .map(String)
    .filter((file) => statSync(join(dir, file)).isFile())
    .sort();
  const hash = new Bun.CryptoHasher("sha256");
  for (const file of files) {
    hash.update(`${file.split("\\").join("/")}\0`);
    hash.update(readFileSync(join(dir, file)));
  }
  return hash.digest("hex");
}

const FORMATS = Array.from({ length: FORMAT_VERSION }, (_, i) => i + 1);

describe("golden libraries", () => {
  it("a released format's golden is frozen, byte for byte", () => {
    for (const [name, sha] of Object.entries(FROZEN_SHA256)) {
      expect(existsSync(join(root, name)), name).toBe(true);
      expect(folderSha256(join(root, name)), name).toBe(sha);
    }
    // Every folder is named after its release, or unreleased.
    for (const name of readdirSync(root))
      expect(name).toMatch(/^\d+-(v\d+\.\d+\.\d+|unreleased)$/);
    // A released one must be pinned.
    for (const name of readdirSync(root).filter(
      (n) => !n.endsWith("-unreleased"),
    ))
      expect(Object.keys(FROZEN_SHA256)).toContain(name);
  });

  it("one golden exists for every format from 1 to FORMAT_VERSION", () => {
    const missing = FORMATS.filter((format) => goldenFor(format) === null);
    expect(
      missing.map(
        (format) =>
          `no golden library for format ${format}: run bun scripts/fixtures/make-golden-library.ts --format ${format}`,
      ),
    ).toEqual([]);
  });

  for (const format of FORMATS) {
    describe(`format ${format}`, () => {
      const dir = goldenFor(format);
      if (!dir) return;
      const manifest = JSON.parse(
        readFileSync(join(dir, "manifest.json"), "utf8"),
      ) as GoldenManifest;

      it("is stored at its own format, as written", () => {
        expect(manifest.format).toBe(format);
        const db = new Database(join(dir, "library", LIBRARY_FILE), {
          readonly: true,
        });
        try {
          expect(
            db
              .query("SELECT value FROM meta WHERE key = 'format_version'")
              .get(),
          ).toEqual({ value: String(format) });
        } finally {
          db.close();
        }
        expect(manifest.written.docs).toHaveLength(GOLDEN_DOCS);
      });

      it("upgrades to the current format with every document, folder, tag, image and thread kept", () => {
        const { library, dir: copy } = openUpgraded(join(dir, "library"));
        try {
          expect(library.status.formatVersion).toBe(FORMAT_VERSION);
          expect(library.status.readOnly).toBeNull();
          const summary = summarizeLibrary(library, copy);
          expect(withoutFormat(summary)).toEqual(
            withoutFormat(manifest.upgraded),
          );
          // Every asset ref still has its bytes.
          const refs = summary.docs.flatMap((doc) =>
            doc.images.filter((kind) => kind === "asset"),
          );
          expect(summary.assets).toHaveLength(refs.length);
          const db = new Database(join(copy, LIBRARY_FILE), { readonly: true });
          try {
            expect(
              db
                .query(
                  "SELECT COUNT(*) AS n FROM docs WHERE link_key IS NULL OR link_key = ''",
                )
                .get(),
            ).toEqual({ n: 0 });
          } finally {
            db.close();
          }
        } finally {
          library.shutdown();
          rmSync(copy, { recursive: true, force: true });
        }
      });

      it("its .tinydoc reads as TINYDOC2 with the same content and thread", () => {
        const bytes = new Uint8Array(readFileSync(join(dir, "doc.tinydoc")));
        expect(new TextDecoder().decode(bytes.subarray(0, 8))).toBe(
          TINYDOC_MAGIC,
        );
        const decoded = decodeTinydoc(bytes);
        if (!decoded.ok) throw new Error(decoded.error);
        expect(decoded.file.header.enc).toBeNull();
        expect(decoded.file.header.minReader).toBeLessThanOrEqual(
          TINYDOC_VERSION,
        );
        const doc = new Y.Doc();
        Y.applyUpdate(doc, decoded.file.state);
        const sha = new Bun.CryptoHasher("sha256")
          .update(JSON.stringify(doc.getXmlFragment("default").toJSON()))
          .digest("hex");
        expect(sha).toBe(manifest.tinydoc.contentSha256);
        expect(listThreads(doc).threads).toHaveLength(1);
        expect(collectAssetRefs(doc)).toEqual([]);
        doc.destroy();
      });
    });
  }
});
