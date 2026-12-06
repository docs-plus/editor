/**
 * Production's build flags (`deploy/production.env`) for the bundle checks
 * (#475). `scripts/deploy.sh` copies the file to `.env.production.local`
 * before `bun run build`; CI's "Bundle fences (production flags)" job does
 * the same, then runs each check with `--production-flags`, which reads
 * the flags from the file instead of the process env (Bun itself loads
 * `.env.production.local` only when `NODE_ENV` is `production`). So the
 * fences measure the build production ships, and follow the file when it
 * changes.
 *
 *   rm -rf .next && cp deploy/production.env .env.production.local
 *   bun run build
 *   bun scripts/check-editor-chunk-size.ts --production-flags
 *   bun scripts/check-library-chunk-size.ts --production-flags
 *   rm .env.production.local
 *
 * Don't skip the last line: the file is git-ignored, and left in place it
 * quietly turns production's flags on in every later local build. Values
 * are taken literally: quotes and `#` comments after a value stay part of
 * it (the allowlist in `production-env.test.ts` rejects such values).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const PRODUCTION_FLAGS_FILE = "deploy/production.env";
export const PRODUCTION_FLAGS_ARG = "--production-flags";

/**
 * The file's `KEY=value` assignments, in order. Blank lines and `#`
 * comments are skipped; any other line throws, so a line the checks can't
 * read never passes silently.
 */
export function parseFlags(
  source: string,
  file = PRODUCTION_FLAGS_FILE,
): [string, string][] {
  return source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
      if (!match) throw new Error(`${file}: not KEY=value: ${line}`);
      return [match[1], match[2]];
    });
}

/** `deploy/production.env` under `root`, as a flag map. */
export function readProductionFlags(
  root = process.cwd(),
): Record<string, string> {
  const path = join(root, PRODUCTION_FLAGS_FILE);
  return Object.fromEntries(parseFlags(readFileSync(path, "utf8")));
}

export type FlagEnv = Readonly<Record<string, string | undefined>>;

export interface CheckFlags {
  /** True when the check measures a build made with production's flags. */
  production: boolean;
  /** The flags that build was made with. */
  env: FlagEnv;
}

/**
 * The flags a bundle check reads: production's file with
 * `--production-flags`, else the process env (the default build's).
 */
export function checkFlags(
  argv: readonly string[] = process.argv,
  env: FlagEnv = process.env,
  root = process.cwd(),
): CheckFlags {
  if (!argv.includes(PRODUCTION_FLAGS_ARG)) return { production: false, env };
  return { production: true, env: readProductionFlags(root) };
}
