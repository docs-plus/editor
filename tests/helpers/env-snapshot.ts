/**
 * Saves the given env vars and returns a function that puts them back as
 * they were: set to the saved value, or deleted if they were unset. For
 * tests that change import-time env (see `importFresh`).
 */
export function snapshotEnv(keys: readonly string[]): () => void {
  const saved = keys.map((key) => [key, process.env[key]] as const);
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}
