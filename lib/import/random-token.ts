/**
 * 128 random bits as hex, for names a source must not be able to guess
 * (the sanitiser's image placeholders, a Word file's image references).
 * `getRandomValues` works outside secure contexts too, unlike
 * `crypto.randomUUID`.
 */
export function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}
