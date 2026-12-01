/**
 * Presence (P4.7; plan test row: awareness names from other clients are
 * clamped and stripped with the F2 rules before display; details §8.2).
 */
import { describe, expect, test } from "bun:test";

import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import {
  avatarRow,
  initial,
  MAX_AVATARS,
  MAX_PEOPLE,
  readPresence,
  rowLabel,
  UNNAMED,
} from "@/lib/presence/people";
import { createPresenceStore } from "@/lib/presence/presence-store";
import { UNKNOWN_CARET_COLOR } from "@/lib/user-identity";

/** Your own identity, as the sandbox or a share passes it. */
const ME = { name: "Me", color: "#64b5f6" };

const states = (entries: Array<[number, unknown]>) =>
  new Map<number, unknown>(entries);
const user = (name: unknown, color: unknown = "#E57373", extra = {}) => ({
  user: { name, color },
  ...extra,
});

describe("reading people (F2 on receive)", () => {
  test("names are cleaned: controls, bidi overrides, length, marks", () => {
    const { people } = readPresence(
      states([
        [1, user("Sam")],
        [2, user("‮evil‬ name\u0007")],
        [3, user(`  spaced \n\t  out  `)],
        [4, user("x".repeat(5000))],
        [5, user(`Zalgo${"́".repeat(500)}`)],
        [6, user("می‌خواهم")],
        [7, user("<img src=x onerror=alert(1)>")],
        [8, user("⁦⁧⁨⁩")],
        [9, user(42)],
      ]),
      1,
      ME,
    );
    const byId = new Map(people.map((person) => [person.clientId, person]));
    expect(byId.get(2)?.name).toBe("evil name");
    expect(byId.get(3)?.name).toBe("spaced out");
    expect(byId.get(4)?.name).toBe("x".repeat(32));
    // NFC first ("o" + U+0301 is "ó"), then the mark run cut to 4.
    expect(byId.get(5)?.name).toBe(`Zalg\u00f3${"\u0301".repeat(4)}`);
    // Persian keeps its ZWNJ.
    expect(byId.get(6)?.name).toBe("می‌خواهم");
    // Kept as text: the UI renders it, never parses it.
    expect(byId.get(7)?.name).toBe("<img src=x onerror=alert(1)>");
    expect(byId.get(8)?.name).toBe(UNNAMED);
    expect(byId.get(9)?.name).toBe(UNNAMED);
  });

  test("colours are #rrggbb or grey; you are left out; no user, no person", () => {
    const presence = readPresence(
      states([
        [1, user("Me", "#64b5f6")],
        [2, user("Ana", "red; background:url(x)")],
        [3, user("Bo", "#123456")],
        [4, { cursor: { head: 1 } }],
        [5, "not an object"],
      ]),
      1,
      ME,
    );
    expect(presence.people.map((person) => person.clientId)).toEqual([2, 3]);
    expect(presence.people[0].color).toBe(UNKNOWN_CARET_COLOR);
    expect(presence.people[1].color).toBe("#123456");
    expect(presence.selfLabel).toBe("Me");
    expect(presence.selfColor).toBe("#64B5F6");
    // You are your identity, whatever awareness says about your client id
    // (another client could have written it before the server guard).
    const spoofed = readPresence(
      states([[1, user("Mallory", "#000000")]]),
      1,
      ME,
    );
    expect([spoofed.selfLabel, spoofed.selfColor]).toEqual(["Me", "#64B5F6"]);
  });

  test("viewers are only what the server marks, and never have a cursor", () => {
    const { people } = readPresence(
      states([
        [1, user("Me")],
        [2, user("Vi", "#E57373", { viewer: true, cursor: { head: {} } })],
        [3, user("Ed", "#E57373", { cursor: { head: {}, anchor: {} } })],
        [4, user("Fake", "#E57373", { viewer: "true" })],
      ]),
      1,
      ME,
    );
    expect(people.map((p) => [p.label, p.viewer, p.hasCursor])).toEqual([
      ["Vi", true, false],
      ["Ed", false, true],
      ["Fake", false, false],
    ]);
  });

  test('repeated names read "Sam (2)"; someone using your name is numbered', () => {
    const { people } = readPresence(
      states([
        [1, user("Sam")],
        [2, user("Sam")],
        [3, user("Ana")],
        [4, user("Ana")],
        [5, user(" Sam ")],
      ]),
      1,
      { name: "Sam", color: "#E57373" },
    );
    expect(people.map((person) => person.label)).toEqual([
      "Sam (2)",
      "Ana",
      "Ana (2)",
      "Sam (3)",
    ]);
  });

  test("a flood is bounded; the rest are counted", () => {
    const entries: Array<[number, unknown]> = [[0, user("Me")]];
    for (let id = 1; id <= MAX_PEOPLE + 50; id += 1)
      entries.push([id, user(`P${id}`)]);
    const presence = readPresence(states(entries), 0, ME);
    expect(presence.people).toHaveLength(MAX_PEOPLE);
    expect(presence.more).toBe(50);
    const row = avatarRow(presence);
    expect(row.shown).toHaveLength(MAX_AVATARS);
    expect(row.overflow).toBe(MAX_PEOPLE + 50 - MAX_AVATARS);
  });

  test("the row: up to 4, then +N; its label; initials", () => {
    const presence = readPresence(
      states([
        [0, user("Me")],
        [1, user("ana")],
        [2, user("Bo")],
        [3, user("Cy")],
        [4, user("Di")],
        [5, user("Ed")],
      ]),
      0,
      ME,
    );
    expect(avatarRow(presence).overflow).toBe(1);
    expect(rowLabel(presence)).toBe(
      "5 other people here: ana, Bo, Cy, Di and 1 more",
    );
    expect(rowLabel(readPresence(states([[0, user("Me")]]), 0, ME))).toBe(
      "Only you are here",
    );
    expect(initial("ana")).toBe("A");
    expect(initial("👩‍👩‍👧 family")).toBe("👩‍👩‍👧");
    expect(initial("مریم")).toBe("م");
  });
});

describe("the coarse store (plan P4.7: a caret move re-renders nothing)", () => {
  function pair() {
    const doc = new Y.Doc();
    const local = new Awareness(doc);
    const remoteDoc = new Y.Doc();
    const remote = new Awareness(remoteDoc);
    // Remote states arrive as the provider applies them.
    const relay = () => {
      const state = remote.getLocalState();
      local.states.set(remote.clientID, state as Record<string, unknown>);
      local.emit("change", [
        { added: [], updated: [remote.clientID], removed: [] },
        "remote",
      ]);
    };
    return { local, remote, relay };
  }

  test("emits on a join, a rename and a leave, never on a caret move", () => {
    const { local, remote, relay } = pair();
    local.setLocalStateField("user", { name: "Me", color: "#E57373" });
    const store = createPresenceStore({
      awareness: local,
      readOnly: false,
      identity: ME,
    });
    let emits = 0;
    store.subscribe(() => {
      emits += 1;
    });

    remote.setLocalStateField("user", { name: "Ana", color: "#81C784" });
    remote.setLocalStateField("cursor", { head: { a: 1 }, anchor: { a: 1 } });
    relay();
    expect(emits).toBe(1);
    expect(store.getSnapshot().people.map((p) => p.label)).toEqual(["Ana"]);
    const before = store.getSnapshot();

    // A caret moves, many times: the same snapshot, no emit.
    for (let i = 0; i < 50; i += 1) {
      remote.setLocalStateField("cursor", { head: { a: i }, anchor: { a: i } });
      relay();
    }
    expect(emits).toBe(1);
    expect(store.getSnapshot()).toBe(before);

    remote.setLocalStateField("user", { name: "Ana B", color: "#81C784" });
    relay();
    expect(emits).toBe(2);

    local.states.delete(remote.clientID);
    local.emit("change", [
      { added: [], updated: [], removed: [remote.clientID] },
      "remote",
    ]);
    expect(emits).toBe(3);
    expect(store.getSnapshot().people).toEqual([]);

    store.destroy();
    relay();
    expect(emits).toBe(3);
  });

  test("readOnly is the source's: you hold a view link", () => {
    const { local } = pair();
    const store = createPresenceStore({
      awareness: local,
      readOnly: true,
      identity: ME,
    });
    expect(store.getSnapshot().readOnly).toBe(true);
    store.destroy();
  });
});
