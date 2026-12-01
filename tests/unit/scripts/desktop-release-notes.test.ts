/**
 * `scripts/desktop-release-notes.ts` (test and release strategy §5.4): the
 * Desktop bullets it collects from CHANGELOG.md, the file it writes, and the
 * check that every bundled notes file parses (the What's New page fails the
 * desktop build on one that doesn't).
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseReleaseNotes } from "@/lib/whats-new/notes";
import {
  checkNotesDir,
  desktopLines,
  formatsLine,
  newDesktopLines,
  renderNotes,
} from "@/scripts/desktop-release-notes";

const OLD = `## [Unreleased]

### Find and replace

- **Find:** the engine.
- **Desktop:** Find and replace works in every document.
`;

const NEW = `## [Unreleased]

### Report a Problem

- **Desktop:** Help › Report a Problem… emails us, with no account
  needed.
- **Web:** nothing.
- **Desktop:** Help › What's New shows these notes.

${OLD.replace("## [Unreleased]\n\n", "")}`;

describe("collecting", () => {
  test("joins wrapped Desktop bullets and skips others", () => {
    expect(desktopLines(NEW)).toEqual([
      "Help › Report a Problem… emails us, with no account needed.",
      "Help › What's New shows these notes.",
      "Find and replace works in every document.",
    ]);
  });

  test("keeps only the bullets the last release didn't have", () => {
    expect(newDesktopLines(NEW, OLD)).toEqual([
      "Help › Report a Problem… emails us, with no account needed.",
      "Help › What's New shows these notes.",
    ]);
    expect(newDesktopLines(NEW, "")).toHaveLength(3);
  });
});

describe("writing", () => {
  test("the draft parses, with the beta channel and the format line", () => {
    const text = renderNotes({
      version: "0.2.0-beta.1",
      date: "2026-12-08",
      lines: newDesktopLines(NEW, OLD),
      formats: formatsLine(),
    });
    const result = parseReleaseNotes(text);
    if (!result.ok) throw new Error(result.problems.join("; "));
    expect(result.notes.channel).toBe("Beta");
    expect(result.notes.bullets).toHaveLength(2);
    expect(formatsLine()).toMatch(
      /^Library format \d+ · Document schema \d+ · Client schema \d+$/,
    );
  });
});

describe("checking", () => {
  test("every committed notes file parses and is named for its version", () => {
    expect(checkNotesDir()).toEqual({});
  });

  test("a bad file or a misnamed one is reported", () => {
    const dir = mkdtempSync(join(tmpdir(), "whats-new-"));
    writeFileSync(join(dir, "README.md"), "# anything");
    writeFileSync(join(dir, "1.0.0.md"), "# TinyDocy 1.0.0\n");
    writeFileSync(
      join(dir, "2.0.0.md"),
      renderNotes({
        version: "2.0.1",
        date: "2026-12-08",
        lines: ["One."],
        formats: formatsLine(),
      }),
    );
    const problems = checkNotesDir(dir);
    expect(Object.keys(problems).sort()).toEqual(["1.0.0.md", "2.0.0.md"]);
    expect(problems["2.0.0.md"]).toEqual(["the file must be named 2.0.1.md"]);
  });
});
