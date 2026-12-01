/**
 * Agent drafts for a language (languages design §3.11 step 3):
 *
 *   bun run i18n:draft fa           writes `.i18n-drafts/fa.json`
 *   bun run i18n:draft fa --apply   writes its filled `text`s to `locales/fa`
 *
 * The first step lists every message `fa` is missing or has stale (its
 * English changed since it was translated), each with its English, the
 * translator note, the old translation when stale, and the rules: the
 * glossary (`locales/glossary.md`) and the placeholders the text must keep.
 * An agent fills each `text` from that file. Nothing is sent anywhere: the
 * script never calls a translation service.
 *
 * `--apply` checks each filled text against the same rules as
 * `bun run i18n:check` (ICU subset, banned literals, `core` limits, CLDR
 * plural categories, the English placeholders), writes the good ones as
 * `{ text, src }` with the hash of the English they were made from,
 * regenerates `locales/loaders.ts` and lists what it skipped. The drafts
 * then go up as a PR, and the language's native reviewer approves or edits
 * them in review: nothing reaches `main` unreviewed.
 *
 * The keys are the stable dotted keys of `t("toolbar.bold", "Bold")` (owner
 * decision 2026-12-01: L2 ships as built); the English text is what a
 * translator works from, and editing it marks translations stale.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { isPseudoLocale } from "@/lib/i18n/pseudo";
import {
  LOADERS_FILE,
  LOCALES_DIR,
  namespaceOf,
  readLocale,
  readNotes,
  SOURCE_LOCALE_DIR,
  serializeCatalog,
  sourceHash,
  type TranslatedEntry,
} from "@/scripts/i18n/catalog";
import { messageProblems, placeholderProblem } from "@/scripts/i18n/check";
import {
  extractionInputs,
  extractMessages,
  loadersSource,
} from "@/scripts/i18n/extract";

/** Work files, one per language; ignored by git. */
export const DRAFTS_DIR = ".i18n-drafts";
export const GLOSSARY = `${LOCALES_DIR}/glossary.md`;

export interface DraftMessage {
  readonly key: string;
  readonly english: string;
  readonly status: "missing" | "stale";
  /** The translator note (`// i18n: …` in code), if any. */
  readonly note?: string;
  /** Stale only: the translation made from older English. */
  readonly previous?: string;
  /** Placeholders and tags the text must keep, as written in the English. */
  readonly keep: readonly string[];
  /** Filled by the agent. */
  text: string;
}

export interface DraftFile {
  readonly locale: string;
  readonly glossary: string;
  readonly rules: readonly string[];
  readonly messages: DraftMessage[];
}

const RULES = [
  "Translate `english` into `locale`; write the result in `text` and leave the other fields as they are.",
  "Follow the glossary: a term it fixes is translated that one way. An empty cell is not decided; keep the English term and say so in the PR.",
  "Keep every placeholder in `keep` exactly, and add none. Plurals list every CLDR category the language needs.",
  "Whole sentences only; no ⌘, Ctrl+ or key letters (they are placeholders); curly quotes in prose, never straight double quotes.",
  "Never address or describe a person by gender. Key names (Shift, Ctrl, Alt, Enter, Esc, Tab) stay in English.",
  "`core.*` messages are plain text with {name} values only, and no ICU apostrophe escapes ('' '{ '}).",
  "Leave `text` empty when unsure: an empty text is skipped, and the English shows.",
];

const PLACEHOLDER = /\{\s*([A-Za-z_][\w-]*)|<\/?([A-Za-z][\w-]*)>/g;

/** The `{name}` arguments and `<tag>`s in an English message, as written. */
function keepOf(english: string): string[] {
  const kept = new Set<string>();
  for (const match of english.matchAll(PLACEHOLDER)) {
    kept.add(match[1] ? `{${match[1]}}` : `<${match[2]}>`);
  }
  return [...kept].sort();
}

/** A usable language tag for a translation, or a reason it isn't. */
export function draftLocaleProblem(locale: string): string | null {
  let canonical: string | undefined;
  try {
    canonical = Intl.getCanonicalLocales(locale)[0];
  } catch {
    return `"${locale}" is not a language tag`;
  }
  if (canonical !== locale) return `write it as "${canonical}"`;
  if (locale.toLowerCase() === SOURCE_LOCALE_DIR) {
    return "English is the source: edit the text in code";
  }
  if (isPseudoLocale(locale)) {
    return "pseudo-locales are generated (`bun run i18n:pseudo`)";
  }
  return null;
}

/** Every English message, by key. */
function englishMessages(root: string): Map<string, string> {
  const english = new Map<string, string>();
  for (const catalog of readLocale(root, SOURCE_LOCALE_DIR).values()) {
    for (const [key, text] of Object.entries(catalog)) {
      english.set(key, String(text));
    }
  }
  return english;
}

/** The translation entries of a language, by key (malformed ones skipped). */
function translations(
  root: string,
  locale: string,
): Map<string, TranslatedEntry> {
  const entries = new Map<string, TranslatedEntry>();
  for (const catalog of readLocale(root, locale).values()) {
    for (const [key, value] of Object.entries(catalog)) {
      const entry = value as Partial<TranslatedEntry> | null;
      if (typeof entry?.text === "string" && typeof entry.src === "string") {
        entries.set(key, { text: entry.text, src: entry.src });
      }
    }
  }
  return entries;
}

/** The work list: messages `locale` is missing or has stale, key order. */
export function buildDraft(root: string, locale: string): DraftFile {
  const notes = new Map<string, string>();
  for (const catalog of readNotes(root).values()) {
    for (const [key, note] of Object.entries(catalog)) notes.set(key, note);
  }
  const done = translations(root, locale);
  const messages: DraftMessage[] = [];
  const english = [...englishMessages(root)].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  for (const [key, text] of english) {
    const have = done.get(key);
    if (have && have.src === sourceHash(text)) continue;
    const note = notes.get(key);
    messages.push({
      key,
      english: text,
      status: have ? "stale" : "missing",
      ...(note ? { note } : {}),
      ...(have ? { previous: have.text } : {}),
      keep: keepOf(text),
      text: "",
    });
  }
  return { locale, glossary: GLOSSARY, rules: RULES, messages };
}

export interface ApplyResult {
  /** Keys written, by namespace. */
  readonly written: Map<string, string[]>;
  /** `key: why` for each filled text that was not written. */
  readonly skipped: string[];
  /** Messages left empty. */
  readonly empty: number;
}

/**
 * Writes the filled texts of `draft` that pass the catalog rules into
 * `locales/<locale>/<ns>.json`, keeping the entries already there.
 */
export function applyDraft(root: string, draft: DraftFile): ApplyResult {
  const english = englishMessages(root);
  const written = new Map<string, string[]>();
  const skipped: string[] = [];
  const byNamespace = new Map<string, Record<string, TranslatedEntry>>();
  let empty = 0;
  for (const message of draft.messages) {
    const text = typeof message.text === "string" ? message.text.trim() : "";
    if (!text) {
      empty++;
      continue;
    }
    const source = english.get(message.key);
    const ns = namespaceOf(message.key);
    if (source === undefined || !ns) {
      skipped.push(`${message.key}: no longer in the English source`);
      continue;
    }
    if (source !== message.english) {
      skipped.push(
        `${message.key}: its English changed since the draft; run \`bun run i18n:draft\` again`,
      );
      continue;
    }
    // Placeholders are compared only on text that parses, as check.ts does.
    const found = messageProblems(draft.locale, message.key, text);
    const problems = found.parse
      ? found
      : [...found, placeholderProblem(source, text)].filter(Boolean);
    if (problems.length) {
      skipped.push(`${message.key}: ${problems.join("; ")}`);
      continue;
    }
    const catalog = byNamespace.get(ns) ?? {};
    catalog[message.key] = { text, src: sourceHash(source) };
    byNamespace.set(ns, catalog);
    written.set(ns, [...(written.get(ns) ?? []), message.key]);
  }
  if (byNamespace.size > 0) {
    const dir = join(root, LOCALES_DIR, draft.locale);
    mkdirSync(dir, { recursive: true });
    const existing = readLocale(root, draft.locale);
    for (const [ns, catalog] of byNamespace) {
      writeFileSync(
        join(dir, `${ns}.json`),
        serializeCatalog({ ...(existing.get(ns) ?? {}), ...catalog }),
      );
    }
  }
  return { written, skipped, empty };
}

function readDraft(file: string): DraftFile {
  const parsed = JSON.parse(readFileSync(file, "utf8")) as DraftFile;
  if (!Array.isArray(parsed?.messages) || typeof parsed.locale !== "string") {
    throw new Error(`${file} is not a draft file`);
  }
  return parsed;
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..", "..");
  const [locale, flag] = process.argv.slice(2);
  const usage = "usage: bun run i18n:draft <locale> [--apply]";
  if (!locale || (flag !== undefined && flag !== "--apply")) {
    console.error(usage);
    process.exit(2);
  }
  const problem = draftLocaleProblem(locale);
  if (problem) {
    console.error(`i18n:draft: ${problem}`);
    process.exit(2);
  }
  const file = join(root, DRAFTS_DIR, `${locale}.json`);
  if (flag === "--apply") {
    if (!existsSync(file)) {
      console.error(
        `i18n:draft: no ${DRAFTS_DIR}/${locale}.json; run without --apply first`,
      );
      process.exit(1);
    }
    const draft = readDraft(file);
    if (draft.locale !== locale) {
      console.error(`i18n:draft: ${file} is for "${draft.locale}"`);
      process.exit(1);
    }
    const { written, skipped, empty } = applyDraft(root, draft);
    // A new language needs its loaders.
    const extraction = extractMessages(root, await extractionInputs());
    writeFileSync(
      join(root, LOCALES_DIR, LOADERS_FILE),
      loadersSource(root, extraction),
    );
    const count = [...written.values()].reduce((n, keys) => n + keys.length, 0);
    console.log(
      `locales/${locale}: wrote ${count} (${
        [...written].map(([ns, keys]) => `${ns} ${keys.length}`).join(", ") ||
        "none"
      }), ${empty} left empty, ${skipped.length} skipped`,
    );
    if (skipped.length) console.warn(skipped.join("\n"));
    console.log("Next: bun run i18n:check, then open the PR for review.");
    process.exit(skipped.length ? 1 : 0);
  }
  const draft = buildDraft(root, locale);
  mkdirSync(join(root, DRAFTS_DIR), { recursive: true });
  writeFileSync(file, `${JSON.stringify(draft, null, 2)}\n`);
  const stale = draft.messages.filter((m) => m.status === "stale").length;
  console.log(
    `${DRAFTS_DIR}/${locale}.json: ${draft.messages.length - stale} missing, ${stale} stale. Fill each "text", then: bun run i18n:draft ${locale} --apply`,
  );
}
