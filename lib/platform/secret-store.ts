/**
 * `SecretStore` (Live): where a device keeps a share's secrets between runs
 * (desktop architecture §4, D-A9; plan P4.0, Appendix A P4.4).
 *
 * Adapters:
 * - desktop: main only. Secrets are sealed with Electron's `safeStorage`
 *   before the storage worker writes them to `remotes` (the worker sees
 *   only sealed bytes). Linux without a keyring falls back to plain text,
 *   which P4.4 discloses before the first share.
 * - web library: `IdbSecretStore`, unencrypted (web library §8.2).
 *
 * Rules:
 * - Owner secrets never leave main on desktop; the renderer gets the edit
 *   secret `e` (and the tokens derived from it) only while the live
 *   document is open (plan §4 "Security model").
 * - A secret is never logged, put in an error, a URL or a diagnostics line.
 * - Deleting a document (purge) deletes its secrets with it.
 *
 * Types only: no runtime imports.
 */

/** Which secret of a share. `view` is stored only by someone who joined with a view link. */
export type SecretKind = "edit" | "view" | "owner";

/** Whether sealed secrets are really encrypted on this device. */
export type SecretProtection = "os_keychain" | "plain_text";

export interface SecretStore {
  /** How secrets are protected here (the Linux disclosure). */
  protection(): Promise<SecretProtection>;
  /** The secret's bytes, or null when this device has none of that kind. */
  get(docId: string, kind: SecretKind): Promise<Uint8Array | null>;
  /** Seals and stores the secret, replacing any earlier one of that kind. */
  put(docId: string, kind: SecretKind, secret: Uint8Array): Promise<void>;
  /** Forgets every secret of the document (Stop sharing, Keep as Local). */
  forget(docId: string): Promise<void>;
}
