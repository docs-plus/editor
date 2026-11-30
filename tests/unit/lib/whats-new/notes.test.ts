/**
 * The desktop release-notes format (test and release strategy §5.4): one
 * small parser for Help › What's New and, later, the web `/releases` page.
 */
import { describe, expect, test } from "bun:test";

import {
  channelOf,
  compareVersions,
  formatReleaseDate,
  isSecurityRelease,
  MAX_BULLETS,
  parseInline,
  parseReleaseNotes,
  versionAnchor,
} from "@/lib/whats-new/notes";

const GOOD = `# TinyDocy 1.2.0-beta.1

Released 2026-12-08 · Beta

- **Report a Problem** in the Help menu emails us. No account
  needed.
- Read [the guide](https://tiny.docs.plus/help) or [this](javascript:alert(1)).

Library format 2 · Document schema 3 · Client schema 3
`;

describe("parseReleaseNotes", () => {
  test("reads the header, bullets (with wrapped lines) and formats", () => {
    const result = parseReleaseNotes(GOOD);
    if (!result.ok) throw new Error(result.problems.join("; "));
    expect(result.notes).toMatchObject({
      version: "1.2.0-beta.1",
      date: "2026-12-08",
      channel: "Beta",
      formats: "Library format 2 · Document schema 3 · Client schema 3",
    });
    expect(result.notes.bullets).toHaveLength(2);
    expect(result.notes.bullets[0]).toEqual([
      { kind: "strong", text: "Report a Problem" },
      { kind: "text", text: " in the Help menu emails us. No account needed." },
    ]);
  });

  test("names every problem with its line", () => {
    const result = parseReleaseNotes(
      "# Release 1.2\n\nReleased 2026-02-30 · Beta\n\n<script>x</script>\n",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems).toEqual([
      'line 1: expected "# TinyDocy <version>"',
      "line 3: not a real date",
      "line 5: not part of the notes format",
      'missing "# TinyDocy <version>"',
      'missing "Library format N · Document schema N · …"',
      "no bullets",
    ]);
  });

  test(`refuses more than ${MAX_BULLETS} bullets and bullets after the formats`, () => {
    const many = GOOD.replace(
      "- **Report",
      `${"- One more.\n".repeat(MAX_BULLETS)}- **Report`,
    );
    const result = parseReleaseNotes(`${many}- Late.\n`);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems).toContain(
      "line 16: bullets go before the format line",
    );
    expect(result.problems).toContain(`${MAX_BULLETS + 3} bullets; at most 6`);
  });
});

describe("inline text", () => {
  test("bold and https links only; anything else stays text", () => {
    expect(
      parseInline(
        "Read [the guide](https://tiny.docs.plus/help) or [this](javascript:alert(1)).",
      ),
    ).toEqual([
      { kind: "text", text: "Read " },
      { kind: "link", text: "the guide", href: "https://tiny.docs.plus/help" },
      { kind: "text", text: " or [this](javascript:alert(1))." },
    ]);
    expect(parseInline("[x](http://a.example)")).toEqual([
      { kind: "text", text: "[x](http://a.example)" },
    ]);
  });
});

describe("versions", () => {
  test("semver order, prereleases first and numeric-aware", () => {
    const sorted = [
      "1.0.0",
      "0.2.0-beta.10",
      "0.2.0",
      "0.2.0-beta.2",
      "0.10.0-beta.1",
    ].sort(compareVersions);
    expect(sorted).toEqual([
      "0.2.0-beta.2",
      "0.2.0-beta.10",
      "0.2.0",
      "0.10.0-beta.1",
      "1.0.0",
    ]);
  });

  test("channel, anchor and date", () => {
    expect(channelOf("1.0.0-beta.1")).toBe("Beta");
    expect(channelOf("1.0.0")).toBe("Stable");
    expect(versionAnchor("1.2.0-beta.1")).toBe("1-2-0-beta-1");
    expect(formatReleaseDate("2026-12-08")).toBe("8 December 2026");
  });
});

describe("isSecurityRelease", () => {
  test("a bullet that starts with **Security:** marks the release", () => {
    const parsed = parseReleaseNotes(
      GOOD.replace(
        "- **Report a Problem**",
        "- **Security:** fixes a crash.\n- **Report a Problem**",
      ),
    );
    if (!parsed.ok) throw new Error(parsed.problems.join("; "));
    expect(isSecurityRelease(parsed.notes)).toBe(true);
    const plain = parseReleaseNotes(GOOD);
    if (!plain.ok) throw new Error(plain.problems.join("; "));
    expect(isSecurityRelease(plain.notes)).toBe(false);
  });
});
