/**
 * `identity.*` (P4.0; preferences design §5.12): the name and colour shown
 * to collaborators, kept in `meta('identity')`. Main checks every write with
 * the same F2 rules the web uses (`lib/user-identity.ts`): the name is
 * cleaned (controls, bidi overrides, Zalgo runs) and capped at 32
 * graphemes, and the colour must be one of the palette's. A stored value
 * that no longer passes (a newer build's, or a damaged row) reads as null,
 * so a renderer never draws what main wouldn't accept.
 *
 * Electron-free, like `doc-handlers.ts`, which serves these handlers.
 */

import { normalizeName, toCaretColor } from "@/lib/identity-rules";

import { fail, type IpcResult, ok } from "../shared/errors";
import type { IdentityValue } from "../shared/ipc-contract";

/** The identity if both fields pass the F2 rules, else null. */
export function validIdentity(raw: unknown): IdentityValue | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const name = normalizeName(record.name);
  const color = toCaretColor(record.color);
  return name.ok && color ? { name: name.name, color } : null;
}

/** `meta('identity')` as stored, or null when absent or invalid. */
export function parseStoredIdentity(json: string | null): IdentityValue | null {
  if (json === null) return null;
  try {
    return validIdentity(JSON.parse(json));
  } catch {
    return null;
  }
}

type IdentityStorage = {
  read: () => Promise<string | null>;
  write: (json: string) => Promise<null>;
};

export function createIdentityHandlers(storage: IdentityStorage) {
  return {
    async get(): Promise<IpcResult<IdentityValue | null>> {
      return ok(parseStoredIdentity(await storage.read()));
    },
    async set(raw: unknown): Promise<IpcResult<IdentityValue>> {
      const identity = validIdentity(raw);
      if (!identity) return fail("invalid_argument");
      await storage.write(JSON.stringify(identity));
      return ok(identity);
    },
  };
}
