/**
 * Bundled Hunspell dictionaries for Linux (#100; offline data-model
 * revision §6). Electron-free, so the build script can import it.
 *
 * Chromium looks for `<userData>/Dictionaries/<file>` before downloading.
 * A `file://` download URL can't replace that: the browser's URL loader has
 * no `file:` handler (`ERR_UNKNOWN_URL_SCHEME`, Electron 45 on Linux). So
 * main copies each bundled file there before `ready`. Source and licences:
 * `desktop/resources/dictionaries/SOURCE.md`.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export type BundledDictionary = {
  /** The spellchecker language (`session.setSpellCheckerLanguages`). */
  language: string;
  /** Chromium's versioned file name; it changes with Chromium. */
  file: string;
  bytes: number;
  sha256: string;
};

export const BUNDLED_DICTIONARIES: readonly BundledDictionary[] = [
  {
    language: "en-US",
    file: "en-US-10-2.bdic",
    bytes: 451_982,
    sha256: "b0d80e6b6c5491879365e176ecbd98074602a663429bcfcfb0a5a8375c051f13",
  },
];

/** In the repo; `desktop/build/build.ts` stages the `.bdic` files. */
export const DICTIONARIES_SOURCE = "desktop/resources/dictionaries";
/** The staged folder, relative to the app root (inside `app.asar`). */
export const DICTIONARIES_STAGED = "dictionaries";

const sha256Of = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");

function matches(path: string, dictionary: BundledDictionary): boolean {
  if (!existsSync(path) || statSync(path).size !== dictionary.bytes)
    return false;
  return sha256Of(readFileSync(path)) === dictionary.sha256;
}

/** True for any version of `language`'s file, e.g. `en-US-10-1.bdic`. */
export const isVersionOf = (language: string, name: string) =>
  name.startsWith(`${language}-`) &&
  /^\d+-\d+\.bdic$/.test(name.slice(language.length + 1));

/**
 * Copies each bundled dictionary into `targetDir` unless an identical one
 * (same SHA-256) is already there, then deletes that language's other
 * versions, which this Electron no longer reads. Written to a temp file and
 * renamed, so a crash never leaves a short file, and a failed write removes
 * its temp file. Returns the languages that are ready; a dictionary that
 * can't be read, verified or written is left out.
 */
export function seedDictionaries(
  sourceDir: string,
  targetDir: string,
  dictionaries: readonly BundledDictionary[] = BUNDLED_DICTIONARIES,
): { ready: string[]; failed: string[] } {
  const ready: string[] = [];
  const failed: string[] = [];
  for (const dictionary of dictionaries) {
    const target = join(targetDir, dictionary.file);
    const temp = `${target}.${process.pid}.tmp`;
    try {
      if (!matches(target, dictionary)) {
        const data = readFileSync(join(sourceDir, dictionary.file));
        if (sha256Of(data) !== dictionary.sha256)
          throw new Error("bundled dictionary does not match its pin");
        mkdirSync(targetDir, { recursive: true });
        writeFileSync(temp, data);
        renameSync(temp, target);
      }
      ready.push(dictionary.language);
    } catch {
      rmSync(temp, { force: true });
      failed.push(dictionary.language);
      continue;
    }
    try {
      for (const name of readdirSync(targetDir))
        if (name !== dictionary.file && isVersionOf(dictionary.language, name))
          rmSync(join(targetDir, name), { force: true });
    } catch {
      // Pruning is housekeeping: the current dictionary is in place.
    }
  }
  return { ready, failed };
}
