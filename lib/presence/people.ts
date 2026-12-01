/**
 * Presence (P4.7; details spec §8.2, plan P4.7 and its test row): the
 * people in a shared document, read from awareness and made safe to show.
 *
 * Awareness is broadcast by every client, so everything in it is untrusted:
 * - **Names** go through F2's receiving side (`clampRemoteName`: NFC,
 *   whitespace collapsed, C0/C1 controls and bidi embedding, override and
 *   isolate controls removed, ZWNJ/ZWJ kept, combining-mark runs cut, at
 *   most 32 graphemes). An empty result reads "Someone". They are only ever
 *   rendered as text, never HTML.
 * - **Colours** go through `toRemoteCaretColor` (`#rrggbb` or grey).
 * - **Viewers** are what `viewer: true` says. The server owns that field
 *   on every state: a share sets it for view-only connections and deletes
 *   it for the rest (P4.2b, `share-server.ts`), every other document
 *   deletes it, and a connection can't write another connection's client
 *   ids (`hocus-document-guard.ts`). Nothing else is read as a role, and a
 *   viewer never has a cursor.
 * - **You** are shown with your own identity, never with what awareness
 *   says about your client id.
 * - Two people with the same name read "Sam", "Sam (2)": you come first,
 *   so someone who takes your name is the one numbered.
 * - At most {@link MAX_PEOPLE} states are read, so a flood of clients can't
 *   make the list unbounded.
 *
 * Pure: the store and the UI share it, and unit tests drive it.
 */
import { clampRemoteName, toRemoteCaretColor } from "@/lib/user-identity";

/** Avatars shown before "+N" (details §8.2). */
export const MAX_AVATARS = 4;
/** States read per update; the rest count only toward "+N". */
export const MAX_PEOPLE = 200;
/** The name shown when a collaborator's name cleans to nothing. */
export const UNNAMED = "Someone";

export type Person = {
  clientId: number;
  /** The cleaned name, as sent (after F2). */
  name: string;
  /** What the list shows: the name, numbered when it repeats. */
  label: string;
  color: string;
  /** Marked by the server: view-only, no cursor. */
  viewer: boolean;
  /** Has a cursor in the document (Go to). */
  hasCursor: boolean;
};

export type Presence = {
  /** Everyone else, in the order they joined, at most {@link MAX_PEOPLE}. */
  people: Person[];
  /** People beyond {@link MAX_PEOPLE}, counted only. */
  more: number;
  /** Your own label as the list shows it ("Sam"), and colour. */
  selfLabel: string;
  selfColor: string;
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** A person's name and colour, from the caret extension's `user` field. */
/** A remote name, cleaned with F2's receiving side ("Someone" if empty). */
export function cleanRemoteName(raw: string): string {
  return clampRemoteName(raw) || UNNAMED;
}

function userOf(
  state: Record<string, unknown>,
  clean: (raw: string) => string,
): {
  name: string;
  color: string;
} {
  const user = asRecord(state.user);
  const raw = typeof user?.name === "string" ? user.name : "";
  return { name: clean(raw), color: toRemoteCaretColor(user?.color) };
}

function hasCursor(state: Record<string, unknown>): boolean {
  const cursor = asRecord(state.cursor);
  return cursor !== null && cursor.head != null;
}

/**
 * The people in `states` (awareness `getStates()`), other than `selfId`.
 * A client that sent no `user` yet isn't shown.
 */
export function readPresence(
  states: ReadonlyMap<number, unknown>,
  selfId: number,
  self: { name: string; color: string },
  clean: (raw: string) => string = cleanRemoteName,
): Presence {
  const selfName = cleanRemoteName(self.name);
  const seen = new Map<string, number>([[selfName, 1]]);
  const people: Person[] = [];
  let more = 0;
  for (const [clientId, raw] of states) {
    if (clientId === selfId) continue;
    const state = asRecord(raw);
    if (!state || !asRecord(state.user)) continue;
    if (people.length >= MAX_PEOPLE) {
      more += 1;
      continue;
    }
    const { name, color } = userOf(state, clean);
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    const viewer = state.viewer === true;
    people.push({
      clientId,
      name,
      label: count === 1 ? name : `${name} (${count})`,
      color,
      viewer,
      hasCursor: !viewer && hasCursor(state),
    });
  }
  return {
    people,
    more,
    selfLabel: selfName,
    selfColor: toRemoteCaretColor(self.color),
  };
}

/**
 * What the presence UI shows, as one string: it changes only when someone
 * joins or leaves, or a name, colour, role or "has a cursor" changes, never
 * when a caret moves (plan P4.7: the store emits on this, not on moves).
 */
export function presenceSignature(presence: Presence): string {
  return JSON.stringify([
    presence.selfLabel,
    presence.selfColor,
    presence.more,
    presence.people.map((person) => [
      person.clientId,
      person.label,
      person.color,
      person.viewer,
      person.hasCursor,
    ]),
  ]);
}

/** The avatar row: up to {@link MAX_AVATARS}, then "+N". */
export function avatarRow(presence: Presence): {
  shown: Person[];
  overflow: number;
} {
  const shown = presence.people.slice(0, MAX_AVATARS);
  return {
    shown,
    overflow: presence.people.length - shown.length + presence.more,
  };
}

let segmenter: Intl.Segmenter | null = null;

/** An avatar's letter: the name's first grapheme, upper-cased where it has case. */
export function initial(name: string): string {
  if (typeof Intl.Segmenter !== "function")
    return (Array.from(name)[0] ?? "?").toLocaleUpperCase();
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const first = segmenter.segment(name)[Symbol.iterator]().next().value;
  return (first?.segment ?? "?").toLocaleUpperCase();
}

/** The avatar row's accessible name ("3 people here: Sam, Ana, …"). */
export function rowLabel(presence: Presence): string {
  const total = presence.people.length + presence.more;
  if (total === 0) return "Only you are here";
  const names = presence.people
    .slice(0, MAX_AVATARS)
    .map((person) => person.label);
  const rest = total - names.length;
  const list =
    rest > 0 ? `${names.join(", ")} and ${rest} more` : names.join(", ");
  return `${total} ${total === 1 ? "other person" : "other people"} here: ${list}`;
}
