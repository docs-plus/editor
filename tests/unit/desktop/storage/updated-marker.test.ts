/**
 * The Updated marker's storage (P4.8, on P4.0's format 3): a `remote`
 * append stamps `docs.remote_changed_at` (kept through compaction), and a
 * window leaving a document (close, or its renderer gone) stamps its open
 * time, so changes it watched never mark it Updated.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import * as Y from "yjs";

import { ownerOf } from "@/desktop/main/doc-handlers";
import type { Library } from "@/desktop/storage/engine/library";
import { isWindowOwner } from "@/desktop/storage/engine/library";
import { holdDoc, TEST_OWNER } from "@/tests/helpers/engine-blob-store";
import {
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
  type TestClock,
} from "@/tests/helpers/storage-library";

const DOC = "doc-a";

describe("the Updated marker's remote_changed_at", () => {
  let temp: ReturnType<typeof createTempDir>;
  let clock: TestClock;
  let library: Library;

  beforeEach(() => {
    temp = createTempDir("tinydocy-updated-");
    clock = createClock();
    library = openTestLibrary(temp.dir, createTestHost(clock));
    holdDoc(library, DOC);
  });
  afterEach(() => {
    library.shutdown();
    temp.cleanUp();
  });

  const append = (origin: "local" | "remote") => {
    const doc = new Y.Doc();
    doc.getMap("m").set("k", Math.random());
    return library.append(DOC, TEST_OWNER, {
      origin,
      update: Y.encodeStateAsUpdate(doc),
    });
  };
  const entry = () => library.sidebar().docs.find((doc) => doc.id === DOC);

  it("is stamped by a remote append only, and survives compaction", () => {
    append("local");
    expect(entry()?.remoteChangedAt).toBeNull();
    clock.advance(1000);
    append("remote");
    expect(entry()?.remoteChangedAt).toBe(clock.now);
    const stamped = clock.now;
    clock.advance(1000);
    const last = append("local");
    library.compact(DOC, TEST_OWNER, library.stateOf(DOC), last);
    expect(entry()?.remoteChangedAt).toBe(stamped);
    // Opening it later is what clears the marker (openedAt passes it).
    clock.advance(1000);
    library.markOpened(DOC);
    expect((entry()?.openedAt ?? 0) > stamped).toBe(true);
  });
});

describe("leaving a document stamps its open time (the Updated marker)", () => {
  let temp: ReturnType<typeof createTempDir>;
  let clock: TestClock;
  let library: Library;

  beforeEach(() => {
    temp = createTempDir("tinydocy-left-");
    clock = createClock();
    library = openTestLibrary(temp.dir, createTestHost(clock));
    holdDoc(library, DOC);
  });
  afterEach(() => {
    library.shutdown();
    temp.cleanUp();
  });

  const entry = () => library.sidebar().docs.find((doc) => doc.id === DOC);

  it("a change watched while open isn't Updated after closing, or after a crash", () => {
    library.markOpened(DOC);
    clock.advance(1000);
    const doc = new Y.Doc();
    doc.getMap("m").set("k", 1);
    library.append(DOC, TEST_OWNER, {
      origin: "remote",
      update: Y.encodeStateAsUpdate(doc),
    });
    const changed = entry()?.remoteChangedAt ?? 0;
    expect(changed > (entry()?.openedAt ?? 0)).toBe(true);
    clock.advance(1000);
    library.close(DOC, TEST_OWNER);
    expect((entry()?.openedAt ?? 0) > changed).toBe(true);

    holdDoc(library, DOC);
    clock.advance(1000);
    library.append(DOC, TEST_OWNER, {
      origin: "remote",
      update: Y.encodeStateAsUpdate(doc),
    });
    clock.advance(1000);
    library.releaseOwner(TEST_OWNER);
    expect((entry()?.openedAt ?? 0) > (entry()?.remoteChangedAt ?? 0)).toBe(
      true,
    );
  });

  it("closing a document another owner holds stamps nothing", () => {
    const before = entry()?.openedAt ?? null;
    clock.advance(1000);
    library.close(DOC, "someone-else");
    expect(entry()?.openedAt ?? null).toBe(before);
  });
});

describe("which holds count as a window showing the document", () => {
  it("main's window owners do; anything else doesn't", () => {
    expect(isWindowOwner(ownerOf(1))).toBe(true);
    expect(isWindowOwner(ownerOf(4021))).toBe(true);
    expect(isWindowOwner(TEST_OWNER)).toBe(true);
    for (const owner of ["seed", "sync", "w", "wx", "w1a", ""])
      expect(isWindowOwner(owner)).toBe(false);
  });

  it("a background writer's close leaves the document Updated", () => {
    const temp = createTempDir("tinydocy-bg-");
    const clock = createClock();
    const library = openTestLibrary(temp.dir, createTestHost(clock));
    try {
      library.createDoc({ id: DOC });
      library.claim(DOC, "sync");
      clock.advance(1000);
      const doc = new Y.Doc();
      doc.getMap("m").set("k", 1);
      library.append(DOC, "sync", {
        origin: "remote",
        update: Y.encodeStateAsUpdate(doc),
      });
      clock.advance(1000);
      library.close(DOC, "sync");
      const entry = library.sidebar().docs.find((d) => d.id === DOC);
      expect((entry?.remoteChangedAt ?? 0) > (entry?.openedAt ?? 0)).toBe(true);
    } finally {
      library.shutdown();
      temp.cleanUp();
    }
  });
});
