/**
 * The desktop release's SBOM (plan P3.1; architecture §7 "Supply chain").
 *
 *   bun scripts/desktop-sbom.ts --version 0.2.0-beta.1 --out dist/sbom.cdx.json
 *
 * Writes a CycloneDX 1.6 JSON document from `bun.lock`, with no third-party
 * tool: the app's production dependency closure (the root `dependencies`
 * and everything they resolve to, each with its lockfile SHA-512) plus the
 * Electron runtime the installers carry.
 *
 * What it counts, and why:
 * - The installers ship bundles (main, preload, workers, the exported
 *   renderer), so no `node_modules` folder exists to scan. The root
 *   production closure is a superset of what those bundles hold: server-only
 *   packages such as Hocuspocus are listed even though the desktop bundles
 *   leave them out. An SBOM that lists too much is safe; one that lists too
 *   little is not.
 * - Optional dependencies (platform binaries such as `@next/swc-*` and
 *   `sharp`) and optional peers are skipped: they are build or server tools,
 *   and the desktop app ships no npm native module (`npmRebuild: false`).
 * - Electron is a devDependency (electron-builder downloads the runtime) but
 *   ships in every installer, so it is listed on its own, without the
 *   install-time downloader it depends on and without a hash (the
 *   lockfile's is the npm wrapper's, not the runtime binary's).
 * - `bun patch`ed packages carry the patch file as a property.
 *
 * Deterministic for one lockfile: no serial number, and the timestamp comes
 * from `SOURCE_DATE_EPOCH` (the workflow sets the tagged commit's time).
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

/** One `packages` entry of a text `bun.lock` for an npm package. */
export type LockEntry = [
  id: string,
  registry: string,
  meta: {
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    optionalPeers?: string[];
  },
  integrity: string,
];

export interface Lockfile {
  workspaces: Record<
    string,
    {
      name?: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    }
  >;
  packages: Record<string, LockEntry>;
  patchedDependencies?: Record<string, string>;
}

export interface Component {
  type: "library" | "framework";
  "bom-ref": string;
  group?: string;
  name: string;
  version: string;
  purl: string;
  scope: "required";
  hashes?: { alg: "SHA-512"; content: string }[];
  properties?: { name: string; value: string }[];
}

export interface Sbom {
  bomFormat: "CycloneDX";
  specVersion: "1.6";
  version: 1;
  metadata: {
    timestamp: string;
    tools: { components: { type: "application"; name: string }[] };
    component: {
      type: "application";
      "bom-ref": string;
      name: string;
      version: string;
    };
  };
  components: Component[];
  dependencies: { ref: string; dependsOn: string[] }[];
}

const APP_REF = "tinydocy";
/** The runtime the installers carry, listed although it is a devDependency. */
export const RUNTIME_PACKAGES = ["electron"] as const;

/** `name@version` → its parts; scoped names keep their leading `@`. */
export const splitId = (id: string) => {
  const at = id.lastIndexOf("@");
  if (at <= 0) throw new Error(`bad package id ${id}`);
  return { name: id.slice(0, at), version: id.slice(at + 1) };
};

/** The package URL: `pkg:npm/%40scope/name@1.0.0` (purl-spec npm type). */
export const purlOf = (name: string, version: string) =>
  `pkg:npm/${name.replace(/^@/, "%40")}@${version}`;

/** `sha512-<base64>` → hex, as CycloneDX hashes are written. */
export const integrityToHex = (integrity: string): string | undefined => {
  const match = integrity.match(/^sha512-([A-Za-z0-9+/=]+)$/);
  return match ? Buffer.from(match[1], "base64").toString("hex") : undefined;
};

/**
 * Bun's lockfile keys a nested copy by its parent's key (`a/b/c` is the `c`
 * that `a/b` resolves to), and resolution walks up like Node's: the
 * parent's own copy first, then each ancestor's, then the hoisted one.
 */
export function resolveKey(
  packages: Lockfile["packages"],
  parentKey: string,
  dependency: string,
): string | undefined {
  const ancestors: string[] = [];
  if (parentKey) ancestors.push(parentKey);
  for (let i = parentKey.lastIndexOf("/"); i > 0; ) {
    const prefix = parentKey.slice(0, i);
    if (prefix in packages) ancestors.push(prefix);
    i = parentKey.lastIndexOf("/", i - 1);
  }
  for (const ancestor of ancestors) {
    const key = `${ancestor}/${dependency}`;
    if (key in packages) return key;
  }
  return dependency in packages ? dependency : undefined;
}

/** The lockfile keys `roots` need, and each key's resolved dependencies. */
export function closure(
  lock: Lockfile,
  roots: readonly string[],
): Map<string, string[]> {
  const edges = new Map<string, string[]>();
  const queue = roots.map((name) => {
    const key = resolveKey(lock.packages, "", name);
    if (!key) throw new Error(`${name} is not in bun.lock`);
    return key;
  });
  while (queue.length > 0) {
    const key = queue.pop() as string;
    if (edges.has(key)) continue;
    const [, , meta] = lock.packages[key];
    const optionalPeers = new Set(meta.optionalPeers ?? []);
    const wanted = [
      ...Object.keys(meta.dependencies ?? {}),
      ...Object.keys(meta.peerDependencies ?? {}).filter(
        (peer) => !optionalPeers.has(peer),
      ),
    ];
    const resolved: string[] = [];
    for (const dependency of wanted) {
      const child = resolveKey(lock.packages, key, dependency);
      // An unmet required peer is the consumer's business, not shipped code.
      if (!child) continue;
      resolved.push(child);
      queue.push(child);
    }
    edges.set(key, resolved);
  }
  return edges;
}

export function buildSbom(
  lock: Lockfile,
  options: { version: string; timestamp: string },
): Sbom {
  const root = lock.workspaces[""];
  const productionRoots = Object.keys(root.dependencies ?? {});
  const production = closure(lock, productionRoots);
  const runtime = RUNTIME_PACKAGES.map((name) => {
    const key = resolveKey(lock.packages, "", name);
    if (!key) throw new Error(`${name} is not in bun.lock`);
    return key;
  });

  const refOf = (key: string) => {
    const { name, version } = splitId(lock.packages[key][0]);
    return purlOf(name, version);
  };
  const patches = lock.patchedDependencies ?? {};

  const components = new Map<string, Component>();
  for (const key of [...production.keys(), ...runtime]) {
    const [id, , , integrity] = lock.packages[key];
    const { name, version } = splitId(id);
    const ref = purlOf(name, version);
    if (components.has(ref)) continue;
    const scoped = name.match(/^(@[^/]+)\/(.+)$/);
    const isRuntime = runtime.includes(key);
    // The runtime's lockfile hash is its npm downloader's, not the binary's.
    const hex = isRuntime ? undefined : integrityToHex(integrity);
    const component: Component = {
      type: isRuntime ? "framework" : "library",
      "bom-ref": ref,
      ...(scoped ? { group: scoped[1], name: scoped[2] } : { name }),
      version,
      purl: ref,
      scope: "required",
      ...(hex ? { hashes: [{ alg: "SHA-512" as const, content: hex }] } : {}),
    };
    if (patches[id]) {
      component.properties = [{ name: "bun:patch", value: patches[id] }];
    }
    components.set(ref, component);
  }

  const dependsOn = new Map<string, Set<string>>();
  for (const [key, children] of production) {
    const set = dependsOn.get(refOf(key)) ?? new Set();
    for (const child of children) set.add(refOf(child));
    dependsOn.set(refOf(key), set);
  }
  for (const key of runtime) dependsOn.set(refOf(key), new Set());
  const appDepends = [
    ...productionRoots.map((name) =>
      refOf(resolveKey(lock.packages, "", name) as string),
    ),
    ...runtime.map(refOf),
  ];

  const sorted = [...components.values()].sort((a, b) =>
    a["bom-ref"].localeCompare(b["bom-ref"]),
  );
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    version: 1,
    metadata: {
      timestamp: options.timestamp,
      tools: {
        components: [{ type: "application", name: "scripts/desktop-sbom.ts" }],
      },
      component: {
        type: "application",
        "bom-ref": APP_REF,
        name: "TinyDocy",
        version: options.version,
      },
    },
    components: sorted,
    dependencies: [
      { ref: APP_REF, dependsOn: [...new Set(appDepends)].sort() },
      ...[...dependsOn.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([ref, set]) => ({ ref, dependsOn: [...set].sort() })),
    ],
  };
}

/** `SOURCE_DATE_EPOCH` (seconds) as ISO 8601, or now. */
export const timestampFrom = (epoch: string | undefined, now = new Date()) =>
  epoch && /^\d+$/.test(epoch)
    ? new Date(Number(epoch) * 1000).toISOString()
    : now.toISOString();

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      version: { type: "string" },
      out: { type: "string" },
      lock: { type: "string", default: "bun.lock" },
    },
  });
  if (!values.version || !values.out) {
    console.error(
      "usage: bun scripts/desktop-sbom.ts --version <x.y.z> --out <file>",
    );
    return 2;
  }
  // Bun reads its text lockfile (JSON with trailing commas) as a module.
  const lock = (await import(path.resolve(values.lock))).default as Lockfile;
  const sbom = buildSbom(lock, {
    version: values.version,
    timestamp: timestampFrom(process.env.SOURCE_DATE_EPOCH),
  });
  writeFileSync(values.out, `${JSON.stringify(sbom, null, 2)}\n`);
  console.log(
    `[desktop-sbom] ${sbom.components.length} components → ${values.out}`,
  );
  return 0;
}

if (import.meta.main) process.exit(await main());
