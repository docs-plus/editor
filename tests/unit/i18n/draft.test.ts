/**
 * `scripts/i18n/draft.ts` (languages design §3.11 step 3) on fixture
 * catalogs: the work list, and `--apply`'s checks and writes.
 */
import { afterEach, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { sourceHash } from "@/scripts/i18n/catalog";
import {
  applyDraft,
  buildDraft,
  draftLocaleProblem,
} from "@/scripts/i18n/draft";

const roots: string[] = [];
function fixture(files: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), "i18n-draft-"));
  roots.push(root);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), JSON.stringify(body));
  }
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

const DOCS = "{count, plural, one {# document} other {# documents}}";
const ENGLISH = {
  "locales/en/library.json": {
    "library.count": DOCS,
    "library.moved": "Moved {title} to {folder}.",
    "library.trash.empty": "Trash is empty",
  },
  "locales/en/core.json": { "core.load.surface": "Couldn’t load {name}." },
  "locales/en/core.notes.json": {
    "core.load.surface": "{name} names the part that failed.",
  },
};

const read = (root: string, path: string) =>
  JSON.parse(readFileSync(join(root, path), "utf8"));

describe("buildDraft", () => {
  it("lists missing and stale messages with their note, placeholders and old text", () => {
    const root = fixture({
      ...ENGLISH,
      "locales/fa/library.json": {
        // Up to date: left out.
        "library.trash.empty": {
          text: "سطل زباله خالی است",
          src: sourceHash("Trash is empty"),
        },
        // Made from older English: stale.
        "library.moved": { text: "منتقل شد", src: sourceHash("Moved.") },
      },
    });
    const draft = buildDraft(root, "fa");
    expect(draft.locale).toBe("fa");
    expect(draft.glossary).toBe("locales/glossary.md");
    expect(draft.rules.length).toBeGreaterThan(3);
    expect(draft.messages).toEqual([
      {
        key: "core.load.surface",
        english: "Couldn’t load {name}.",
        status: "missing",
        note: "{name} names the part that failed.",
        keep: ["{name}"],
        text: "",
      },
      {
        key: "library.count",
        english: DOCS,
        status: "missing",
        keep: ["{count}"],
        text: "",
      },
      {
        key: "library.moved",
        english: "Moved {title} to {folder}.",
        status: "stale",
        previous: "منتقل شد",
        keep: ["{folder}", "{title}"],
        text: "",
      },
    ]);
  });
});

describe("applyDraft", () => {
  it("writes texts that pass the catalog rules, with the English hash", () => {
    const root = fixture({
      ...ENGLISH,
      "locales/fa/library.json": {
        "library.trash.empty": {
          text: "خالی",
          src: sourceHash("Trash is empty"),
        },
      },
    });
    const draft = buildDraft(root, "fa");
    const fill = (key: string, text: string) => {
      const message = draft.messages.find((m) => m.key === key);
      if (message) message.text = text;
    };
    fill("core.load.surface", "{name} بارگیری نشد.");
    fill("library.moved", "{title} به {folder} منتقل شد.");
    fill("library.count", "{count, plural, one {# سند} other {# سند}}");
    const result = applyDraft(root, draft);
    expect(result.skipped).toEqual([]);
    expect(result.empty).toBe(0);
    expect(read(root, "locales/fa/core.json")).toEqual({
      "core.load.surface": {
        text: "{name} بارگیری نشد.",
        src: sourceHash("Couldn’t load {name}."),
      },
    });
    const library = read(root, "locales/fa/library.json");
    // Entries already there are kept.
    expect(Object.keys(library)).toEqual([
      "library.count",
      "library.moved",
      "library.trash.empty",
    ]);
    expect(library["library.moved"].src).toBe(
      sourceHash("Moved {title} to {folder}."),
    );
  });

  it("skips texts that break a rule, and counts the empty ones", () => {
    const root = fixture(ENGLISH);
    const draft = buildDraft(root, "ar");
    const fill = (key: string, text: string) => {
      const message = draft.messages.find((m) => m.key === key);
      if (message) message.text = text;
    };
    // A placeholder renamed, a shortcut glyph, and Arabic's six categories.
    fill("library.moved", "{name} نقل إلى {folder}");
    fill("core.load.surface", "تعذّر تحميل {name} ⌘");
    fill("library.count", "{count, plural, one {# مستند} other {# مستندات}}");
    const result = applyDraft(root, draft);
    expect(result.written.size).toBe(0);
    // "Trash is empty" was left blank.
    expect(result.empty).toBe(1);
    expect(result.skipped).toHaveLength(3);
    const skipped = result.skipped.join("\n");
    expect(skipped).toContain("library.moved: placeholders");
    expect(skipped).toContain("core.load.surface: banned a shortcut glyph");
    expect(skipped).toContain("library.count: plural {count} needs zero");
  });

  it("skips texts that don't parse and still applies the rest", () => {
    const root = fixture(ENGLISH);
    const draft = buildDraft(root, "fa");
    const fill = (key: string, text: string) => {
      const message = draft.messages.find((m) => m.key === key);
      if (message) message.text = text;
    };
    // An unclosed placeholder, an unclosed plural and an unclosed tag.
    fill("core.load.surface", "سلام {name");
    fill("library.count", "{count, plural, one {# سند} other {# سند}");
    fill("library.moved", "<b>{title} به {folder} منتقل شد.");
    fill("library.trash.empty", "سطل زباله خالی است");
    const result = applyDraft(root, draft);
    expect(result.skipped.map((line) => line.split(":")[0]).sort()).toEqual([
      "core.load.surface",
      "library.count",
      "library.moved",
    ]);
    expect(read(root, "locales/fa/library.json")).toEqual({
      "library.trash.empty": {
        text: "سطل زباله خالی است",
        src: sourceHash("Trash is empty"),
      },
    });
  });

  it("skips a text whose English changed after the draft was made", () => {
    const root = fixture(ENGLISH);
    const draft = buildDraft(root, "fa");
    draft.messages[0].text = "ترجمه";
    writeFileSync(
      join(root, "locales/en/core.json"),
      JSON.stringify({ "core.load.surface": "Couldn’t open {name}." }),
    );
    expect(applyDraft(root, draft).skipped[0]).toContain("its English changed");
  });
});

describe("draftLocaleProblem", () => {
  it("takes real language tags only", () => {
    expect(draftLocaleProblem("fa")).toBeNull();
    expect(draftLocaleProblem("pt-BR")).toBeNull();
    expect(draftLocaleProblem("en")).toContain("English is the source");
    expect(draftLocaleProblem("en-XA")).toContain("pseudo");
    expect(draftLocaleProblem("pt-br")).toContain('"pt-BR"');
    expect(draftLocaleProblem("not a tag")).toContain("not a language tag");
  });
});
