/**
 * `SecretStore` on desktop (architecture §4; plan Appendix A, P4.4): a
 * share's secrets sealed with Electron's `safeStorage` before the storage
 * worker writes them to `remotes`, so the worker, the library file, its
 * daily copies and the repair rebuild only ever hold sealed bytes.
 *
 * - macOS (Keychain) and Windows (DPAPI) always encrypt.
 * - Linux encrypts with libsecret or KWallet; without a keyring Electron
 *   falls back to `basic_text`, a fixed key. {@link protection} reports
 *   that as `plain_text`, and the consent window discloses it before the
 *   first share.
 * - No encryption at all (`isEncryptionAvailable()` false before `ready`,
 *   or a broken keychain): sealing refuses (`secrets_unavailable`), and
 *   nothing is shared rather than stored in the clear.
 *
 * Electron-free: the adapter passes `safeStorage` in.
 */
import type { SecretProtection } from "@/lib/platform/secret-store";

/** The part of `safeStorage` this uses. */
export type SafeStorageLike = {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(sealed: Buffer): string;
  /** Linux only (Electron's `getSelectedStorageBackend`). */
  getSelectedStorageBackend?(): string;
};

export class SecretsUnavailableError extends Error {
  readonly code = "secrets_unavailable";
  constructor() {
    super("secrets_unavailable");
  }
}

export type Sealer = {
  protection(): SecretProtection;
  seal(secret: Uint8Array): Uint8Array;
  open(sealed: Uint8Array): Uint8Array;
};

/** Backends that store with a fixed key: no real protection. */
const PLAIN_BACKENDS = new Set(["basic_text", "unknown"]);

export function createSealer(
  safe: SafeStorageLike,
  platform: NodeJS.Platform,
): Sealer {
  const available = () => {
    try {
      return safe.isEncryptionAvailable();
    } catch {
      return false;
    }
  };
  return {
    protection() {
      if (platform !== "linux") return "os_keychain";
      const backend = safe.getSelectedStorageBackend?.() ?? "unknown";
      return PLAIN_BACKENDS.has(backend) ? "plain_text" : "os_keychain";
    },
    seal(secret) {
      if (!available()) throw new SecretsUnavailableError();
      // `encryptString` takes text: the secret travels as base64url inside.
      return new Uint8Array(
        safe.encryptString(Buffer.from(secret).toString("base64url")),
      );
    },
    open(sealed) {
      if (!available()) throw new SecretsUnavailableError();
      return new Uint8Array(
        Buffer.from(safe.decryptString(Buffer.from(sealed)), "base64url"),
      );
    },
  };
}
