import {
  type NameResult,
  normalizeName,
  parseStoredIdentity,
  randomIdentity,
  toCaretColor,
  type UserIdentity,
} from "@/lib/identity-rules";

export * from "@/lib/identity-rules";

const STORAGE_KEY = "tinydocy-user";

/**
 * Fired on `window` when Settings › General (W13) saved a new identity, so
 * the editor's status card shows it and tells collaborators.
 */
export const IDENTITY_CHANGE_EVENT = "tinydocy:identity-change";

/**
 * The session's identity when storage is blocked, empty or not writable, so
 * every caller sees the same one. Updated by every successful read and save.
 */
let memory: UserIdentity | null = null;
/**
 * Set while the last write failed (blocked or full storage): storage then
 * holds an older identity than `memory`, so reads return `memory`.
 */
let writeFailed = false;

function sessionIdentity(): UserIdentity {
  memory ??= randomIdentity();
  return memory;
}

function readStored(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStored(identity: UserIdentity): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(identity));
    writeFailed = false;
  } catch {
    // Blocked or full: the in-memory identity lasts for the session.
    writeFailed = true;
  }
}

export function getUserIdentity(): UserIdentity {
  if (typeof window === "undefined") return randomIdentity();

  const fallback = sessionIdentity();
  if (writeFailed) return fallback;
  const raw = readStored();
  if (raw === null) {
    writeStored(fallback);
    return fallback;
  }

  const identity = parseStoredIdentity(raw, fallback);
  if (JSON.stringify(identity) !== raw) writeStored(identity);
  memory = identity;
  return identity;
}

/**
 * Validates and stores the identity. An invalid name is refused and nothing
 * changes; a colour outside the palette keeps the current one. Never throws.
 */
export function saveUserIdentity(identity: UserIdentity): NameResult {
  const result = normalizeName(identity.name);
  if (!result.ok) return result;
  const next: UserIdentity = {
    name: result.name,
    color: toCaretColor(identity.color) ?? sessionIdentity().color,
  };
  memory = next;
  writeStored(next);
  return result;
}
