/**
 * The full-ICU `t()` for lazy chunks (languages design §3.4). Components
 * import `t` from here, never from `message-format.ts`, which
 * `bun run i18n:extract` refuses outside `lib/i18n`.
 *
 * The engine (`message-format.ts`, 2,054 B gz) is fetched with
 * `import()`, so it is one chunk that every lazy surface importing this
 * module shares (the palette, the "/" menu, the word count) instead of
 * each carrying a copy (#404). The fetch starts when the surface's chunk
 * evaluates, and the surface's loader waits for {@link loadFormatter}
 * before the first render, so no status line ever shows a raw plural.
 * (Not a top-level `await`: Turbopack then hoists the editor chunk's
 * modules differently, about +800 B gz of first load.)
 *
 * The editor chunk never imports this module
 * (`tests/unit/i18n/editor-chunk-imports.test.ts`); `t-core.ts` covers
 * `{name}` alone, and `check.ts` keeps the `core` namespace to that.
 */
import type * as Engine from "@/lib/i18n/message-format";
import type { MessageValues } from "@/lib/i18n/message-format";
import {
  lookup,
  shouldIsolate,
  t as simpleT,
  uiLocale,
} from "@/lib/i18n/t-core";

export type {
  FormatOptions,
  MessageNode,
  MessageValues,
} from "@/lib/i18n/message-format";

let engine: typeof Engine | null = null;
let loading: Promise<void> | null = null;

/**
 * Loads the engine once; a failed fetch clears, so the next call (the
 * surface's next open) tries again. Surface loaders wait for it.
 */
export function loadFormatter(): Promise<void> {
  loading ??= import("@/lib/i18n/message-format").then(
    (module) => {
      engine = module;
    },
    (error: unknown) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

// Starts with the surface's chunk, so its loader rarely waits.
loadFormatter().catch(() => undefined);

/**
 * The full-ICU `t()` for lazy chunks: the active catalog's message, else
 * the English source, formatted in the interface locale.
 *
 * A translation that fails to parse (a hand-edited catalog that skipped
 * `bun run i18n:check`) renders the English instead of throwing during a
 * React render. The engine caches only successful parses, so such a
 * message is parsed again on each call until it is fixed. English itself
 * can't fail: `check.ts` parses every English message.
 *
 * Before the engine is in (a loader that skipped {@link loadFormatter}),
 * it formats like `t-core`, `{name}` alone, rather than throw: a plural
 * or select message then shows its raw ICU text (and warns in
 * development), so every surface's loader must await the engine first.
 */
export function t(
  key: string,
  english: string,
  values: MessageValues = {},
): string {
  if (!engine) {
    if (process.env.NODE_ENV === "development") {
      console.warn(`i18n: "${key}" formatted before loadFormatter()`);
    }
    return simpleT(key, english, values as Record<string, string>);
  }
  const options = { isolate: shouldIsolate() };
  const translated = lookup(key);
  if (translated !== undefined) {
    try {
      return engine.formatMessage(translated, values, uiLocale(), options);
    } catch (error) {
      if (!(error instanceof engine.MessageSyntaxError)) throw error;
      if (process.env.NODE_ENV === "development") {
        console.warn(`i18n: "${key}" is not valid ICU; showing English`);
      }
    }
  }
  return engine.formatMessage(english, values, uiLocale(), options);
}
