/**
 * Taps on a `HocuspocusProviderWebsocket`'s incoming frames, for tests
 * against a real Hocus: frames lost with a dropped socket, or a server that
 * never echoes sync checks. Each returns its restore.
 */
import * as decoding from "lib0/decoding";

import { parseSyncChecked } from "@/lib/sync/sync-check";

type Socket = { emit: (event: string, ...args: unknown[]) => unknown };

/** Drops the frames `socket` receives that `drop` picks. */
function dropWhere(socket: Socket, drop: (data: unknown) => boolean) {
  const emit = socket.emit.bind(socket);
  socket.emit = (event: string, ...args: unknown[]) =>
    event === "message" && drop((args[0] as MessageEvent).data)
      ? undefined
      : emit(event, ...args);
  return () => {
    socket.emit = emit;
  };
}

/** Drops what `socket` receives until the restore: frames lost with it. */
export const dropIncoming = (socket: Socket) => dropWhere(socket, () => true);

/** Whether `data` is a sync check's echo. */
function isEcho(data: unknown): boolean {
  try {
    const decoder = decoding.createDecoder(new Uint8Array(data as ArrayBuffer));
    decoding.readVarString(decoder);
    if (decoding.readVarUint(decoder) !== 5) return false;
    return parseSyncChecked(decoding.readVarString(decoder)) !== null;
  } catch {
    return false;
  }
}

/**
 * Drops the sync-check echoes `socket` receives, as from a Hocus older
 * than #434, which reads checks and answers nothing.
 */
export const dropEchoes = (socket: Socket) => dropWhere(socket, isEcho);
