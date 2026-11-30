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
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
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

/** In the repo; `desktop/build/build.ts` stages it as `dictionaries/`. */
export const DICTIONARIES_SOURCE = "desktop/resources/dictionaries";
/** The staged folder, relative to the app root (inside `app.asar`). */
export const DICTIONARIES_STAGED = "dictionaries";

/**
 * Copies each bundled dictionary into `targetDir` unless a file of the
 * same size is already there. Written to a temp file and renamed, so a
 * crash never leaves a short file. Returns the languages that are ready;
 * a dictionary that can't be read or written is left out.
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
    try {
      if (!existsSync(target) || statSync(target).size !== dictionary.bytes) {
        const data = readFileSync(join(sourceDir, dictionary.file));
        if (data.length !== dictionary.bytes)
          throw new Error("bundled dictionary has the wrong size");
        mkdirSync(targetDir, { recursive: true });
        const temp = `${target}.${process.pid}.tmp`;
        writeFileSync(temp, data);
        renameSync(temp, target);
      }
      ready.push(dictionary.language);
    } catch {
      failed.push(dictionary.language);
    }
  }
  return { ready, failed };
}
