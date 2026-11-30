/**
 * Finds interface text written outside `t()` (languages design §8.2, D30:
 * "new strings through `t()`"): `bun run i18n:hardcoded [paths…]`.
 *
 * The L2 sweep moves strings into `t()` one folder at a time and adds each
 * finished folder to {@link MIGRATED_PATHS}. `check.ts` (and so CI, through
 * `tests/unit/i18n/catalog-check.test.ts`) fails when a migrated path gains
 * a hard-coded string again; folders not yet swept are left alone, so other
 * work in them isn't blocked. With paths, the script reports those instead
 * (a survey before a folder is migrated).
 *
 * It reads the TypeScript syntax tree and reports text that reaches people:
 * - JSX text with a letter (`<p>Saved</p>`);
 * - string literals in interface attributes (`aria-label`, `title`,
 *   `placeholder`, `alt`, `label`, …), including both sides of a ternary;
 * - string literals in interface fields of object literals (`label:`,
 *   `title:`, `description:`, `reason:`, `message:`, …);
 * - the first argument of `announce()`, `toast()` and `toast.*()`.
 *
 * Not reported: anything inside a `t()` call or a registry-boundary call
 * (`actionLabel`, `optionLabel`, `reasonText`), text with no letter (`×`,
 * `⋯`), the names in {@link ALLOWED_TEXT}, and a line marked
 * `// i18n-ignore: <why>` (or `{/* i18n-ignore: <why> *\/}` in JSX) on the
 * line itself or the line before. The en-XA e2e detector
 * (`tests/e2e/i18n-pseudo.spec.ts`) catches what this can't see, such as
 * text built in a variable first.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import ts from "typescript";

/**
 * Folders and files whose interface text is in `t()` (L2a–L2c). A path
 * listed here must stay clean; add a folder when its sweep is done.
 */
export const MIGRATED_PATHS: readonly string[] = [
  "components/analytics",
  "components/document-editor/comments-test-hooks.ts",
  "components/document-editor/continue-chip-loader.tsx",
  "components/document-editor/continue-chip.tsx",
  "components/document-editor/document-editor-config.ts",
  "components/document-editor/document-editor.tsx",
  "components/document-editor/document-notice.tsx",
  "components/document-editor/image-store-host.ts",
  "components/document-editor/incremental-lowlight.ts",
  "components/document-editor/index.ts",
  "components/document-editor/main-toolbar-content.tsx",
  "components/document-editor/playground-diagrams.ts",
  "components/document-editor/playground-scenarios.ts",
  "components/document-editor/safe-code-block.ts",
  "components/document-editor/theme-toggle.tsx",
  "components/document-editor/toolbar-test-hooks.ts",
  "components/document-editor/use-document-editor-effects.ts",
  "components/document-editor/use-document-editor-ui-state.ts",
  "components/document-editor/use-media-file-upload.ts",
  "components/document-editor/use-toolbar-focus-handoff.ts",
  "components/editor-app",
  "components/find",
  "components/pwa",
  "components/smart-toolbar/action-button.tsx",
  "components/smart-toolbar/bubble",
  "components/smart-toolbar/coarse-pointer.ts",
  "components/smart-toolbar/collapse-menu-bodies.tsx",
  "components/smart-toolbar/collapse-menus.tsx",
  "components/smart-toolbar/color",
  "components/smart-toolbar/color-controls.tsx",
  "components/smart-toolbar/command-palette-host.tsx",
  "components/smart-toolbar/context-slot",
  "components/smart-toolbar/editor-surfaces.tsx",
  "components/smart-toolbar/font-size-stepper.tsx",
  "components/smart-toolbar/formats",
  "components/smart-toolbar/index.ts",
  "components/smart-toolbar/insert",
  "components/smart-toolbar/insert-menu.tsx",
  "components/smart-toolbar/lazy-menu.tsx",
  "components/smart-toolbar/lazy-surface.tsx",
  "components/smart-toolbar/list-control.tsx",
  "components/smart-toolbar/menu-bodies.ts",
  "components/smart-toolbar/palette",
  "components/smart-toolbar/row",
  "components/smart-toolbar/selection-bubble.tsx",
  "components/smart-toolbar/slash",
  "components/smart-toolbar/slash-menu-host.tsx",
  "components/smart-toolbar/status-pill.tsx",
  "components/smart-toolbar/type-icon.ts",
  "components/smart-toolbar/types.ts",
  "components/tab-bar",
  "components/tiptap-node",
  "components/tiptap-ui",
  "components/toc-sidebar",
  "components/ui",
  "components/word-count",
  "extensions",
  "hooks/use-synced-tabs.ts",
  "lib/closed-tabs-api.ts",
  "lib/slash-menu",
  "lib/tab-restore.ts",
];

/** JSX attributes whose value people read or hear. */
const UI_ATTRIBUTES = new Set([
  "alt",
  "aria-description",
  "aria-label",
  "aria-placeholder",
  "aria-roledescription",
  "aria-valuetext",
  "description",
  "emptyLabel",
  "hint",
  "label",
  "placeholder",
  "reason",
  "subtitle",
  "title",
  "tooltip",
]);

/** Object-literal fields whose value people read or hear. */
const UI_FIELDS = new Set([
  "ariaLabel",
  "description",
  "emptyLabel",
  "hint",
  "label",
  "message",
  "placeholder",
  "reason",
  "subtitle",
  "title",
  "tooltip",
]);

/** Calls whose first argument is read out or shown. */
const UI_CALLS = new Set(["announce", "toast"]);

/** Proper names and marks that read the same in every language. */
export const ALLOWED_TEXT = new Set([
  "Discord",
  "docs.plus",
  "GitHub",
  "Markdown",
  "Mermaid",
  "TinyDocy",
]);

const LETTER = /\p{L}/u;
const IGNORE = /i18n-ignore/;
const SOURCE = /\.tsx?$/;
const SKIP = /(^|\/)(node_modules|__snapshots__)\/|\.d\.ts$|\.test\.tsx?$/;

export interface Finding {
  readonly file: string;
  readonly line: number;
  readonly kind: "jsx-text" | "attribute" | "field" | "call";
  readonly text: string;
}

const reads = (text: string) => {
  const trimmed = text.trim();
  return LETTER.test(trimmed) && !ALLOWED_TEXT.has(trimmed);
};

/**
 * Calls that translate their argument: `t()`, and the registry render
 * boundary (`actionLabel`, `optionLabel`, `reasonText`), whose English
 * fallback is the data they are given.
 */
const TRANSLATING_CALLS = new Set([
  "t",
  "actionLabel",
  "optionLabel",
  "reasonText",
]);

/** Whether `node` sits inside a translating call. */
function insideT(node: ts.Node): boolean {
  for (let at = node.parent; at; at = at.parent) {
    if (
      ts.isCallExpression(at) &&
      ts.isIdentifier(at.expression) &&
      TRANSLATING_CALLS.has(at.expression.text)
    ) {
      return true;
    }
  }
  return false;
}

const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

/**
 * String-like literals an expression can evaluate to: the literal itself,
 * both sides of a ternary, `??` and `||` fallbacks and template text.
 * Comparison operands (`kind === "x"`) and call arguments are not values.
 */
function valueLiterals(expr: ts.Expression): ts.Node[] {
  if (ts.isParenthesizedExpression(expr)) return valueLiterals(expr.expression);
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return [expr];
  }
  if (ts.isTemplateExpression(expr)) return [expr];
  if (ts.isConditionalExpression(expr)) {
    return [...valueLiterals(expr.whenTrue), ...valueLiterals(expr.whenFalse)];
  }
  if (
    ts.isBinaryExpression(expr) &&
    !EQUALITY.has(expr.operatorToken.kind) &&
    expr.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken
  ) {
    return [...valueLiterals(expr.left), ...valueLiterals(expr.right)];
  }
  if (
    ts.isBinaryExpression(expr) &&
    expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
  ) {
    return valueLiterals(expr.right);
  }
  return [];
}

/** The text a literal shows: template pieces joined by spaces. */
function literalText(node: ts.Node): string {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isTemplateExpression(node)) {
    return [
      node.head.text,
      ...node.templateSpans.map((span) => span.literal.text),
    ].join(" ");
  }
  return "";
}

function propertyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return null;
}

/** Hard-coded interface text in one source file. */
export function scanSource(file: string, source: string): Finding[] {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const lines = source.split("\n");
  const findings: Finding[] = [];
  const ignored = (line: number) =>
    IGNORE.test(lines[line - 1] ?? "") || IGNORE.test(lines[line - 2] ?? "");
  const report = (node: ts.Node, kind: Finding["kind"], text: string) => {
    if (!reads(text) || insideT(node)) return;
    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    if (ignored(line)) return;
    findings.push({ file, line, kind, text: text.trim().replace(/\s+/g, " ") });
  };
  const reportValues = (expr: ts.Expression, kind: Finding["kind"]) => {
    for (const literal of valueLiterals(expr)) {
      report(literal, kind, literalText(literal));
    }
  };

  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) {
      report(node, "jsx-text", node.text);
    } else if (ts.isJsxAttribute(node) && node.initializer) {
      const name = node.name.getText(sf);
      if (UI_ATTRIBUTES.has(name)) {
        const init = node.initializer;
        if (ts.isStringLiteral(init)) report(init, "attribute", init.text);
        else if (ts.isJsxExpression(init) && init.expression) {
          reportValues(init.expression, "attribute");
        }
      }
    } else if (ts.isPropertyAssignment(node)) {
      const name = propertyName(node.name);
      if (name && UI_FIELDS.has(name)) reportValues(node.initializer, "field");
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee) &&
            ts.isIdentifier(callee.expression)
          ? callee.expression.text
          : null;
      const first = node.arguments[0];
      if (name && UI_CALLS.has(name) && first) reportValues(first, "call");
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return findings;
}

/** Source files under `paths` (files or folders), relative to `root`. */
export function sourceFilesUnder(
  root: string,
  paths: readonly string[],
): string[] {
  const files = new Set<string>();
  for (const path of paths) {
    const full = join(root, path);
    if (!existsSync(full)) continue;
    if (statSync(full).isFile()) {
      files.add(relative(root, full));
      continue;
    }
    for (const entry of readdirSync(full, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile() || !SOURCE.test(entry.name)) continue;
      files.add(relative(root, join(entry.parentPath, entry.name)));
    }
  }
  return [...files].filter((file) => !SKIP.test(file)).sort();
}

/** Hard-coded interface text in the given paths. */
export function scanPaths(root: string, paths: readonly string[]): Finding[] {
  return sourceFilesUnder(root, paths).flatMap((file) =>
    scanSource(file, readFileSync(join(root, file), "utf8")),
  );
}

export const formatFinding = (finding: Finding): string =>
  `${finding.file}:${finding.line}: ${finding.kind} ${JSON.stringify(finding.text)}`;

if (import.meta.main) {
  const root = join(import.meta.dir, "..", "..");
  const args = process.argv.slice(2);
  const findings = scanPaths(root, args.length ? args : MIGRATED_PATHS);
  for (const finding of findings) console.log(formatFinding(finding));
  console.log(`${findings.length} hard-coded string(s)`);
  if (!args.length && findings.length) process.exit(1);
}
