/**
 * Catalog checks (languages design §3.4, §3.5, §3.11, §4.5):
 * `bun run i18n:check`, and `tests/unit/i18n/catalog-check.test.ts` in CI.
 *
 * Errors:
 * - `locales/en` or `locales/loaders.ts` differs from what `extract.ts`
 *   writes (stale, missing or extra catalogs and notes), or the extractor
 *   reports a problem;
 * - a path in `MIGRATED_PATHS` (`hardcoded.ts`) has interface text outside
 *   `t()` again (D30: new strings through `t()`);
 * - a message isn't valid in the ICU subset (`selectordinal`, nested
 *   plurals and `offset:` included);
 * - a `core` message uses more than `{name}` (the editor chunk has no
 *   formatter), or an ICU apostrophe escape (`''`, `'{`, `'}`), which
 *   `t-core` prints as written instead of unescaping;
 * - a catalog contains ⌘ ⌥ ⇧ ⌃, `Ctrl+` or straight double quotes
 *   (shortcuts are placeholders, prose uses curly quotes);
 * - a plural leaves out a CLDR category its locale needs;
 * - a translation's placeholders or tags differ from the English, its
 *   entry isn't `{ text, src }`, its key no longer exists in English, its
 *   file names no namespace, or it sits in another namespace's file (the
 *   chunk that renders it loads only its own namespace);
 * - a registry shortcut is reserved (Shift+Space types ZWNJ on the Persian
 *   layout).
 *
 * Warnings: a translation made from older English (its `src` hash differs).
 * It still ships, which beats English mid-sentence; the coverage report
 * lists it.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  isSimpleMessage,
  messageArguments,
  parseMessage,
  pluralCategoriesUsed,
} from "@/lib/i18n/message-format";
import {
  isNamespace,
  LOADERS_FILE,
  LOCALES_DIR,
  localeDirs,
  NOTES_SUFFIX,
  namespaceOf,
  readLocale,
  readNotes,
  SOURCE_LOADERS_FILE,
  SOURCE_LOCALE_DIR,
  sourceHash,
} from "@/scripts/i18n/catalog";
import {
  type ExtractableAction,
  extractionInputs,
  extractMessages,
  loadersSource,
  sourceLoadersSource,
} from "@/scripts/i18n/extract";
import {
  formatFinding,
  MIGRATED_PATHS,
  scanPaths,
} from "@/scripts/i18n/hardcoded";

export interface CheckableAction extends ExtractableAction {
  readonly shortcut?: string;
}

export interface CheckResult {
  errors: string[];
  warnings: string[];
}

/** Combos no shortcut may bind (§4.5). */
export const RESERVED_COMBOS = ["Shift-Space"];

const BANNED: [RegExp, string][] = [
  [/[⌘⌥⇧⌃]/, "a shortcut glyph (use a {shortcut} placeholder)"],
  [/\bCtrl\+/i, "Ctrl+ (use a {shortcut} placeholder)"],
  [/"/, "a straight double quote (use “ ”)"],
];

/**
 * ICU apostrophe escapes. `parseMessage` unescapes them but `t-core` (the
 * editor chunk's `t`) does not, so a `core` message must not need them. A
 * lone apostrophe (“Don't”, “l’élément”) is plain text and passes.
 */
const CORE_ESCAPE = /'['{}]/;

const sameJson = (a: unknown, b: unknown) =>
  JSON.stringify(a, Object.keys(a ?? {}).sort()) ===
  JSON.stringify(b, Object.keys(b ?? {}).sort());

function diffKeys(
  want: Record<string, unknown>,
  have: Record<string, unknown>,
): string {
  const keys = new Set([...Object.keys(want), ...Object.keys(have)]);
  const changed = [...keys].filter((key) => want[key] !== have[key]).sort();
  const shown = changed.slice(0, 5).join(", ");
  return changed.length > 5 ? `${shown} and ${changed.length - 5} more` : shown;
}

/**
 * What is wrong with one message in `locale`, by the shared rules (ICU
 * subset, banned literals, the `core` limits, plural categories). `parse`
 * is set when the message doesn't parse, so nothing else was checked.
 */
export function messageProblems(
  locale: string,
  key: string,
  text: string,
): string[] & { parse?: true } {
  const problems: string[] & { parse?: true } = [];
  try {
    parseMessage(text);
  } catch (error) {
    problems.push((error as Error).message);
    problems.parse = true;
    return problems;
  }
  for (const [pattern, what] of BANNED) {
    if (pattern.test(text)) problems.push(`banned ${what}`);
  }
  if (namespaceOf(key) === "core") {
    if (!isSimpleMessage(text)) {
      problems.push(
        "core messages use only {name} (no plural, select, number, date or tags)",
      );
    }
    if (CORE_ESCAPE.test(text)) {
      problems.push(
        "core messages can't use ICU apostrophe escapes ('' '{ '}): t-core prints them as written",
      );
    }
  }
  const needed = new Intl.PluralRules(locale).resolvedOptions()
    .pluralCategories;
  for (const plural of pluralCategoriesUsed(text)) {
    const missing = needed.filter(
      (category) => !plural.categories.includes(category),
    );
    if (missing.length) {
      problems.push(
        `plural {${plural.name}} needs ${missing.join(", ")} for ${locale}`,
      );
    }
  }
  return problems;
}

/** A translation must keep the English placeholders and tags, no more. */
export function placeholderProblem(
  english: string,
  translation: string,
): string | null {
  const want = [...messageArguments(english)].sort().join(", ");
  const have = [...messageArguments(translation)].sort().join(", ");
  return want === have
    ? null
    : `placeholders [${have}] differ from English [${want}]`;
}

export function checkCatalogs(
  root: string,
  {
    actions,
    boundary,
    migrated = MIGRATED_PATHS,
  }: {
    actions: readonly CheckableAction[];
    /** Render-boundary messages (`extract.ts`'s `boundaryMessages`). */
    boundary?: Readonly<Record<string, string>>;
    /** Paths whose interface text must be in `t()` (default: the sweep's). */
    migrated?: readonly string[];
  },
): CheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const extraction = extractMessages(root, { actions, boundary });
  errors.push(...extraction.errors);
  const enDir = `${LOCALES_DIR}/${SOURCE_LOCALE_DIR}`;
  const rerun = "run `bun run i18n:extract`";

  // 1. The English source is what the extractor writes.
  const english = readLocale(root, SOURCE_LOCALE_DIR);
  for (const [ns, want] of extraction.catalogs) {
    const have = english.get(ns);
    if (!have) errors.push(`${enDir}/${ns}.json is missing: ${rerun}`);
    else if (!sameJson(want, have)) {
      errors.push(
        `${enDir}/${ns}.json is stale (${diffKeys(want, have)}): ${rerun}`,
      );
    }
  }
  for (const ns of english.keys()) {
    if (!extraction.catalogs.has(ns as never)) {
      errors.push(`${enDir}/${ns}.json has no messages in code: ${rerun}`);
    }
  }
  for (const [file, want] of [
    [LOADERS_FILE, loadersSource(root)],
    [SOURCE_LOADERS_FILE, sourceLoadersSource(extraction)],
  ] as const) {
    const path = join(root, LOCALES_DIR, file);
    if (!existsSync(path) || readFileSync(path, "utf8") !== want) {
      errors.push(`${LOCALES_DIR}/${file} is stale: ${rerun}`);
    }
  }
  for (const finding of scanPaths(root, migrated)) {
    errors.push(
      `${formatFinding(finding)}: hard-coded in a migrated path; use t() or mark it // i18n-ignore: <why>`,
    );
  }
  const notes = readNotes(root);
  const noteNamespaces = new Set([...extraction.notes.keys(), ...notes.keys()]);
  for (const ns of noteNamespaces) {
    const want = extraction.notes.get(ns as never) ?? {};
    if (!sameJson(want, notes.get(ns) ?? {})) {
      errors.push(`${enDir}/${ns}${NOTES_SUFFIX} is stale: ${rerun}`);
    }
  }

  // 2. Every message, English and translated, against the shared rules.
  const sourceText = new Map<string, string>();
  for (const catalog of extraction.catalogs.values()) {
    for (const [key, text] of Object.entries(catalog))
      sourceText.set(key, text);
  }
  const checkMessage = (locale: string, key: string, text: string) => {
    const at = `${LOCALES_DIR}/${locale}: "${key}"`;
    const problems = messageProblems(locale, key, text);
    for (const problem of problems) errors.push(`${at}: ${problem}`);
    return !problems.parse;
  };
  for (const [key, text] of sourceText) {
    checkMessage(SOURCE_LOCALE_DIR, key, text);
  }

  // 3. Translations.
  for (const locale of localeDirs(root)) {
    if (locale === SOURCE_LOCALE_DIR) continue;
    for (const [ns, catalog] of readLocale(root, locale)) {
      const file = `${LOCALES_DIR}/${locale}/${ns}.json`;
      if (!isNamespace(ns)) {
        errors.push(`${file} names no namespace`);
        continue;
      }
      for (const [key, value] of Object.entries(catalog)) {
        const at = `${file}: "${key}"`;
        const owner = namespaceOf(key);
        if (owner !== ns) {
          errors.push(
            owner
              ? `${at} belongs in ${owner}.json`
              : `${at} names no namespace`,
          );
          continue;
        }
        const source = sourceText.get(key);
        if (source === undefined) {
          errors.push(`${at} is not in the English source (remove it)`);
          continue;
        }
        const entry = value as { text?: unknown; src?: unknown };
        if (
          typeof value !== "object" ||
          value === null ||
          typeof entry.text !== "string" ||
          typeof entry.src !== "string"
        ) {
          errors.push(`${at} must be { "text": …, "src": … }`);
          continue;
        }
        if (!checkMessage(locale, key, entry.text)) continue;
        const differ = placeholderProblem(source, entry.text);
        if (differ) errors.push(`${at}: ${differ}`);
        if (entry.src !== sourceHash(source)) {
          warnings.push(`${at} is stale: its English has changed`);
        }
      }
    }
  }

  // 4. Reserved combos.
  const reserved = new Set(RESERVED_COMBOS.map((combo) => combo.toLowerCase()));
  for (const action of actions) {
    if (action.shortcut && reserved.has(action.shortcut.toLowerCase())) {
      errors.push(
        `lib/editor-actions (${action.id}): ${action.shortcut} is reserved`,
      );
    }
  }

  return { errors, warnings };
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..", "..");
  const { errors, warnings } = checkCatalogs(root, await extractionInputs());
  if (warnings.length) console.warn(warnings.join("\n"));
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exit(1);
  }
  console.log("i18n catalogs OK");
}
