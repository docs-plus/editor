/**
 * `scripts/i18n/hardcoded.ts` (languages design §8.2, D30): interface text
 * outside `t()`, and the guard that keeps swept folders clean.
 */
import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  MIGRATED_PATHS,
  scanPaths,
  scanSource,
} from "@/scripts/i18n/hardcoded";

const ROOT = join(import.meta.dir, "..", "..", "..");
const texts = (source: string, file = "x.tsx") =>
  scanSource(file, source).map((finding) => `${finding.kind}:${finding.text}`);

describe("scanSource", () => {
  it("reports JSX text with a letter", () => {
    expect(texts("const a = <p>Saved <b>now</b> ×</p>;")).toEqual([
      "jsx-text:Saved",
      "jsx-text:now",
    ]);
  });

  it("reports interface attributes, both sides of a ternary and fallbacks", () => {
    expect(
      texts(
        `const a = <button aria-label="Close" title={open ? "Hide" : "Show"} placeholder={name ?? "Untitled"} className="Big" />;`,
      ),
    ).toEqual([
      "attribute:Close",
      "attribute:Hide",
      "attribute:Show",
      "attribute:Untitled",
    ]);
  });

  it("reports template text and skips comparison operands", () => {
    expect(
      texts(
        'const a = <i title={`Next match (${key})`} aria-label={kind === "x" ? label : "Other"} />;',
      ),
    ).toEqual(["attribute:Next match ( )", "attribute:Other"]);
  });

  it("reports interface fields and announce/toast calls", () => {
    expect(
      texts(
        `const x = { id: "a", label: "Bold", reason: "Read-only" }; announce("Copied"); toast.error("Failed");`,
        "x.ts",
      ),
    ).toEqual(["field:Bold", "field:Read-only", "call:Copied", "call:Failed"]);
  });

  it("skips t() calls, allowed names, symbols and i18n-ignore lines", () => {
    expect(
      texts(`
const a = <p aria-label={t("core.close", "Close")}>{t("core.saved", "Saved")}</p>;
const b = <span>TinyDocy</span>;
const b2 = actionLabel({ id: "x", label: "No highlight" });
const c = <span>⋯</span>;
// i18n-ignore: a code-language name
const d = { label: "JavaScript" };
const e = <span>{/* i18n-ignore: a name */}Docs</span>;
const f = 1;
const g = <span title="Shown" />;
`),
    ).toEqual(["attribute:Shown"]);
  });
});

describe("MIGRATED_PATHS", () => {
  it("names paths that exist", () => {
    for (const path of MIGRATED_PATHS)
      expect(existsSync(join(ROOT, path))).toBe(true);
  });

  it("are clean (else move the text into t() or mark it i18n-ignore)", () => {
    expect(scanPaths(ROOT, MIGRATED_PATHS)).toEqual([]);
  });
});
