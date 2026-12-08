/**
 * A new socket's auth timer (`HOCUS_AUTH_TIMEOUT_MS`): only a complete Auth
 * frame stops it. Any other frame (junk, or a sync frame queued before
 * auth) leaves it running, so a socket can't stay open on one cheap frame.
 */
import { afterAll, describe, expect, it } from "bun:test";

import * as encoding from "lib0/encoding";

import { type SpawnedHocus, spawnHocus } from "@/tests/helpers/spawn-hocus";

const TIMEOUT_MS = 1000;
const servers: SpawnedHocus[] = [];

afterAll(async () => {
  await Promise.all(servers.map((server) => server.stop()));
});

/** Opens a raw socket; resolves its close code, or null if still open after `waitMs`. */
function closeCodeWithin(
  url: string,
  frame: Uint8Array,
  waitMs: number,
): Promise<number | null> {
  return new Promise((resolve) => {
    const socket = new WebSocket(url);
    const timer = setTimeout(() => {
      socket.close();
      resolve(null);
    }, waitMs);
    // A copy: `send` takes an ArrayBuffer-backed view, lib0's may not be.
    socket.onopen = () => socket.send(new Uint8Array(frame));
    socket.onclose = (event) => {
      clearTimeout(timer);
      resolve(event.code);
    };
  });
}

/** A Hocuspocus frame: document name, message type, then `fields`. */
function frame(type: number, write: (encoder: encoding.Encoder) => void) {
  const encoder = encoding.createEncoder();
  encoding.writeVarString(encoder, "auth-timer-doc");
  encoding.writeVarUint(encoder, type);
  write(encoder);
  return encoding.toUint8Array(encoder);
}

describe("hocus-server auth timer", () => {
  it("closes a socket that sends only a non-Auth frame, and keeps one that authenticates", async () => {
    const server = await spawnHocus({
      HOCUS_AUTH_TIMEOUT_MS: String(TIMEOUT_MS),
    });
    servers.push(server);
    const url = `${server.url}/?schema=3&build=test`;

    // Sync step 1 with an empty state vector: queued, never authenticated.
    const sync = frame(0, (encoder) => {
      encoding.writeVarUint(encoder, 0);
      encoding.writeVarUint8Array(encoder, Uint8Array.of(0));
    });
    // Auth, token message: the frame that stops the timer.
    const auth = frame(2, (encoder) => {
      encoding.writeVarUint(encoder, 0);
      encoding.writeVarString(encoder, "token");
    });

    const [unauthenticated, authenticated] = await Promise.all([
      closeCodeWithin(url, sync, TIMEOUT_MS * 3),
      closeCodeWithin(url, auth, TIMEOUT_MS * 3),
    ]);
    expect(unauthenticated).toBe(4408);
    expect(authenticated).toBeNull();
  }, 30_000);
});
