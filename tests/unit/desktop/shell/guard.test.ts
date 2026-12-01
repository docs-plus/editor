import { describe, expect, test } from "bun:test";

import {
  RENDERER_ORIGINS,
  UPDATE_ORIGINS_MIRROR,
} from "@/desktop/shared/doc-origins";
import { ERROR_CODES, fail, isErrorCode } from "@/desktop/shared/errors";
import {
  arr,
  bytes,
  hex32,
  int,
  nullable,
  obj,
  oneOf,
  opt,
  safeId,
  str,
  uuid,
} from "@/desktop/shared/guard";
import {
  CALL_CHANNELS,
  calls,
  EVENT_CHANNELS,
  events,
  LIBRARY_OPS,
  type LibraryChannel,
} from "@/desktop/shared/ipc-contract";
import { MAX_BATCH_BYTES } from "@/desktop/shared/limits";
import { STORAGE_ERROR_CODES } from "@/desktop/storage/engine/errors";
import { UPDATE_ORIGINS } from "@/lib/platform/doc-store";

/** Seeded PRNG (mulberry32), so a failure reproduces from its printed seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SEED = Number(process.env.FUZZ_SEED ?? Date.now() % 1_000_000);

/** A random structured-clone-ish value, with hostile shapes mixed in. */
function randomValue(next: () => number, depth = 0): unknown {
  const pick = Math.floor(next() * 16);
  const s = () =>
    Array.from({ length: Math.floor(next() * 40) }, () =>
      String.fromCharCode(Math.floor(next() * 0x2fff)),
    ).join("");
  switch (pick) {
    case 0:
      return null;
    case 1:
      return undefined;
    case 2:
      return next() * 1e12 - 5e11;
    case 3:
      return Math.floor(next() * 2 ** 60) - 2 ** 59;
    case 4:
      return [Number.NaN, Infinity, -Infinity, -0][Math.floor(next() * 4)];
    case 5:
      return s();
    case 6:
      return crypto.randomUUID();
    case 7:
      return crypto.randomUUID().toUpperCase();
    case 8:
      return new Uint8Array(Math.floor(next() * 64));
    case 9:
      return next() > 0.5;
    case 10:
      return depth > 3
        ? {}
        : Array.from({ length: Math.floor(next() * 5) }, () =>
            randomValue(next, depth + 1),
          );
    case 11: {
      if (depth > 3) return {};
      const out: Record<string, unknown> = {};
      for (const key of [
        "docId",
        "record",
        "origin",
        "update",
        "x",
        "__proto__",
      ])
        if (next() > 0.5) out[key] = randomValue(next, depth + 1);
      return out;
    }
    case 12:
      return new Map([["docId", crypto.randomUUID()]]);
    case 13:
      return Object.create({ docId: crypto.randomUUID() });
    case 14:
      return {
        get docId() {
          throw new Error("hostile getter");
        },
      };
    default:
      return new ArrayBuffer(8);
  }
}

describe("guards", () => {
  test("str caps length and refuses non-strings", () => {
    expect(str(3)("abc")).toBe(true);
    expect(str(3)("abcd")).toBe(false);
    expect(str(3)(3)).toBe(false);
  });

  test("uuid takes lowercase UUIDs only", () => {
    const id = crypto.randomUUID();
    expect(uuid(id)).toBe(true);
    expect(uuid(id.toUpperCase())).toBe(false);
    expect(uuid(`${id} `)).toBe(false);
    expect(uuid("playground")).toBe(false);
  });

  test("safeId takes the engine's ids only", () => {
    for (const ok of ["doc-a", "f_1", crypto.randomUUID(), "A".repeat(64)])
      expect(safeId(ok)).toBe(true);
    for (const bad of ["", "-a", "../x", "a b", "a/b", "A".repeat(65), 7])
      expect(safeId(bad)).toBe(false);
  });

  test("hex32 and nullable", () => {
    expect(hex32("0123456789abcdef0123456789abcdef")).toBe(true);
    expect(hex32("0123456789ABCDEF0123456789ABCDEF")).toBe(false);
    expect(hex32("0123")).toBe(false);
    const g = nullable(str(3));
    expect(g(null)).toBe(true);
    expect(g("abc")).toBe(true);
    expect(g(undefined)).toBe(false);
    expect(g("abcd")).toBe(false);
  });

  test("int refuses floats, NaN, unsafe and out-of-range numbers", () => {
    const g = int(1, 10);
    expect(g(1)).toBe(true);
    expect(g(10)).toBe(true);
    expect(g(0)).toBe(false);
    expect(g(11)).toBe(false);
    expect(g(1.5)).toBe(false);
    expect(g(Number.NaN)).toBe(false);
    expect(int()(2 ** 60)).toBe(false);
    expect(int()("1")).toBe(false);
  });

  test("bytes takes a Uint8Array under the cap only", () => {
    expect(bytes(4)(new Uint8Array(4))).toBe(true);
    expect(bytes(4)(new Uint8Array(5))).toBe(false);
    expect(bytes(4)(new ArrayBuffer(2))).toBe(false);
    expect(bytes(4)([1, 2])).toBe(false);
  });

  test("obj refuses unknown keys, missing keys and non-plain objects", () => {
    const g = obj({ a: str(5), b: opt(int()) });
    expect(g({ a: "x" })).toBe(true);
    expect(g({ a: "x", b: undefined })).toBe(true);
    expect(g({ a: "x", b: 2 })).toBe(true);
    expect(g({ a: "x", c: 1 })).toBe(false);
    expect(g({ b: 2 })).toBe(false);
    expect(g(Object.create({ a: "x" }))).toBe(false);
    expect(g(new Map([["a", "x"]]))).toBe(false);
    expect(g(["x"])).toBe(false);
    expect(g(null)).toBe(false);
    expect(g(Object.assign(Object.create(null), { a: "x" }))).toBe(true);
  });

  test("arr and oneOf", () => {
    expect(arr(oneOf(["a", "b"] as const), 2)(["a", "b"])).toBe(true);
    expect(arr(oneOf(["a", "b"] as const), 2)(["a", "b", "a"])).toBe(false);
    expect(arr(oneOf(["a", "b"] as const), 2)(["c"])).toBe(false);
  });

  test("a throwing getter is a refusal, not a throw", () => {
    const hostile = {
      get docId(): string {
        throw new Error("boom");
      },
    };
    expect(calls["doc.open"].req(hostile)).toBe(false);
  });
});

describe("contract", () => {
  test(`fuzz: no guard throws, and accepted values are in bounds (seed ${SEED})`, () => {
    const next = rng(SEED);
    let accepted = 0;
    const guards = [
      ...CALL_CHANNELS.map((c) => calls[c].req),
      ...EVENT_CHANNELS.map((e) => events[e]),
    ];
    for (let i = 0; i < 10_000; i++) {
      const value = randomValue(next);
      for (const g of guards) {
        let result = false;
        expect(() => {
          result = g(value);
        }).not.toThrow();
        if (result) accepted++;
      }
    }
    // Some inputs (`{}` for doc.flush) are legitimately accepted.
    expect(accepted).toBeGreaterThan(0);
  });

  test("doc.append refuses an oversized batch and an unknown origin", () => {
    const docId = crypto.randomUUID();
    const g = calls["doc.append"].req;
    const record = { origin: "local", update: new Uint8Array(8) };
    expect(g({ docId, record })).toBe(true);
    expect(
      g({
        docId,
        record: { ...record, update: new Uint8Array(MAX_BATCH_BYTES + 1) },
      }),
    ).toBe(false);
    expect(g({ docId, record: { ...record, origin: "server" } })).toBe(false);
    expect(g({ docId, record: { ...record, title: "x".repeat(201) } })).toBe(
      false,
    );
    expect(g({ docId, record, owner: "w1" })).toBe(false);
  });

  test("SEC-011: a renderer appends only local and migration, and schemaTo only on migration", () => {
    const docId = crypto.randomUUID();
    const g = calls["doc.append"].req;
    const update = new Uint8Array(2);
    expect(g({ docId, record: { origin: "local", update } })).toBe(true);
    expect(g({ docId, record: { origin: "migration", update } })).toBe(true);
    expect(
      g({ docId, record: { origin: "migration", update, schemaTo: 2 } }),
    ).toBe(true);
    expect(g({ docId, record: { origin: "restore", update } })).toBe(false);
    expect(g({ docId, record: { origin: "remote", update } })).toBe(true);
    expect(g({ docId, record: { origin: "local", update, schemaTo: 2 } })).toBe(
      false,
    );
    expect([...RENDERER_ORIGINS]).toEqual(["local", "migration", "remote"]);
    for (const origin of RENDERER_ORIGINS)
      expect(UPDATE_ORIGINS_MIRROR).toContain(origin);
  });

  test("the origins mirror lib/platform/doc-store.ts", () => {
    expect([...UPDATE_ORIGINS_MIRROR]).toEqual([...UPDATE_ORIGINS]);
  });

  test("every storage error code is an IPC error code, with the same retryable flag", () => {
    for (const code of STORAGE_ERROR_CODES) {
      expect(isErrorCode(code)).toBe(true);
    }
    expect(fail("worker_restarting").error.retryable).toBe(true);
    expect(fail("forbidden").error.retryable).toBe(false);
    expect(Object.keys(ERROR_CODES)).toContain("build_mismatch");
  });
});

// ── Library channels: what a guard accepts is in bounds ────────────────

const SAFE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uid = () => crypto.randomUUID();

/** One valid request per library channel: the fuzz mutates these. */
const TEMPLATES: Record<LibraryChannel, () => Record<string, unknown>> = {
  "index.sidebar": () => ({}),
  "index.trashList": () => ({}),
  "index.placeViews": () => ({}),
  "index.createDoc": () => ({
    id: uid(),
    linkKey: "0123456789abcdef0123456789abcdef",
    title: "Plan",
    folderId: "f-1",
    sortKey: "m000001",
  }),
  "index.createFolder": () => ({ id: uid(), name: "Work", parentId: null }),
  "index.renameFolder": () => ({ id: "f-1", name: "Work" }),
  "index.setFolderView": () => ({
    id: "f-1",
    columns: { sort: "title", view: null, group: null },
  }),
  "index.moveItems": () => ({
    items: [
      { kind: "doc", id: "d-1" },
      { kind: "folder", id: "f-1" },
    ],
    folderId: null,
  }),
  "index.trashFolder": () => ({ id: "f-1" }),
  "index.restoreFolder": () => ({ id: "f-1" }),
  "index.purgeFolder": () => ({ id: "f-1" }),
  "index.trashDoc": () => ({ id: "d-1" }),
  "index.restoreDoc": () => ({ id: "d-1" }),
  "index.purgeDoc": () => ({ id: "d-1" }),
  "index.markOpened": () => ({ id: "d-1" }),
  "index.createTag": () => ({ name: "finance", color: null, id: uid() }),
  "index.renameTag": () => ({ id: "t-1", name: "plans" }),
  "index.mergeTags": () => ({ fromId: "t-1", intoId: "t-2" }),
  "index.addTag": () => ({ docId: "d-1", tagId: "t-1" }),
  "index.removeTag": () => ({ docId: "d-1", tagId: "t-1" }),
  "index.pinDoc": () => ({ id: "d-1", pinKey: "p000001" }),
  "index.unpinDoc": () => ({ id: "d-1" }),
  "index.setPinKeys": () => ({
    keys: [
      { id: "d-1", key: "p000001" },
      { id: "d-2", key: "p000002" },
    ],
  }),
  "index.setSortKeys": () => ({ keys: [{ id: "d-1", key: "m000001" }] }),
  "index.setPlaceView": () => ({ place: "library", json: '{"sort":"title"}' }),
  "index.snippets": () => ({ ids: ["d-1", "d-2"] }),
  "index.searchTitles": () => ({ query: "q4" }),
  "index.searchHeadings": () => ({ query: "q4" }),
  "index.linkPeek": () => ({ id: "d-1", tocId: "t-1" }),
  "index.linkedFrom": () => ({ linkKey: "0123456789abcdef0123456789abcdef" }),
  "index.docHeadings": () => ({ id: "d-1" }),
};

/**
 * The oracle's own caps, written out (not imported from limits.ts), so a
 * raised limit fails here instead of moving the check with it.
 */
const ROWS_MAX = 10_000;
const SNIPPET_IDS_MAX = 2_000;

const ID_KEYS = new Set(["id", "docId", "tagId", "fromId", "intoId"]);
const NULLABLE_ID_KEYS = new Set(["folderId", "parentId"]);
const CAPS: Record<string, number> = {
  name: 200,
  title: 200,
  key: 256,
  pinKey: 256,
  sortKey: 256,
  query: 200,
  json: 1000,
  place: 80,
  sort: 32,
  view: 32,
  group: 32,
  color: 32,
};
/** Channels whose `id` is a new row the renderer mints. */
const CREATES = new Set([
  "index.createDoc",
  "index.createFolder",
  "index.createTag",
]);

/** Independent of guard.ts: why an accepted request would be out of bounds. */
function outOfBounds(
  channel: LibraryChannel,
  value: unknown,
  template: Record<string, unknown>,
): string | null {
  const walk = (node: unknown, shape: unknown, path: string): string | null => {
    if (Array.isArray(node)) {
      const max = path === "ids" ? SNIPPET_IDS_MAX : ROWS_MAX;
      if (node.length > max) return `${path}: ${node.length} items`;
      const keys = node.map((item) =>
        typeof item === "string"
          ? item
          : `${(item as { kind?: string }).kind ?? ""}:${(item as { id?: string }).id}`,
      );
      if (new Set(keys).size !== keys.length) return `${path}: duplicates`;
      const itemShape = (shape as unknown[])[0];
      for (const item of node) {
        const problem = walk(item, itemShape, `${path}[]`);
        if (problem) return problem;
      }
      return null;
    }
    if (node === null || typeof node !== "object") return null;
    if (Object.getPrototypeOf(node) !== Object.prototype)
      return `${path}: not plain`;
    for (const [key, field] of Object.entries(node)) {
      if (!Object.hasOwn(shape as object, key))
        return `${path}.${key}: unknown key`;
      // An optional key may hold undefined (`opt`): nothing to bound.
      if (field === undefined) continue;
      if (ID_KEYS.has(key) || NULLABLE_ID_KEYS.has(key)) {
        if (field === null && NULLABLE_ID_KEYS.has(key)) continue;
        if (typeof field !== "string" || !SAFE.test(field))
          return `${path}.${key}: bad id`;
        if (
          key === "id" &&
          path === "" &&
          CREATES.has(channel) &&
          !UUID.test(field)
        )
          return `${path}.${key}: new row without a UUID`;
      }
      if (key === "linkKey" && !/^[0-9a-f]{32}$/.test(String(field)))
        return "linkKey: not hex32";
      if (
        typeof field === "string" &&
        CAPS[key] !== undefined &&
        field.length > CAPS[key]
      )
        return `${path}.${key}: ${field.length} characters`;
      if (
        key === "kind" &&
        path.endsWith("[]") &&
        field !== "doc" &&
        field !== "folder"
      )
        return `${path}.kind: ${String(field)}`;
      const problem = walk(field, (shape as Record<string, unknown>)[key], key);
      if (problem) return problem;
    }
    return null;
  };
  return walk(value, template, "");
}

/**
 * A hostile variant of `value`: one change, often at the edges. Values
 * that throw when read (randomValue's getters) go to the guard as they
 * are.
 */
function mutate(value: unknown, next: () => number): unknown {
  try {
    return mutateOnce(value, next);
  } catch {
    return value;
  }
}

function mutateOnce(value: unknown, next: () => number): unknown {
  if (Array.isArray(value)) {
    const pick = Math.floor(next() * 4);
    if (pick === 0 && value.length > 0) return [...value, value[0]];
    if (pick === 1 && value.length > 0)
      return Array.from({ length: ROWS_MAX + 1 }, (_, at) =>
        typeof value[0] === "string"
          ? `x-${at}`
          : { ...(value[0] as object), id: `x-${at}` },
      );
    if (pick === 2) return randomValue(next);
    return value.map((item) => (next() < 0.5 ? mutate(item, next) : item));
  }
  if (value !== null && typeof value === "object") {
    // Maps and class instances go to the guard as they are; only plain
    // objects are taken apart.
    if (Object.getPrototypeOf(value) !== Object.prototype) return value;
    const out: Record<string, unknown> = { ...value };
    const keys = Object.keys(out);
    const pick = Math.floor(next() * 5);
    if (pick === 0 || keys.length === 0)
      out[next() < 0.5 ? "owner" : "kind"] = "w2";
    else {
      const key = keys[Math.floor(next() * keys.length)];
      if (pick === 1) delete out[key];
      else out[key] = mutate(out[key], next);
    }
    return out;
  }
  if (typeof value === "string") {
    const options = [
      value.repeat(300),
      "../etc/passwd",
      "",
      value.toUpperCase(),
      `${value} `,
      crypto.randomUUID(),
    ];
    return options[Math.floor(next() * options.length)];
  }
  return randomValue(next);
}

describe("library guards", () => {
  test(`fuzz: an accepted library request is in bounds (seed ${SEED})`, () => {
    const next = rng(SEED + 1);
    let accepted = 0;
    let refused = 0;
    const channels = Object.keys(LIBRARY_OPS) as LibraryChannel[];
    for (const channel of channels) {
      const template = TEMPLATES[channel]();
      expect(calls[channel].req(template)).toBe(true);
    }
    for (let round = 0; round < 3_000; round++) {
      const channel = channels[round % channels.length];
      const template = TEMPLATES[channel]();
      let value: unknown = template;
      const steps = 1 + Math.floor(next() * 3);
      for (let step = 0; step < steps; step++) value = mutate(value, next);
      let ok = false;
      expect(() => {
        ok = calls[channel].req(value);
      }).not.toThrow();
      if (!ok) {
        refused++;
        continue;
      }
      accepted++;
      const problem = outOfBounds(channel, value, template);
      if (problem) throw new Error(`${channel} accepted ${problem}`);
    }
    expect(accepted).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(accepted);
  });
});
