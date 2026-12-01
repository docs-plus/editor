/**
 * "Copy to My documents" (web library §5.2, W9): the handshake on both
 * sides, with fake windows. Security-critical: a copy is accepted only
 * from the sandbox's origin, only from the opener, only in its shape,
 * and only once; the sandbox sends only to the window it opened, on the
 * library's origin.
 */
import { afterEach, describe, expect, it } from "bun:test";

import * as Y from "yjs";

import { convertImportFile } from "@/lib/import/single-file";
import {
  MAX_COPY_BYTES,
  parseCopyMessage,
  sandboxOrigin,
} from "@/lib/library/copy-protocol";
import { sendCopy } from "@/lib/library/copy-to-library";
import { IdbDocumentIndex } from "@/lib/platform/web/library/idb-document-index";
import {
  convertCopy,
  receiveCopy,
  storeCopy,
} from "@/lib/platform/web/library/receive-copy";
import { decodeTinydoc } from "@/lib/tinydoc/format";
import { createFakeLibrary } from "@/tests/helpers/fake-idb";

const SANDBOX = "https://tiny.docs.plus";
const LIBRARY = "https://my.tiny.docs.plus";

type Listener = (event: MessageEvent) => void;

/** A window that records what is posted to it and dispatches messages. */
function fakeWindow(origin: string) {
  const listeners = new Set<Listener>();
  const posted: {
    data: unknown;
    targetOrigin: string;
    transfer?: unknown[];
  }[] = [];
  const win = {
    location: { origin },
    opener: null as unknown,
    addEventListener: (_: string, fn: Listener) => listeners.add(fn),
    removeEventListener: (_: string, fn: Listener) => listeners.delete(fn),
    postMessage: (data: unknown, targetOrigin: string, transfer?: unknown[]) =>
      posted.push({ data, targetOrigin, transfer }),
    deliver(data: unknown, from: { origin: string; source: unknown }) {
      for (const fn of [...listeners])
        fn({ data, origin: from.origin, source: from.source } as MessageEvent);
    },
    listeners,
    posted,
  };
  return win;
}

const copyBytes = new Uint8Array([1, 2, 3]);

describe("parseCopyMessage", () => {
  it("accepts the copy shape and cleans the title", () => {
    expect(
      parseCopyMessage({
        kind: "tinydoc",
        bytes: copyBytes,
        title: " Q4\u0007 plan ",
      }),
    ).toEqual({ kind: "tinydoc", bytes: copyBytes, title: "Q4  plan" });
    expect(
      parseCopyMessage({ kind: "tinydoc", bytes: copyBytes.buffer, title: "x" })
        ?.bytes.byteLength,
    ).toBe(3);
  });

  it("strips bidi overrides, isolates and C1 controls from the title", () => {
    expect(
      parseCopyMessage({
        kind: "tinydoc",
        bytes: copyBytes,
        title: "a\u202Eb\u2066c\u0085d",
      })?.title,
    ).toBe("a b c d");
  });

  it("refuses anything else", () => {
    for (const data of [
      null,
      "tinydoc",
      { kind: "ready" },
      { kind: "tinydoc", bytes: [1, 2], title: "x" },
      { kind: "tinydoc", bytes: new Uint8Array(0), title: "x" },
      { kind: "tinydoc", bytes: copyBytes, title: 5 },
      {
        kind: "tinydoc",
        bytes: { byteLength: MAX_COPY_BYTES + 1 },
        title: "x",
      },
    ]) {
      expect(parseCopyMessage(data)).toBeNull();
    }
  });
});

describe("receiveCopy (the library)", () => {
  it("says ready to the opener, on the sandbox's origin only", () => {
    const here = fakeWindow(LIBRARY);
    const opener = fakeWindow(SANDBOX);
    const stop = receiveCopy(() => {}, {
      here: here as unknown as Window,
      opener: opener as unknown as Window,
      sandboxOrigin: SANDBOX,
    });
    expect(opener.posted).toEqual([
      { data: { kind: "ready" }, targetOrigin: SANDBOX, transfer: undefined },
    ]);
    stop();
  });

  it("ignores other origins, other windows and malformed messages, then takes one copy", () => {
    const here = fakeWindow(LIBRARY);
    const opener = fakeWindow(SANDBOX);
    const stranger = fakeWindow(SANDBOX);
    const got: unknown[] = [];
    receiveCopy((copy) => got.push(copy), {
      here: here as unknown as Window,
      opener: opener as unknown as Window,
      sandboxOrigin: SANDBOX,
    });
    const good = { kind: "tinydoc", bytes: copyBytes, title: "Q4" };
    here.deliver(good, { origin: "https://evil.example", source: opener });
    here.deliver(good, { origin: SANDBOX, source: stranger });
    here.deliver(
      { kind: "tinydoc", bytes: "x" },
      { origin: SANDBOX, source: opener },
    );
    expect(got).toEqual([]);
    here.deliver(good, { origin: SANDBOX, source: opener });
    expect(got).toHaveLength(1);
    // Once: the listener is gone, and the opener link is cut.
    expect(here.listeners.size).toBe(0);
    expect(here.opener).toBeNull();
    here.deliver(good, { origin: SANDBOX, source: opener });
    expect(got).toHaveLength(1);
  });

  it("cuts the opener when it stops waiting, even with no copy", async () => {
    const here = fakeWindow(LIBRARY);
    here.opener = fakeWindow(SANDBOX);
    receiveCopy(() => {}, {
      here: here as unknown as Window,
      opener: here.opener as Window,
      sandboxOrigin: SANDBOX,
      timeoutMs: 5,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(here.listeners.size).toBe(0);
    expect(here.opener).toBeNull();
  });

  it("listens to nothing without an origin to trust", () => {
    const here = fakeWindow(LIBRARY);
    const opener = fakeWindow(SANDBOX);
    receiveCopy(() => {}, {
      here: here as unknown as Window,
      opener: opener as unknown as Window,
      sandboxOrigin: null,
    });
    expect(here.listeners.size).toBe(0);
    expect(opener.posted).toEqual([]);
  });

  it("does nothing without an opener", () => {
    const here = fakeWindow(LIBRARY);
    receiveCopy(() => {}, {
      here: here as unknown as Window,
      opener: null,
      sandboxOrigin: SANDBOX,
    });
    expect(here.listeners.size).toBe(0);
  });
});

describe("sendCopy (the sandbox)", () => {
  const original = process.env.NEXT_PUBLIC_LIBRARY_ORIGIN;
  afterEach(() => {
    if (original === undefined) delete process.env.NEXT_PUBLIC_LIBRARY_ORIGIN;
    else process.env.NEXT_PUBLIC_LIBRARY_ORIGIN = original;
  });

  it("answers only the window it opened, on the library's origin, once", async () => {
    process.env.NEXT_PUBLIC_LIBRARY_ORIGIN = LIBRARY;
    const here = fakeWindow(SANDBOX);
    const target = fakeWindow(LIBRARY);
    const other = fakeWindow(LIBRARY);
    const doc = new Y.Doc();
    doc.getText("t").insert(0, "hello");
    const sent = sendCopy(
      target as unknown as Window,
      {
        state: Y.encodeStateAsUpdate(doc),
        title: "Q4",
      },
      { here: here as unknown as Window },
    );
    here.deliver({ kind: "ready" }, { origin: SANDBOX, source: target });
    here.deliver({ kind: "ready" }, { origin: LIBRARY, source: other });
    expect(target.posted).toEqual([]);
    here.deliver({ kind: "ready" }, { origin: LIBRARY, source: target });
    expect(await sent).toBe("sent");
    expect(target.posted).toHaveLength(1);
    const [message] = target.posted;
    expect(message.targetOrigin).toBe(LIBRARY);
    const data = message.data as {
      kind: string;
      bytes: Uint8Array;
      title: string;
    };
    expect(data.kind).toBe("tinydoc");
    expect(data.title).toBe("Q4");
    const decoded = decodeTinydoc(data.bytes);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(decoded.file.header.lineage).toBeNull();
    expect(message.transfer).toEqual([data.bytes.buffer]);
    here.deliver({ kind: "ready" }, { origin: LIBRARY, source: target });
    expect(target.posted).toHaveLength(1);
  });

  it("reports a blocked window and a library that never answers", async () => {
    expect(await sendCopy(null, { state: new Uint8Array(), title: "" })).toBe(
      "blocked",
    );
    const here = fakeWindow(SANDBOX);
    expect(
      await sendCopy(
        fakeWindow(LIBRARY) as unknown as Window,
        { state: new Uint8Array(), title: "" },
        { here: here as unknown as Window, timeoutMs: 5 },
      ),
    ).toBe("timeout");
    expect(here.listeners.size).toBe(0);
  });

  it("accepts copies from the sandbox's origin when the library has its own", () => {
    process.env.NEXT_PUBLIC_LIBRARY_ORIGIN = LIBRARY;
    expect(sandboxOrigin(LIBRARY, `${SANDBOX}/`)).toBe(SANDBOX);
    expect(sandboxOrigin(LIBRARY, "not a url")).toBeNull();
    delete process.env.NEXT_PUBLIC_LIBRARY_ORIGIN;
    expect(sandboxOrigin("http://localhost:3000", SANDBOX)).toBe(
      "http://localhost:3000",
    );
  });
});

describe("convertCopy and storeCopy", () => {
  it("converts through the import path, shows its title, and stores it on Add", async () => {
    const library = await createFakeLibrary();
    const index = await IdbDocumentIndex.open({
      library: library.admin,
      channel: null,
    });
    const source = new Y.Doc();
    const fragment = source.getXmlFragment("default");
    const heading = new Y.XmlElement("heading");
    heading.setAttribute("level", "1");
    heading.insert(0, [new Y.XmlText("Q4 plan")]);
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText("Goals.")]);
    fragment.insert(0, [heading, paragraph]);
    const { encodeTinydoc } = await import("@/lib/tinydoc/format");
    const bytes = encodeTinydoc({
      state: Y.encodeStateAsUpdate(source),
      lineage: crypto.randomUUID(),
      schema: 0,
    });
    const converted = await convertCopy(
      { kind: "tinydoc", bytes, title: "Sent title" },
      async (name, input) => convertImportFile(name, input),
    );
    expect(converted.ok).toBe(true);
    if (!converted.ok) return;
    // The dialog shows the document's own title, which Add stores.
    expect(converted.received.title).toBe("Q4 plan");
    expect(index.snapshot().items).toEqual([]);
    const store = library.connect();
    const result = await storeCopy({
      received: converted.received,
      index,
      store,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const loaded = await store.load(result.id);
    expect(loaded.updates.length).toBe(1);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, loaded.updates[0]);
    expect(copy.getXmlFragment("default").toString()).toContain("Goals.");
    expect(index.snapshot().items.find((d) => d.id === result.id)?.title).toBe(
      "Q4 plan",
    );
    index.destroy();
    await library.dispose();
  });

  it("refuses bytes that aren't a TinyDocy document, before anything is stored", async () => {
    expect(
      await convertCopy(
        { kind: "tinydoc", bytes: new Uint8Array([1, 2, 3]), title: "x" },
        async (name, input) => convertImportFile(name, input),
      ),
    ).toEqual({ ok: false, failure: "corrupt" });
    expect(
      await convertCopy(
        { kind: "tinydoc", bytes: new Uint8Array([1]), title: "x" },
        async () => {
          throw new Error("worker gone");
        },
      ),
    ).toEqual({ ok: false, failure: "unreadable" });
  });
});
