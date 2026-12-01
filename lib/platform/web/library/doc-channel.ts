/**
 * The per-document BroadcastChannel between a writer tab and its mirrors
 * (web library §4.1, §4.2, W3): `tinydocy-lib/doc/<id>`.
 *
 * - The writer posts **every** update its document receives (`update`).
 * - A mirror asks for what storage didn't have (`hello { sv }` →
 *   `diff { update }`), and again whenever a new writer announces itself
 *   (`writer`).
 * - **Edit here**: `handoff-request` → the writer flushes and answers
 *   `handoff-ready`, then releases its lock.
 * - A writer whose lock was stolen posts its whole state as `final`; the
 *   new writer applies and appends it (idempotent, §4.2).
 * - Export asks the writer to save first: `flush-request` → `flushed`.
 * - The sidebar renames an open document through its writer: `rename`.
 *
 * Only same-origin tabs can post here, but every message is still checked
 * for shape before use: a malformed one is ignored, never thrown on.
 */

export type DocChannelMessage =
  | { type: "hello"; from: string; sv: Uint8Array }
  | { type: "diff"; from: string; to: string; update: Uint8Array }
  | { type: "update"; from: string; update: Uint8Array }
  | { type: "writer"; from: string }
  | { type: "handoff-request"; from: string }
  | { type: "handoff-ready"; from: string; to: string }
  | { type: "final"; from: string; update: Uint8Array }
  | { type: "flush-request"; from: string; id: string }
  | { type: "flushed"; from: string; id: string }
  | { type: "rename"; from: string; title: string };

/** The part of `BroadcastChannel` the session uses; tests pass a fake. */
export type ChannelLike = {
  postMessage(message: DocChannelMessage): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  close(): void;
};

export type ChannelFactory = (name: string) => ChannelLike;

/** The channel naming one document's writer and mirrors (§4.1). */
export function docChannelName(docId: string): string {
  return `tinydocy-lib/doc/${docId}`;
}

/** A channel that goes nowhere: browsers without BroadcastChannel. */
const silentChannel = (): ChannelLike => ({
  postMessage() {},
  onmessage: null,
  close() {},
});

/** This browser's BroadcastChannel, or a silent one where it is missing. */
export const browserChannels: ChannelFactory = (name) =>
  typeof BroadcastChannel === "function"
    ? (new BroadcastChannel(name) as unknown as ChannelLike)
    : silentChannel();

/** Rename titles longer than this are refused (the index caps titles at 200). */
const MAX_TITLE = 1000;

const isString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 200;
const isBytes = (value: unknown): value is Uint8Array =>
  value instanceof Uint8Array;

/** The message in `data`, or null when it isn't one this protocol knows. */
export function parseDocChannelMessage(
  data: unknown,
): DocChannelMessage | null {
  if (!data || typeof data !== "object") return null;
  const message = data as Record<string, unknown>;
  if (!isString(message.from)) return null;
  switch (message.type) {
    case "hello":
      return isBytes(message.sv) ? (message as DocChannelMessage) : null;
    case "diff":
      return isString(message.to) && isBytes(message.update)
        ? (message as DocChannelMessage)
        : null;
    case "update":
    case "final":
      return isBytes(message.update) ? (message as DocChannelMessage) : null;
    case "writer":
    case "handoff-request":
      return message as DocChannelMessage;
    case "handoff-ready":
      return isString(message.to) ? (message as DocChannelMessage) : null;
    case "flush-request":
    case "flushed":
      return isString(message.id) ? (message as DocChannelMessage) : null;
    case "rename":
      return typeof message.title === "string" &&
        message.title.length <= MAX_TITLE
        ? (message as DocChannelMessage)
        : null;
    default:
      return null;
  }
}
