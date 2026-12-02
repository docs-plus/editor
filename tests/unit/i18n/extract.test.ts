/**
 * `scripts/i18n/extract.ts` (languages design §3.2, §3.3, §3.11): finds
 * `t()` calls in files that import it, reads the action registry, and
 * writes `locales/en/<ns>.json` plus translator notes.
 */
import { afterEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { type Namespace, namespaceOf } from "@/scripts/i18n/catalog";
import { extractMessages, writeExtraction } from "@/scripts/i18n/extract";

const roots: string[] = [];
function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "i18n-extract-"));
  roots.push(root);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

const IMPORT = `import { t } from "@/lib/i18n/t-core";\n`;
const ACTIONS = [
  { id: "mark.bold", label: "Bold", keywords: ["strong", "heavy"] },
  { id: "history.undo", label: "Undo" },
];

describe("namespaceOf", () => {
  it("takes the first segment, and maps registry keys", () => {
    expect(namespaceOf("library.trash.empty")).toBe("library");
    expect(namespaceOf("action.mark.bold.label")).toBe("actions");
    expect(namespaceOf("reason:Not here.")).toBe("reasons");
    expect(namespaceOf("trash.empty")).toBeNull();
    expect(namespaceOf("core")).toBeNull();
  });
});

describe("extractMessages", () => {
  it("collects t() calls by namespace, with notes", () => {
    const root = fixture({
      "components/a.tsx": `${IMPORT}
export const A = () => t("library.trash.empty", "Trash is empty");
// i18n: {title} is a document title the user wrote.
const b = t('library.moved', 'Moved “{title}”', { title });
const c = t(
  "core.status.saved",
  \`Saved\`,
);
`,
    });
    const result = extractMessages(root, { actions: [] });
    expect(result.errors).toEqual([]);
    expect(result.catalogs.get("library")).toEqual({
      "library.moved": "Moved “{title}”",
      "library.trash.empty": "Trash is empty",
    });
    expect(result.catalogs.get("core")).toEqual({
      "core.status.saved": "Saved",
    });
    expect(result.notes.get("library")).toEqual({
      "library.moved": "{title} is a document title the user wrote.",
    });
  });

  it("ignores files that don't import t, and lib/i18n itself", () => {
    const root = fixture({
      "components/other.ts": `const t = (a: string, b: string) => a;\nt("x.y", "No");\n`,
      "lib/i18n/t-core.ts": `export function t(key: string, english: string) {}\n`,
    });
    expect(extractMessages(root, { actions: [] }).catalogs.size).toBe(0);
  });

  it("writes registry labels and keywords into actions", () => {
    const result = extractMessages(fixture({}), { actions: ACTIONS });
    expect(result.catalogs.get("actions")).toEqual({
      "action.history.undo.label": "Undo",
      "action.mark.bold.keywords": "strong, heavy",
      "action.mark.bold.label": "Bold",
    });
  });

  it("writes fixed option labels, not options that read the context", () => {
    const result = extractMessages(fixture({}), {
      actions: [
        {
          id: "size.set",
          label: "Font size",
          options: () => [
            { value: "sm", label: "Small text" },
            { value: "lg", label: "Large text" },
          ],
        },
        {
          id: "formats.apply",
          label: "Apply format",
          options: (ctx: { formats: string[] }) =>
            ctx.formats.map((name) => ({ value: name, label: name })),
        },
        {
          id: "code.language",
          label: "Code language",
          options: () => [{ value: "bash", label: "Bash" }],
        },
      ],
    });
    expect(result.catalogs.get("actions")).toEqual({
      "action.code.language.label": "Code language",
      "action.formats.apply.label": "Apply format",
      "action.size.set.label": "Font size",
      "action.size.set.option.lg": "Large text",
      "action.size.set.option.sm": "Small text",
    });
  });

  it("reports non-literal calls, unknown namespaces, bad ICU and conflicts", () => {
    const root = fixture({
      "components/bad.tsx": `${IMPORT}
t(key, "Dynamic");
t("trash.empty", "No namespace");
t("core.broken", "{count, plural, one {x}}");
t("core.same", "One");
t("core.same", "Two");
`,
    });
    const { errors } = extractMessages(root, { actions: [] });
    expect(errors).toHaveLength(4);
    expect(errors[0]).toContain("components/bad.tsx:3");
    expect(errors[0]).toContain("literal");
    expect(errors[1]).toContain("trash.empty");
    expect(errors[2]).toContain("core.broken");
    expect(errors[3]).toContain("core.same");
  });
});

describe("extractMessages: comments and imports", () => {
  it("skips t( in comments, and keeps URLs inside English text", () => {
    const root = fixture({
      "components/a.tsx": `${IMPORT}
// Call t(key, english) with literals.
/**
 * Example: t(name, text)
 */
/* t(old) */ const a = t("core.link", "See https://docs.plus/help");
const b = 1; // then t(more)
`,
    });
    const result = extractMessages(root, { actions: [] });
    expect(result.errors).toEqual([]);
    expect(result.catalogs.get("core")).toEqual({
      "core.link": "See https://docs.plus/help",
    });
  });

  it("refuses imports that would hide t() calls from the extractor", () => {
    const root = fixture({
      "components/alias.tsx": `import { t as tr } from "@/lib/i18n/format";\ntr("library.a", "A");\n`,
      "components/star.tsx": `import * as i18n from "@/lib/i18n/t-core";\ni18n.t("library.b", "B");\n`,
      "lib/x/relative.ts": `import { t } from "../i18n/t-core";\nt("library.c", "C");\n`,
      "lib/x/barrel.ts": `export { t } from "@/lib/i18n/format";\n`,
      "lib/x/dynamic.ts": `const m = await import("@/lib/i18n/format");\n`,
      "lib/x/engine.ts": `import { formatMessage } from "@/lib/i18n/message-format";\n`,
    });
    const { errors } = extractMessages(root, { actions: [] });
    expect(errors).toHaveLength(6);
    const text = errors.join("\n");
    expect(text).toContain("components/alias.tsx:1: renames t");
    expect(text).toContain("components/star.tsx:1: import *");
    expect(text).toContain("lib/x/relative.ts:1: imports ../i18n/t-core");
    expect(text).toContain("lib/x/barrel.ts:1: re-exports");
    expect(text).toContain("lib/x/dynamic.ts:1: dynamic import");
    expect(text).toContain(
      "lib/x/engine.ts:1: imports @/lib/i18n/message-format",
    );
  });

  it("allows other names and type-only imports from the i18n modules", () => {
    const root = fixture({
      "components/boot.ts": `export interface Boot { lang: string }
import { setUiLocale } from "@/lib/i18n/t-core";
import type { MessageValues } from "@/lib/i18n/format";
import { formatMessage, t } from "@/lib/i18n/format";
t("library.d", "D");
`,
    });
    const result = extractMessages(root, { actions: [] });
    expect(result.errors).toEqual([]);
    expect(result.catalogs.get("library")).toEqual({ "library.d": "D" });
  });
});

describe("extractMessages: Enabled reasons", () => {
  it("keys reasons from fields, constants, tables and helpers", () => {
    const root = fixture({
      "lib/editor-actions/a.ts": `export const READ_ONLY_REASON = "Read-only.";
const NO_CODE = "No code here.";
const enabledIf = (ok: boolean, reason: string) => (ok ? true : { reason });
function indentAction(id: string, reason: string) { return { id, reason }; }
export const actions = [
  { enabled: () => ({ reason: "Lists can't go here." }) },
  { enabled: (ctx) => (ctx.code ? true : { reason: NO_CODE }) },
  { enabled: (ctx) => ({ reason: ctx.up ? "First." : "Last." }) },
  { enabled: (ctx) => enabledIf(ctx.ok, "Too big.") },
  indentAction("indent.out", "Nothing to outdent."),
  { enabled: () => ({ reason: TABLE_REASONS.cap }) },
];
`,
      "lib/editor-actions/b.ts": `export const TABLE_REASONS = {
  cap: "Remove one first.",
  name: "Use 1–40 characters.",
} as const;
const which = "undo";
export const x = { reason: \`Nothing to \${which}.\` };
`,
      "lib/elsewhere.ts": `export const OTHER_REASON = "Not collected.";\n`,
    });
    const result = extractMessages(root, { actions: [] });
    expect(result.errors).toEqual([]);
    expect(Object.keys(result.catalogs.get("reasons") ?? {}).sort()).toEqual([
      "reason:First.",
      "reason:Last.",
      "reason:Lists can't go here.",
      "reason:No code here.",
      "reason:Nothing to outdent.",
      "reason:Read-only.",
      "reason:Remove one first.",
      "reason:Too big.",
      "reason:Use 1–40 characters.",
    ]);
    expect(result.catalogs.get("reasons")?.["reason:First."]).toBe("First.");
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings?.[0]).toStartWith(
      "lib/editor-actions/b.ts:6: `Nothing to $",
    );
  });
});

describe("writeExtraction", () => {
  it("writes sorted catalogs and notes, and removes emptied ones", () => {
    const root = fixture({
      "locales/en/print.json": `{ "print.old": "Old" }\n`,
    });
    writeExtraction(root, {
      catalogs: new Map([["core", { "core.b": "B", "core.a": "A" }]]),
      notes: new Map([["core", { "core.a": "Note" }]]),
      errors: [],
    });
    expect(readFileSync(join(root, "locales/en/core.json"), "utf8")).toBe(
      `{\n  "core.a": "A",\n  "core.b": "B"\n}\n`,
    );
    expect(
      JSON.parse(
        readFileSync(join(root, "locales/en/core.notes.json"), "utf8"),
      ),
    ).toEqual({ "core.a": "Note" });
    expect(existsSync(join(root, "locales/en/print.json"))).toBe(false);
  });

  it("writes the loaders: English from code (its own file), translations from disk", () => {
    const root = fixture({
      "locales/fa/core.json": `{}\n`,
      "locales/fa/core.notes.json": `{}\n`,
      "locales/pseudo/en-XA/core.json": `{}\n`,
    });
    writeExtraction(root, {
      catalogs: new Map<Namespace, Record<string, string>>([
        ["core", { "core.a": "A" }],
        ["actions", { "action.x.label": "X" }],
      ]),
      notes: new Map(),
      errors: [],
    });
    const loaders = readFileSync(join(root, "locales/loaders.ts"), "utf8");
    // Translations only: every build reaches this map (lazyWithMessages).
    expect(loaders).toContain(
      `> = {\n  fa: {\n    core: () => import("./fa/core.json"),\n  },\n};`,
    );
    expect(loaders).not.toContain("./en/");
    expect(loaders).not.toContain("./pseudo/");
    expect(loaders).not.toContain("notes.json");
    // English, for the pseudo-locales only.
    const source = readFileSync(
      join(root, "locales/source-loaders.ts"),
      "utf8",
    );
    expect(source).toContain(
      `  actions: () => import("./en/actions.json"),\n  core: () => import("./en/core.json"),\n};`,
    );
  });
});
