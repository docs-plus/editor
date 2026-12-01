import { afterEach, describe, expect, it, mock } from "bun:test";

import * as realLoaders from "@/locales/loaders";

/** Test-only locales, so no other file's catalogs change. */
const LOCALE = "x-lazy";
const RETRY_LOCALE = "x-retry";
const calls: string[] = [];
let failNext = false;

mock.module("@/locales/loaders", () => ({
  ...realLoaders,
  CATALOG_LOADERS: {
    ...realLoaders.CATALOG_LOADERS,
    [LOCALE]: {
      slash: async () => {
        calls.push("catalog:slash");
        if (failNext) {
          failNext = false;
          throw new Error("offline");
        }
        return {
          default: { "slash.heading": { text: "سرفصل", src: "00000000" } },
        };
      },
      menus: async () => {
        calls.push("catalog:menus");
        return { default: { "menus.blockquote": { text: "نقل", src: "0" } } };
      },
    },
    [RETRY_LOCALE]: {
      find: async () => {
        calls.push("catalog:find");
        if (failNext) {
          failNext = false;
          throw new Error("offline");
        }
        return { default: { "find.next": { text: "بعدی", src: "0" } } };
      },
    },
  },
}));

const { catalogTexts, lazyWithMessages, loadMessages } = await import(
  "@/lib/i18n/lazy-messages"
);
const { lookup, setUiLocale } = await import("@/lib/i18n/t-core");

afterEach(() => {
  setUiLocale("en");
  calls.length = 0;
});

/** A surface chunk that resolves when told to. */
function surface() {
  let resolve!: (value: { name: string }) => void;
  const promise = new Promise<{ name: string }>((done) => {
    resolve = done;
  });
  const importer = () => {
    calls.push("surface");
    return promise;
  };
  return { importer, resolve };
}

describe("lazyWithMessages (languages design §3.7)", () => {
  it("is the importer alone in English", async () => {
    const chunk = surface();
    const load = lazyWithMessages("slash", chunk.importer);
    const loaded = load();
    chunk.resolve({ name: "slash-menu" });
    expect(await loaded).toEqual({ name: "slash-menu" });
    expect(calls).toEqual(["surface"]);
    expect(lookup("slash.heading")).toBeUndefined();
  });

  it("fetches the chunk and the catalogs together, then resolves", async () => {
    setUiLocale(LOCALE);
    const chunk = surface();
    const loaded = lazyWithMessages(["slash", "menus"], chunk.importer)();
    // No waterfall: the catalogs start before the chunk has arrived.
    await new Promise((done) => setTimeout(done, 0));
    expect(calls).toEqual(["surface", "catalog:slash", "catalog:menus"]);
    chunk.resolve({ name: "slash-menu" });
    expect(await loaded).toEqual({ name: "slash-menu" });
    expect(lookup("slash.heading")).toBe("سرفصل");
    expect(lookup("menus.blockquote")).toBe("نقل");
  });

  it("loads a namespace once per language", async () => {
    setUiLocale(LOCALE);
    // The previous test loaded `menus` for this language already.
    await loadMessages("menus");
    await loadMessages("menus");
    expect(calls).toEqual([]);
  });

  it("opens the surface in English when a catalog fails, and retries later", async () => {
    setUiLocale(RETRY_LOCALE);
    failNext = true;
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      const chunk = surface();
      chunk.resolve({ name: "find-bar" });
      const load = lazyWithMessages("find", chunk.importer);
      expect(await load()).toEqual({ name: "find-bar" });
      expect(lookup("find.next")).toBeUndefined();
      expect(await load()).toEqual({ name: "find-bar" });
      expect(lookup("find.next")).toBe("بعدی");
      expect(calls.filter((call) => call === "catalog:find")).toHaveLength(2);
    } finally {
      console.warn = warn;
    }
  });

  it("skips a namespace the language has no catalog for", async () => {
    setUiLocale(LOCALE);
    await loadMessages("palette");
    expect(calls).toEqual([]);
  });
});

describe("catalogTexts", () => {
  it("reads English strings and translated { text } entries, dropping the rest", () => {
    expect(
      catalogTexts({
        "a.one": "One",
        "a.two": { text: "دو", src: "x" },
        "a.bad": { src: "x" },
        "a.null": null,
      }),
    ).toEqual({ "a.one": "One", "a.two": "دو" });
  });
});
