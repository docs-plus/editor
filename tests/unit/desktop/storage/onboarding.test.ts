/**
 * OB1: the Playground's row and the first-run flag in the library
 * (onboarding design §1.1, §1.3).
 */
import { expect, test } from "bun:test";

import { PLAYGROUND_TITLE } from "@/components/document-editor/playground-teaching";
import { PLAYGROUND_ROW_TITLE } from "@/desktop/storage/engine/library";
import { dispatch } from "@/desktop/storage/protocol";
import {
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

function withLibrary(
  run: (library: ReturnType<typeof openTestLibrary>) => void,
) {
  const temp = createTempDir();
  const library = openTestLibrary(temp.dir, createTestHost(createClock()));
  try {
    run(library);
  } finally {
    library.shutdown();
    temp.cleanUp();
  }
}

test("the row's title is the teaching document's", () => {
  expect(PLAYGROUND_ROW_TITLE).toBe(PLAYGROUND_TITLE);
});

test("a new library makes the Playground once and keeps it out of the sidebar", () => {
  withLibrary((library) => {
    const first = library.onboarding(true);
    expect(first.firstRunDone).toBe(false);
    expect(first.playgroundId).toMatch(/^[0-9a-f-]{36}$/);
    // Asked again: the same row.
    expect(library.onboarding(true)).toEqual(first);
    // Never in the library's lists.
    expect(library.sidebar().docs).toEqual([]);
    // It is an ordinary document otherwise: it opens and exists.
    expect(library.exists(first.playgroundId as string)).toBe(true);
    expect(() =>
      library.load(first.playgroundId as string, "w1"),
    ).not.toThrow();
  });
});

test("without ensurePlayground nothing is made", () => {
  withLibrary((library) => {
    expect(library.onboarding(false)).toEqual({
      playgroundId: null,
      firstRunDone: false,
      lastSeenVersion: null,
    });
  });
});

test("the first run ends when answered, or when the library already has documents", () => {
  withLibrary((library) => {
    library.onboarding(true);
    library.setFirstRunDone();
    expect(library.onboarding(true).firstRunDone).toBe(true);
  });
  withLibrary((library) => {
    // An upgrade: documents from before onboarding existed.
    const { id } = library.createDoc({ title: "Q4 plan" });
    const state = library.onboarding(true);
    expect(state.firstRunDone).toBe(true);
    expect(library.sidebar().docs.map((doc) => doc.id)).toEqual([id]);
  });
});

test("a Playground row that is gone is made again", () => {
  withLibrary((library) => {
    const first = library.onboarding(true).playgroundId as string;
    library.trashDoc(first);
    library.purgeDoc(first);
    const second = library.onboarding(true).playgroundId;
    expect(second).not.toBe(first);
    expect(second).toBeTruthy();
  });
});

test("the protocol carries both ops", () => {
  withLibrary((library) => {
    const state = dispatch(library, {
      id: 1,
      op: "onboarding",
      args: { ensurePlayground: true },
    });
    expect(state.ok).toBe(true);
    expect(
      dispatch(library, { id: 2, op: "setFirstRunDone", args: {} }),
    ).toEqual({ ok: true, value: null });
    const after = dispatch(library, {
      id: 3,
      op: "onboarding",
      args: { ensurePlayground: true },
    });
    expect(after).toMatchObject({ ok: true, value: { firstRunDone: true } });
  });
});

test("last_seen_version round-trips and refuses junk (OB3)", () => {
  withLibrary((library) => {
    expect(library.onboarding(false).lastSeenVersion).toBeNull();
    library.setLastSeenVersion("1.4.0");
    expect(library.onboarding(false).lastSeenVersion).toBe("1.4.0");
    expect(() => library.setLastSeenVersion("")).toThrow();
    expect(() => library.setLastSeenVersion("x".repeat(65))).toThrow();
  });
});
