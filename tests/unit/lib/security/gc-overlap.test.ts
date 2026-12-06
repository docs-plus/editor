/**
 * #378: an item re-sent over a struct the server collected (a GC) must
 * never reach `applyUpdate`.
 *
 * When an item starts below the server's state for its client, Yjs
 * integrates only the part past that state and anchors it to the server's
 * struct at `state - 1`. If that struct is a GC, it has no `right`, and
 * `Item.integrate` throws inside the live apply (`o.origin`). Everything
 * integrated before the throw stays applied, and the rest of the update is
 * lost.
 *
 * The guard's overlap rule refuses such an update with `update_overlap`
 * before the apply. An honest client re-sending over a collected run gets
 * the same refusal, and its retry diffs against the server's new state
 * vector, so it no longer overlaps and the two copies converge.
 */
import { describe, expect, it } from "bun:test";

import * as Y from "yjs";

import { stateLoads } from "@/lib/hocus-persistence";
import { reissueClocks } from "@/lib/sync/overlap-recovery";
import {
  captured,
  clientOf,
  compareFreshClient,
  fuzzBase,
  guardedServer,
  paragraphText,
  quiet,
} from "@/tests/helpers/pending-overlap-fuzz";
import { encodeUpdate } from "@/tests/helpers/raw-yjs-update";

const ATTACKER = 7201;

/** Clock 0 of the attacker's client, collected. */
const collected = encodeUpdate([
  { client: ATTACKER, clock: 0, structs: [{ kind: "gc", len: 1 }] },
]);

/** Clocks 0-1 re-sent as text in the paragraph (`11:9` in `fuzzBase`). */
const straddle = encodeUpdate([
  {
    client: ATTACKER,
    clock: 0,
    structs: [
      {
        kind: "item",
        parent: { client: 11, clock: 9 },
        content: { k: "string", s: "zz" },
      },
    ],
  },
]);

const fragment = (doc: Y.Doc) => doc.getXmlFragment("default").toString();

describe("an item re-sent over a collected struct (#378)", () => {
  it("throws inside a plain applyUpdate", () => {
    const doc = clientOf(99, fuzzBase());
    Y.applyUpdate(doc, collected);
    expect(() => Y.applyUpdate(doc, straddle)).toThrow(/origin/);
  });

  it("is refused before the apply, leaving the document as it was", async () => {
    const restore = quiet();
    try {
      const { server, send } = await guardedServer();
      expect(await send(collected)).toBe("ok");
      const before = Y.encodeStateAsUpdate(server);
      // `send` applies what the guard accepts, so a throw would fail here.
      expect(await send(straddle)).toBe("update_overlap");
      expect(Y.encodeStateAsUpdate(server)).toEqual(before);
      expect(stateLoads(before)).toBe(true);
      expect(compareFreshClient(server)).toBe("same");
      // The document still takes updates.
      const editor = clientOf(33, Y.encodeStateAsUpdate(server));
      expect(
        await send(
          captured(editor, () => paragraphText(editor).insert(0, "A")),
        ),
      ).toBe("ok");
      expect(fragment(server)).toBe(fragment(editor));
    } finally {
      restore();
    }
  });

  it("lets an honest client that re-sends after a reconnect converge", async () => {
    const restore = quiet();
    try {
      const base = fuzzBase();
      const { server, send, hints } = await guardedServer(base);
      const alice = clientOf(44, base);
      const bob = clientOf(33, base);
      // Bob's first keystroke reaches the server, then his connection drops.
      const vector = Y.encodeStateVector(server);
      expect(
        await send(captured(bob, () => paragraphText(bob).insert(9, "Q"))),
      ).toBe("ok");
      // Offline, Bob types on; Yjs merges "QR" into one struct.
      paragraphText(bob).insert(10, "R");
      // Alice deletes the paragraph: the server collects Bob's "Q".
      expect(
        await send(
          captured(alice, () => alice.getXmlFragment("default").delete(1, 1)),
        ),
      ).toBe("ok");
      // Bob reconnects with a sync step 2 against the vector he last saw.
      expect(await send(Y.encodeStateAsUpdate(bob, vector))).toBe(
        "update_overlap",
      );
      // The retry diffs against the server's new vector: his "R" is still
      // anchored on his collected "Q", which the server can't tell from a
      // plant (#421). It hints there; Bob re-issues "QR" and converges.
      expect(
        await send(Y.encodeStateAsUpdate(bob, Y.encodeStateVector(server))),
      ).toBe("update_overlap");
      expect(hints).toEqual([{ client: 33, clock: 0, kind: "gc" }]);
      reissueClocks(bob, hints[0]);
      expect(
        await send(Y.encodeStateAsUpdate(bob, Y.encodeStateVector(server))),
      ).toBe("ok");
      // The server's sync step 2 brings Bob up to date; Alice gets the rest.
      Y.applyUpdate(
        bob,
        Y.encodeStateAsUpdate(server, Y.encodeStateVector(bob)),
      );
      Y.applyUpdate(
        alice,
        Y.encodeStateAsUpdate(server, Y.encodeStateVector(alice)),
      );
      expect(fragment(bob)).toBe(fragment(server));
      expect(fragment(alice)).toBe(fragment(server));
      expect(Y.encodeStateVector(bob)).toEqual(Y.encodeStateVector(server));
      expect(compareFreshClient(server)).toBe("same");
    } finally {
      restore();
    }
  });
});
