/**
 * Writes the English catalogs (languages design §3.2, §3.11):
 * `bun run i18n:extract`.
 *
 * - **`t()` calls** in any source file that imports `t` from
 *   `@/lib/i18n/t-core` or `@/lib/i18n/format`. The key and the English
 *   must be string literals. A `// i18n: …` comment on the line before a
 *   call becomes a translator note.
 * - **The action registry** (`lib/editor-actions`): each action's label and
 *   search keywords, under `action.<id>.label` and `action.<id>.keywords`,
 *   and its fixed options' labels under `action.<id>.option.<value>`.
 * - **`Enabled` reasons** in {@link REASON_SOURCES}, under
 *   `reason:<English>` (read at render by `reasonText`): literals in
 *   `reason:` fields (both sides of a ternary, constants they name), in
 *   constants named `…REASON` or objects named `…REASONS`, and in the
 *   `reason` argument of a local helper (`enabledIf(ok, "…")`). A reason
 *   built from a template with `${}` can't be keyed; it is reported as a
 *   warning.
 *
 * Output: `locales/en/<ns>.json` and `locales/en/<ns>.notes.json`, sorted,
 * and `locales/loaders.ts`, one static `import()` per locale and namespace
 * (§3.2: an explicit map gives the bundler one chunk per catalog). `check.ts`
 * fails when the checked-in files differ from what this writes.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";

import ts from "typescript";

import { parseMessage } from "@/lib/i18n/message-format";
import {
  LOADERS_FILE,
  LOCALES_DIR,
  localeDirs,
  type Namespace,
  NOTES_SUFFIX,
  namespaceOf,
  SOURCE_LOADERS_FILE,
  SOURCE_LOCALE_DIR,
  serializeCatalog,
} from "@/scripts/i18n/catalog";

/** Where `t()` calls may live. */
export const SOURCE_DIRS = [
  "app",
  "components",
  "desktop",
  "extensions",
  "hooks",
  "lib",
];
const SKIP = [/(^|\/)node_modules\//, /^lib\/i18n\//, /\.d\.ts$/];
const SOURCE = /\.(ts|tsx)$/;
const IMPORTS_T =
  /import\s*\{[^}]*\bt\b[^}]*\}\s*from\s*["']@\/lib\/i18n\/(?:t-core|format)["']/;
const CALL = /(?<![\w.$])t\(/g;
const NOTE = /^\s*\/\/\s*i18n:\s*(.+?)\s*$/;
/**
 * A line prefix that puts what follows inside a comment: after `//`, on a
 * JSDoc `*` line, or after a `/*` not closed on the line. A heuristic, not
 * a parser: URLs in strings (`https://`) have no space before `//`.
 */
const IN_COMMENT = /(^|\s)\/\/|^\s*\*(?!\/)|(^|[\s{(])\/\*(?!.*\*\/)/;
/** The one way to import a module whose `t()` calls are extracted. */
const T_MODULE = /^@\/lib\/i18n\/(?:t-core|format)$/;
/** Any specifier naming one of those modules (alias, relative, extension). */
const T_MODULE_ANY = /(?:^|\/)i18n\/(?:t-core|format)(?:\.tsx?)?$/;
/** The formatter's engine, which only `format.ts` loads (one shared chunk). */
const ENGINE_MODULE = /(?:^|\/)i18n\/message-format(?:\.tsx?)?$/;
const IMPORT_OR_EXPORT =
  /\b(import|export)\s+(type\s+)?(\*(?:\s+as\s+[\w$]+)?|\{[^}]*\}|[\w$]+(?:\s*,\s*(?:\{[^}]*\}|\*\s+as\s+[\w$]+))?)\s*from\s*(["'])([^"']+)\4|\bimport\(\s*(["'])([^"']+)\6\s*\)/g;

/**
 * Imports of `t-core` or `format` that would hide `t()` calls from the
 * extractor (relative paths, `t as x`, `import *`, re-exports, dynamic
 * imports), so their messages would silently never reach a catalog.
 * Importing other names (`setUiLocale`, `loadFormatter`) is fine. Importing
 * the engine, `message-format.ts`, is refused too: the chunk would carry a
 * copy of its own instead of sharing `format.ts`'s (#404).
 */
function importProblems(src: string, file: string): string[] {
  const problems: string[] = [];
  for (const match of src.matchAll(IMPORT_OR_EXPORT)) {
    const [, kind, typeOnly, clause = "", , spec, , dynamicSpec] = match;
    const target = spec ?? dynamicSpec;
    const line = src.slice(0, match.index).split("\n").length;
    const at = `${file}:${line}`;
    if (ENGINE_MODULE.test(target) && !typeOnly) {
      problems.push(
        `${at}: imports ${target}: import from "@/lib/i18n/format", which lazy chunks share`,
      );
      continue;
    }
    if (!T_MODULE_ANY.test(target) || typeOnly) continue;
    const fix = `import { t } from "@/lib/i18n/…" so the extractor sees its calls`;
    if (dynamicSpec)
      problems.push(`${at}: dynamic import of ${target}: ${fix}`);
    else if (kind === "export")
      problems.push(`${at}: re-exports ${target}: ${fix}`);
    else if (!T_MODULE.test(target)) {
      problems.push(`${at}: imports ${target} by a relative path: ${fix}`);
    } else if (/\*/.test(clause)) {
      problems.push(`${at}: import * from ${target}: ${fix}`);
    } else if (/\bt\s+as\b/.test(clause)) {
      problems.push(`${at}: renames t from ${target}: ${fix}`);
    }
  }
  return problems;
}

export interface ExtractableAction {
  readonly id: string;
  readonly label: string;
  readonly keywords?: readonly string[];
  /** Read with a context that throws: only fixed options are extracted. */
  readonly options?: (
    ctx: never,
  ) => readonly { readonly value: unknown; readonly label: string }[];
}

/** Options that are code-language names, which stay English. */
const ENGLISH_OPTIONS = new Set(["code.language", "mermaid.language"]);

/** A context whose every read throws, so options that need one are skipped. */
const NO_CONTEXT = new Proxy(
  {},
  {
    get() {
      throw new Error("options need a context");
    },
  },
) as never;

/** An action's fixed options (those that read no context), else none. */
function fixedOptions(action: ExtractableAction) {
  if (!action.options || ENGLISH_OPTIONS.has(action.id)) return [];
  try {
    return action.options(NO_CONTEXT);
  } catch {
    return [];
  }
}

export interface Extraction {
  catalogs: Map<Namespace, Record<string, string>>;
  notes: Map<Namespace, Record<string, string>>;
  errors: string[];
  /** Reasons that can't be keyed (templates with `${}`): stay English. */
  warnings?: string[];
}

/**
 * Where `Enabled` reasons are written: the registry, and the modules whose
 * reason constants it returns as they are (block moves, Repeat
 * formatting, saved formats).
 */
export const REASON_SOURCES = [
  "extensions/block-move/block-move.ts",
  "extensions/repeat-formatting/apply-bundle.ts",
  "lib/editor-actions",
  "lib/saved-formats.ts",
];
const REASON_CONSTANT = /REASON$/;
const REASON_TABLE = /REASONS$/;

/** Strips parentheses and `as` / `satisfies` / `!` wrappers. */
function unwrap(expr: ts.Expression): ts.Expression {
  let at = expr;
  while (
    ts.isParenthesizedExpression(at) ||
    ts.isAsExpression(at) ||
    ts.isSatisfiesExpression(at) ||
    ts.isNonNullExpression(at)
  ) {
    at = at.expression;
  }
  return at;
}

/** The `Enabled` reasons one source file writes, and the unkeyable ones. */
export function scanReasons(
  file: string,
  source: string,
): { reasons: { text: string; line: number }[]; unkeyable: string[] } {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const lineOf = (node: ts.Node) =>
    sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const constants = new Map<string, ts.Expression>();
  /** Local helpers with a `reason` parameter: name → its index. */
  const helpers = new Map<string, number>();
  const reasonIndex = (params: ts.NodeArray<ts.ParameterDeclaration>) =>
    params.findIndex(
      (param) => ts.isIdentifier(param.name) && param.name.text === "reason",
    );
  const index = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const init = node.initializer && unwrap(node.initializer);
      if (init) constants.set(node.name.text, init);
      if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
        const at = reasonIndex(init.parameters);
        if (at >= 0) helpers.set(node.name.text, at);
      }
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      const at = reasonIndex(node.parameters);
      if (at >= 0) helpers.set(node.name.text, at);
    }
    ts.forEachChild(node, index);
  };
  index(sf);

  const reasons: { text: string; line: number }[] = [];
  const unkeyable: string[] = [];
  const seen = new Set<ts.Node>();
  const collect = (expr: ts.Expression, depth = 0): void => {
    const at = unwrap(expr);
    if (seen.has(at) || depth > 8) return;
    seen.add(at);
    if (ts.isStringLiteral(at) || ts.isNoSubstitutionTemplateLiteral(at)) {
      reasons.push({ text: at.text, line: lineOf(at) });
    } else if (ts.isTemplateExpression(at)) {
      unkeyable.push(`${file}:${lineOf(at)}: ${at.getText(sf)}`);
    } else if (ts.isConditionalExpression(at)) {
      collect(at.whenTrue, depth + 1);
      collect(at.whenFalse, depth + 1);
    } else if (
      ts.isBinaryExpression(at) &&
      (at.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        at.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    ) {
      collect(at.left, depth + 1);
      collect(at.right, depth + 1);
    } else if (ts.isIdentifier(at)) {
      const value = constants.get(at.text);
      if (value) collect(value, depth + 1);
    } else if (
      ts.isPropertyAccessExpression(at) &&
      ts.isIdentifier(at.expression)
    ) {
      const table = constants.get(at.expression.text);
      if (table && ts.isObjectLiteralExpression(table)) {
        for (const prop of table.properties) {
          if (
            ts.isPropertyAssignment(prop) &&
            ts.isIdentifier(prop.name) &&
            prop.name.text === at.name.text
          ) {
            collect(prop.initializer, depth + 1);
          }
        }
      }
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const init = node.initializer && unwrap(node.initializer);
      if (init && REASON_CONSTANT.test(node.name.text)) collect(init);
      if (
        init &&
        REASON_TABLE.test(node.name.text) &&
        ts.isObjectLiteralExpression(init)
      ) {
        for (const prop of init.properties) {
          if (ts.isPropertyAssignment(prop)) collect(prop.initializer);
        }
      }
    } else if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "reason"
    ) {
      collect(node.initializer);
    } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const at = helpers.get(node.expression.text);
      const arg = at === undefined ? undefined : node.arguments[at];
      if (arg) collect(arg);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { reasons, unkeyable };
}

/** Reads a string literal at `i` ("…", '…' or `…` without `${`). */
function readLiteral(
  src: string,
  i: number,
): { value: string; end: number } | null {
  const quote = src[i];
  if (quote !== '"' && quote !== "'" && quote !== "`") return null;
  let j = i + 1;
  let value = "";
  while (j < src.length && src[j] !== quote) {
    const ch = src[j];
    if (ch === "\\") {
      const next = src[j + 1];
      const unicode = /^u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/.exec(
        src.slice(j + 1, j + 10),
      );
      if (unicode) {
        value += String.fromCodePoint(
          Number.parseInt(unicode[1] ?? unicode[2], 16),
        );
        j += 1 + unicode[0].length;
        continue;
      }
      value += ESCAPES[next] ?? next;
      j += 2;
    } else {
      if (quote === "`" && ch === "$" && src[j + 1] === "{") return null;
      if (quote !== "`" && ch === "\n") return null;
      value += ch;
      j++;
    }
  }
  return j < src.length ? { value, end: j + 1 } : null;
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r" };

const skipSpace = (src: string, i: number) => {
  while (i < src.length && /\s/.test(src[i])) i++;
  return i;
};

/** The `(key, english)` literals of the call whose `(` ends at `i`. */
function readCall(
  src: string,
  i: number,
): { key: string; english: string } | null {
  const key = readLiteral(src, skipSpace(src, i));
  if (!key) return null;
  let j = skipSpace(src, key.end);
  if (src[j] !== ",") return null;
  const english = readLiteral(src, skipSpace(src, j + 1));
  if (!english) return null;
  j = skipSpace(src, english.end);
  if (src[j] !== "," && src[j] !== ")") return null;
  return { key: key.value, english: english.value };
}

function sourceFiles(root: string, dirs = SOURCE_DIRS): string[] {
  return dirs
    .filter((dir) => existsSync(join(root, dir)))
    .flatMap((dir) =>
      statSync(join(root, dir)).isFile()
        ? [dir]
        : readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile() && SOURCE.test(entry.name))
            .map((entry) => relative(root, join(entry.parentPath, entry.name))),
    )
    .filter((file) => !SKIP.some((re) => re.test(file)))
    .sort();
}

export function extractMessages(
  root: string,
  {
    actions,
    boundary = {},
  }: {
    actions: readonly ExtractableAction[];
    /**
     * Messages read with `lookup(key) ?? English` at a render boundary,
     * whose English already ships as data (see {@link boundaryMessages}).
     */
    boundary?: Readonly<Record<string, string>>;
  },
): Extraction {
  const catalogs = new Map<Namespace, Record<string, string>>();
  const notes = new Map<Namespace, Record<string, string>>();
  const errors: string[] = [];
  const warnings: string[] = [];
  const where = new Map<string, string>();

  const add = (key: string, english: string, at: string, note?: string) => {
    const ns = namespaceOf(key);
    if (!ns) {
      errors.push(`${at}: key "${key}" must start with a namespace`);
      return;
    }
    try {
      parseMessage(english);
    } catch (error) {
      errors.push(`${at}: "${key}": ${(error as Error).message}`);
      return;
    }
    const catalog = catalogs.get(ns) ?? {};
    if (Object.hasOwn(catalog, key) && catalog[key] !== english) {
      errors.push(`${at}: "${key}" has different English at ${where.get(key)}`);
      return;
    }
    catalog[key] = english;
    catalogs.set(ns, catalog);
    where.set(key, at);
    if (note) notes.set(ns, { ...notes.get(ns), [key]: note });
  };

  for (const file of sourceFiles(root)) {
    const src = readFileSync(join(root, file), "utf8");
    if (src.includes("i18n/")) errors.push(...importProblems(src, file));
    if (!IMPORTS_T.test(src)) continue;
    const lines = src.split("\n");
    for (const match of src.matchAll(CALL)) {
      const start = match.index ?? 0;
      const lineStart = src.lastIndexOf("\n", start - 1) + 1;
      if (IN_COMMENT.test(src.slice(lineStart, start))) continue;
      const line = src.slice(0, start).split("\n").length;
      const at = `${file}:${line}`;
      const call = readCall(src, start + match[0].length);
      if (!call) {
        errors.push(`${at}: t() needs a literal key and literal English text`);
        continue;
      }
      add(call.key, call.english, at, lines[line - 2]?.match(NOTE)?.[1]);
    }
  }

  for (const file of sourceFiles(root, REASON_SOURCES)) {
    if (/\.test\.tsx?$/.test(file)) continue;
    const src = readFileSync(join(root, file), "utf8");
    const { reasons, unkeyable } = scanReasons(file, src);
    for (const { text, line } of reasons) {
      if (text.trim()) add(`reason:${text}`, text, `${file}:${line}`);
    }
    warnings.push(...unkeyable);
  }

  for (const [key, english] of Object.entries(boundary)) {
    add(key, english, "render boundary");
  }

  for (const action of actions) {
    const at = `lib/editor-actions (${action.id})`;
    add(`action.${action.id}.label`, action.label, at);
    if (action.keywords?.some((word) => word.includes(","))) {
      errors.push(`${at}: a keyword contains a comma, the catalog separator`);
    } else if (action.keywords?.length) {
      add(`action.${action.id}.keywords`, action.keywords.join(", "), at);
    }
    for (const option of fixedOptions(action)) {
      add(
        `action.${action.id}.option.${String(option.value)}`,
        option.label,
        at,
      );
    }
  }

  return { catalogs, notes, errors, warnings };
}

/**
 * `locales/loaders.ts`: a lazy loader per translated locale and namespace,
 * from the catalogs on disk. English has its own map
 * ({@link sourceLoadersSource}): English needs no catalog at runtime.
 */
export function loadersSource(root: string): string {
  const locales = new Map<string, string[]>();
  for (const locale of localeDirs(root)) {
    if (locale === SOURCE_LOCALE_DIR) continue;
    const dir = join(root, LOCALES_DIR, locale);
    const names = readdirSync(dir)
      .filter((name) => name.endsWith(".json") && !name.endsWith(NOTES_SUFFIX))
      .map((name) => name.slice(0, -".json".length))
      .sort();
    if (names.length) locales.set(locale, names);
  }
  const quote = (name: string) =>
    /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);
  const body = [...locales]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([locale, names]) => {
      const rows = names
        .map(
          (ns) => `    ${quote(ns)}: () => import("./${locale}/${ns}.json"),`,
        )
        .join("\n");
      return `  ${quote(locale)}: {\n${rows}\n  },`;
    })
    .join("\n");
  return `// Generated by \`bun run i18n:extract\` (scripts/i18n/extract.ts). Do not edit.
/**
 * One lazy loader per translated locale and namespace (languages design
 * §3.2, §3.7); entries map key → \`{ text, src }\`. English, the source,
 * needs no catalog: its loaders are in \`source-loaders.ts\`, for the
 * pseudo-locales only.
 */
export type CatalogModule = { default: Record<string, unknown> };

export const CATALOG_LOADERS: Record<
  string,
  Record<string, () => Promise<CatalogModule>>
> = {${body ? `\n${body}\n` : ""}};
`;
}

/**
 * \`locales/source-loaders.ts\`: the English catalogs' loaders, which only
 * \`pseudo-boot.ts\` imports (behind \`NEXT_PUBLIC_PSEUDO_LOCALES\`).
 */
export function sourceLoadersSource(
  extraction: Pick<Extraction, "catalogs">,
): string {
  const rows = [...extraction.catalogs.keys()]
    .sort()
    .map((ns) => `  ${ns}: () => import("./${SOURCE_LOCALE_DIR}/${ns}.json"),`)
    .join("\n");
  return `// Generated by \`bun run i18n:extract\` (scripts/i18n/extract.ts). Do not edit.
/**
 * The English catalogs (key → message), one lazy loader per namespace.
 * Only the pseudo-locales read them (\`lib/i18n/pseudo-boot.ts\`), so a
 * build without \`NEXT_PUBLIC_PSEUDO_LOCALES\` ships none of them.
 */
import type { CatalogModule } from "./loaders";

export const SOURCE_LOADERS: Record<string, () => Promise<CatalogModule>> = {
${rows}
};
`;
}

/** Writes `locales/en`, removing catalogs and notes no longer produced. */
export function writeExtraction(root: string, extraction: Extraction): void {
  const dir = join(root, LOCALES_DIR, SOURCE_LOCALE_DIR);
  mkdirSync(dir, { recursive: true });
  const wanted = new Set<string>();
  for (const [ns, catalog] of extraction.catalogs) {
    wanted.add(`${ns}.json`);
    writeFileSync(join(dir, `${ns}.json`), serializeCatalog(catalog));
  }
  for (const [ns, catalog] of extraction.notes) {
    wanted.add(`${ns}${NOTES_SUFFIX}`);
    writeFileSync(join(dir, `${ns}${NOTES_SUFFIX}`), serializeCatalog(catalog));
  }
  for (const name of readdirSync(dir)) {
    if (name.endsWith(".json") && !wanted.has(name)) rmSync(join(dir, name));
  }
  writeFileSync(join(root, LOCALES_DIR, LOADERS_FILE), loadersSource(root));
  writeFileSync(
    join(root, LOCALES_DIR, SOURCE_LOADERS_FILE),
    sourceLoadersSource(extraction),
  );
}

/**
 * The registry, loaded in Bun (it imports no DOM), with the lazy bodies
 * the surfaces install (P2.12's Block and Document keywords and shortcut,
 * PR E's keywords and diagram templates) and the palette's prefs actions.
 */
export async function registryActions(): Promise<
  readonly (ExtractableAction & { readonly shortcut?: string })[]
> {
  const { editorActions } = await import("@/lib/editor-actions");
  await import("@/lib/editor-actions/document-actions-body");
  await import("@/lib/editor-actions/v11-engine");
  // The palette's page and view preferences (P2.9c-2), installed beside
  // the registry by the palette itself.
  const { loadPrefsActions } = await import(
    "@/lib/editor-actions/prefs-actions"
  );
  const prefs = await loadPrefsActions();
  return [...editorActions.list(), ...prefs] as readonly (ExtractableAction & {
    readonly shortcut?: string;
  })[];
}

/**
 * Messages a render boundary looks up by a computed key, falling back to
 * English that already ships as data, so the editor chunk carries no copy
 * of it: colour names (`core.colour.<token>`, the registry's `colorLabel`)
 * and dnd-kit's drag instructions and role description (`core.dnd.*`).
 */
export async function boundaryMessages(): Promise<Record<string, string>> {
  const { colorLabel } = await import("@/lib/editor-actions/surface-actions");
  const { HIGHLIGHT_TOKENS } = await import("@/lib/highlight-tokens");
  const { defaultScreenReaderInstructions } = await import("@dnd-kit/core");
  return {
    ...Object.fromEntries(
      HIGHLIGHT_TOKENS.map((token) => [
        `core.colour.${token}`,
        colorLabel(token),
      ]),
    ),
    // dnd-kit's own English (`dndInstructions`, `dndSortableAttributes`).
    "core.dnd.help": defaultScreenReaderInstructions.draggable
      .replace(/\s+/g, " ")
      .trim(),
    "core.dnd.sortable": "sortable",
  };
}

/** Everything the extractor reads besides source files. */
export async function extractionInputs() {
  return {
    actions: await registryActions(),
    boundary: await boundaryMessages(),
  };
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..", "..");
  const extraction = extractMessages(root, await extractionInputs());
  if (extraction.errors.length) {
    console.error(extraction.errors.join("\n"));
    process.exit(1);
  }
  for (const warning of extraction.warnings ?? []) {
    console.warn(`reason left in English (a template): ${warning}`);
  }
  writeExtraction(root, extraction);
  const counts = [...extraction.catalogs]
    .map(([ns, catalog]) => `${ns} ${Object.keys(catalog).length}`)
    .join(", ");
  console.log(`locales/en: ${counts}`);
}
