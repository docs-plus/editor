/**
 * Import boundaries (desktop architecture §3.3). Imports are read with
 * `Bun.Transpiler().scanImports()` (type-only imports are dropped, as at
 * runtime) and followed transitively through relative and `@/` paths.
 *
 * Rows checked so far: the storage engine, the storage worker, main,
 * the preload, `desktop/shared` and `lib/platform/desktop`. The renderer
 * rows come with DesktopRoot (P2.4b).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../..");
const transpilers = {
  ts: new Bun.Transpiler({ loader: "ts" }),
  tsx: new Bun.Transpiler({ loader: "tsx" }),
};

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path));
    else if (/\.tsx?$/.test(entry) && !entry.endsWith(".d.ts")) out.push(path);
  }
  return out;
}

function resolveLocal(from: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) base = join(ROOT, specifier.slice(2));
  else if (specifier.startsWith(".")) base = resolve(dirname(from), specifier);
  else return null;
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ])
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  throw new Error(`cannot resolve ${specifier} from ${relative(ROOT, from)}`);
}

/** Every module `entry` reaches at runtime: local files and bare specifiers. */
function reach(
  entries: string[],
  /** Files reached but not followed (a boundary owned by other rules). */
  stopAt: (file: string) => boolean = () => false,
): {
  files: Set<string>;
  bare: Map<string, string>;
} {
  const files = new Set<string>();
  const bare = new Map<string, string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (files.has(file)) continue;
    files.add(file);
    // Stylesheets (the web library reaches the editor's SCSS) import no code.
    if (!/\.tsx?$/.test(file) || stopAt(file)) continue;
    const transpiler = file.endsWith(".tsx") ? transpilers.tsx : transpilers.ts;
    for (const { path } of transpiler.scanImports(readFileSync(file, "utf8"))) {
      const local = resolveLocal(file, path);
      if (local) queue.push(local);
      else if (!bare.has(path)) bare.set(path, relative(ROOT, file));
    }
  }
  return { files, bare };
}

const rel = (path: string) => relative(ROOT, path).split("\\").join("/");

describe("desktop/storage/engine", () => {
  const { files, bare } = reach(
    filesUnder(join(ROOT, "desktop/storage/engine")),
  );

  test("imports no electron, node:*, bun:*, React or Tiptap", () => {
    const banned = [...bare.entries()].filter(
      ([spec]) =>
        /^(electron|node:|bun:|react|react-dom|@tiptap\/)/.test(spec) ||
        /^(fs|path|os|worker_threads|child_process)$/.test(spec),
    );
    expect(banned).toEqual([]);
  });

  // The pure normalizer core and the tag-name key (offline revision §3.2):
  // the engine writes title_key and name_key with them (amended in §3.3).
  // `DERIVE_VERSION`, a constant: a mismatch at open resets derivation
  // (offline revision §3.2, §4.5; LK4a). The image checks: magic bytes and
  // header sizes, pure, and the limits they read (image store §3.2, P2.6b);
  // the asset-ref scanner GC shares with the web library (W11).
  const ENGINE_LIB = [
    "lib/search/normalize.ts",
    "lib/library/tag-rules.ts",
    "lib/links/derive-version.ts",
    "lib/assets/sniff.ts",
    "lib/assets/limits.ts",
    "lib/assets/asset-ref.ts",
    // Version labels are cleaned like any display text (P4.0).
    "lib/clean-text.ts",
    // `library.json` v1 (LJ1), pure: Export all, Restore from backup and the
    // backup mirror (P2.9b) read and write it in the worker.
    "lib/library-format/fields.ts",
    "lib/library-format/read.ts",
    "lib/library-format/rows.ts",
    "lib/library-format/schema.ts",
    "lib/library-format/validate.ts",
    "lib/library-format/write.ts",
    "lib/library/folder-rules.ts",
    // Duplicate leaves comments out and the consent window counts them
    // (comments §6.4): Yjs only, no DOM.
    "lib/comments/copies.ts",
  ];

  test("stays inside desktop/storage/engine, but for the pure key functions", () => {
    const outside = [...files]
      .map(rel)
      .filter((file) => !file.startsWith("desktop/storage/engine/"))
      .filter((file) => !ENGINE_LIB.includes(file));
    expect(outside).toEqual([]);
  });
});

// Architecture §3.3: main and storage may reach only these parts of lib/.
const LIB_ALLOWED = [
  /^lib\/security\/content-security-policy\.ts$/,
  // Its one import: the GA host lists, pure constants.
  /^lib\/analytics-config\.ts$/,
  /^lib\/doc-migrations\//,
  /^lib\/prefs\/schema\.ts$/,
  /^lib\/comments\/validate\.ts$/,
  // Comments left out of a Duplicate and counted for consent (Yjs only).
  /^lib\/comments\/copies\.ts$/,
  /^lib\/assets\//,
  // Pure name lists the import guard checks against (amended in §3.3).
  /^lib\/schema-names\.ts$/,
  // The normalizer core and tag keys (offline revision §3.2).
  /^lib\/search\/normalize\.ts$/,
  // Display-text cleaning and the F2 identity rules, pure: version labels
  // and `identity.set` (P4.0).
  /^lib\/clean-text\.ts$/,
  /^lib\/identity-rules\.ts$/,
  // The HKDF label registry: main derives share tokens (P4.4a, seam S1c).
  /^lib\/crypto\/labels\.ts$/,
  /^lib\/library\/tag-rules\.ts$/,
  // The derive version, a constant (LK4a).
  /^lib\/links\/derive-version\.ts$/,
  // The share deep link and fragment grammar the argv filter reads (S5b),
  // and the share asset wire contract main uploads and downloads with
  // (P4.4d): constants and path builders, no imports.
  /^lib\/sharing\/(deep-link|link|share-name|share-assets-contract)\.ts$/,
  // The share client main and the web library share (W10): fetch, keys and
  // the library port; no React, no Node or Bun APIs.
  /^lib\/sharing\/(share-client|share-keys|share-web-tokens)\.ts$/,
  // The `.tinydoc` codec (P2.8b): main wraps exports, backups write it.
  // Its asset reader verifies an import's images (P2.8+).
  /^lib\/tinydoc\/(format|assets)\.ts$/,
  // IM1: import kinds and per-file caps (pure tables) and the short date
  // the backup sheet and the import report share. Never the engine.
  /^lib\/import\/(manifest|dates)\.ts$/,
  // Export image names, links and data URLs, pure (P2.8+).
  /^lib\/export\/export-images\.ts$/,
  // `library.json` v1 (LJ1), pure, and the folder depth its reader checks.
  /^lib\/library-format\//,
  /^lib\/library\/folder-rules\.ts$/,
  // Safe file names for the backup folder and exports (architecture §5.4
  // `filenames.ts`), and the text cleaner they use. Pure.
  /^lib\/filenames\.ts$/,
  /^lib\/clean-text\.ts$/,
  // The app keymap (OB2): the menus' accelerators, pure data.
  /^lib\/app-keymap\.ts$/,
];

describe("desktop/storage", () => {
  test("reaches lib/ only through the allowlist, and never React", () => {
    const { files, bare } = reach(filesUnder(join(ROOT, "desktop/storage")));
    const libFiles = [...files]
      .map(rel)
      .filter((file) => file.startsWith("lib/"))
      .filter((file) => !LIB_ALLOWED.some((pattern) => pattern.test(file)));
    expect(libFiles).toEqual([]);
    expect([...bare.keys()].filter((spec) => /^react/.test(spec))).toEqual([]);
  });

  test("never imports bun:* (it runs inside Electron)", () => {
    const { bare } = reach(filesUnder(join(ROOT, "desktop/storage")));
    expect([...bare.keys()].filter((spec) => spec.startsWith("bun:"))).toEqual(
      [],
    );
  });
});

describe("desktop/backup-thread", () => {
  // The readable backups' Markdown thread: the headless serializer runs
  // here, in its own bundle, never in main (architecture §3.3).
  const { files, bare } = reach(
    filesUnder(join(ROOT, "desktop/backup-thread")),
  );

  test("never imports React, bun:*, Electron or the renderer's code", () => {
    expect(
      [...bare.keys()].filter((spec) => /^(react|bun:|electron$)/.test(spec)),
    ).toEqual([]);
    expect(
      [...files]
        .map(rel)
        .filter((file) => /^(app|components|hooks|desktop\/main)\//.test(file)),
    ).toEqual([]);
  });

  test("main takes only its protocol's types, never its code", () => {
    const main = reach(filesUnder(join(ROOT, "desktop/main")));
    expect(
      [...main.files]
        .map(rel)
        .filter((file) => file.startsWith("desktop/backup-thread/")),
    ).toEqual([]);
  });
});

describe("lib/platform/desktop", () => {
  test("never imports desktop/main, preload or storage", () => {
    const { files } = reach(filesUnder(join(ROOT, "lib/platform/desktop")));
    const crossing = [...files]
      .map(rel)
      .filter((file) => /^desktop\/(main|preload|storage)\//.test(file));
    expect(crossing).toEqual([]);
  });
});

describe("desktop/main", () => {
  const { files, bare } = reach(filesUnder(join(ROOT, "desktop/main")));

  test("reaches lib/ only through the allowlist, and never React or bun:*", () => {
    const libFiles = [...files]
      .map(rel)
      .filter((file) => file.startsWith("lib/"))
      .filter((file) => !LIB_ALLOWED.some((pattern) => pattern.test(file)));
    expect(libFiles).toEqual([]);
    expect(
      [...bare.keys()].filter((spec) => /^(react|bun:|@tiptap\/)/.test(spec)),
    ).toEqual([]);
  });

  test("never imports the renderer's code", () => {
    const renderer = [...files]
      .map(rel)
      .filter((file) => /^(app|components|hooks)\//.test(file));
    expect(renderer).toEqual([]);
  });
});

describe("desktop/preload", () => {
  const { files, bare } = reach(filesUnder(join(ROOT, "desktop/preload")));

  test("imports only desktop/shared and electron", () => {
    const outside = [...files]
      .map(rel)
      .filter((file) => !/^desktop\/(preload|shared)\//.test(file));
    expect(outside).toEqual([]);
    expect([...bare.keys()]).toEqual(["electron"]);
  });
});

describe("desktop/shared", () => {
  test("imports nothing outside itself", () => {
    const { files, bare } = reach(filesUnder(join(ROOT, "desktop/shared")));
    const outside = [...files]
      .map(rel)
      .filter((file) => !file.startsWith("desktop/shared/"));
    expect(outside).toEqual([]);
    expect([...bare.keys()]).toEqual([]);
  });
});

// The web library (web library §5.4, §7.3): its route, the shared library
// UI and the web adapters never reach the sandbox's socket, tab list,
// connection state, offline cache or analytics, so My documents opens no
// socket and sends nothing. The shared editor is its own boundary: it
// calls `trackEvent`, which does nothing unless gtag is loaded, and gtag
// never loads on the library (`isLibrarySurface`, the route e2e).
//
// Sharing (W10) is the one exception, in its own lazy chunk behind
// `NEXT_PUBLIC_LIBRARY_SHARING`: it opens a share's socket (the Hocuspocus
// provider), and still never the sandbox's session, tabs or analytics.
const SHARE_CHUNK = [
  /^components\/library-web\/share\//,
  /^lib\/platform\/web\/library\/library-sharing\.ts$/,
];
const isShareChunk = (file: string) =>
  SHARE_CHUNK.some((rule) => rule.test(rel(file)));

describe("web library", () => {
  const entries = [
    ...filesUnder(join(ROOT, "app/(library)")),
    ...filesUnder(join(ROOT, "components/library")),
    ...filesUnder(join(ROOT, "components/library-web")),
    ...filesUnder(join(ROOT, "lib/platform/web/library")),
  ].filter((file) => !isShareChunk(file));
  const banned = [
    /^lib\/collab-session\.ts$/,
    /^hooks\/use-synced-tabs\.ts$/,
    /^hooks\/use-connection-state\.ts$/,
    /^lib\/offline\//,
    /^lib\/analytics[^/]*\.ts$/,
    /^components\/analytics\//,
  ];

  const editor = (file: string) =>
    rel(file).startsWith("components/document-editor/");

  test("imports no collab-session, tab list, connection state, offline cache or analytics", () => {
    const { files } = reach(
      entries,
      (file) => editor(file) || isShareChunk(file),
    );
    const reached = [...files]
      .map(rel)
      .filter((file) => banned.some((rule) => rule.test(file)));
    expect(reached).toEqual([]);
  });

  test("reaches no collab-session or Hocuspocus provider, through the editor too", () => {
    const { files, bare } = reach(entries, isShareChunk);
    expect(
      [...files]
        .map(rel)
        .filter((file) =>
          /collab-session|use-synced-tabs|use-connection-state|lib\/offline\//.test(
            file,
          ),
        ),
    ).toEqual([]);
    expect(
      [...bare.keys()].filter((spec) => spec.includes("hocuspocus")),
    ).toEqual([]);
  });

  test("sharing reaches the share socket only: no sandbox session, tabs, cache or analytics", () => {
    const { files, bare } = reach(
      [
        ...filesUnder(join(ROOT, "components/library-web/share")),
        join(ROOT, "lib/platform/web/library/library-sharing.ts"),
      ],
      editor,
    );
    const reached = [...files]
      .map(rel)
      .filter((file) => banned.some((rule) => rule.test(file)))
      // The sync code's shared clock helpers (pure, no storage): never the
      // sandbox's IndexedDB cache itself.
      .filter((file) => file !== "lib/offline/local-doc-store.ts")
      // Reached through `acknowledged-clocks.ts` (#472), whose owner checks
      // the share session uses. Only `deviceClocks` reads or writes the
      // device's sent records, and the share session passes a plain Map
      // and never binds one, so it touches no `tinydocy-sent/` key.
      .filter((file) => file !== "lib/offline/sent-record.ts");
    expect(reached).toEqual([]);
    expect(
      [...bare.keys()].filter((spec) => spec.includes("hocuspocus")),
    ).toEqual(["@hocuspocus/provider"]);
  });
});
