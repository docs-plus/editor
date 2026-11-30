/**
 * #100: the bundled Linux dictionaries. The build refuses a file that
 * doesn't match its pinned size and SHA-256; main copies each one into
 * `<userData>/Dictionaries/` once, atomically, and reports what failed.
 */
import { afterEach, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { dictionaryProblems } from "@/desktop/build/bundle-checks";
import {
  BUNDLED_DICTIONARIES,
  type BundledDictionary,
  DICTIONARIES_SOURCE,
  seedDictionaries,
} from "@/desktop/main/dictionaries";

const ROOT = resolve(import.meta.dir, "../../../..");
const SOURCE = join(ROOT, DICTIONARIES_SOURCE);
const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "tinydocy-dict-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const fake: BundledDictionary = {
  language: "xx-XX",
  file: "xx-XX-10-2.bdic",
  bytes: 4,
  sha256: "88d4266fd4e6338d13b845fcf289579d209c897823b9217da3e161936f031589",
};

test("the repo's dictionaries match their pins, and the licences ship beside them", () => {
  expect(dictionaryProblems(SOURCE, BUNDLED_DICTIONARIES)).toEqual([]);
  expect(BUNDLED_DICTIONARIES.map((d) => d.language)).toEqual(["en-US"]);
  const files = readdirSync(SOURCE);
  expect(files).toContain("README_en_US.txt");
  expect(files).toContain("LICENSE.chromium-hunspell-dictionaries");
  expect(files).toContain("README.chromium");
  expect(files).toContain("SOURCE.md");
  const source = readFileSync(join(SOURCE, "SOURCE.md"), "utf8");
  for (const d of BUNDLED_DICTIONARIES) {
    expect(source).toContain(d.file);
    expect(source).toContain(d.sha256);
  }
});

test("dictionaryProblems reports a missing, short or altered file", () => {
  const dir = tempDir();
  expect(dictionaryProblems(dir, [fake])).toEqual([
    "dictionary xx-XX-10-2.bdic is missing",
  ]);
  writeFileSync(join(dir, fake.file), "abc");
  expect(dictionaryProblems(dir, [fake])).toEqual([
    "dictionary xx-XX-10-2.bdic is 3 bytes, not 4",
  ]);
  writeFileSync(join(dir, fake.file), "abce");
  expect(dictionaryProblems(dir, [fake])).toEqual([
    "dictionary xx-XX-10-2.bdic does not match its pinned SHA-256",
  ]);
  writeFileSync(join(dir, fake.file), "abcd");
  expect(dictionaryProblems(dir, [fake])).toEqual([]);
});

test("seedDictionaries copies each dictionary once and leaves no temp file", () => {
  const target = join(tempDir(), "Dictionaries");
  expect(seedDictionaries(SOURCE, target)).toEqual({
    ready: ["en-US"],
    failed: [],
  });
  const copied = join(target, "en-US-10-2.bdic");
  expect(dictionaryProblems(target, BUNDLED_DICTIONARIES)).toEqual([]);
  expect(readdirSync(target)).toEqual(["en-US-10-2.bdic"]);

  // Present with the right size: not rewritten.
  const before = statSync(copied).mtimeMs;
  expect(seedDictionaries(SOURCE, target).ready).toEqual(["en-US"]);
  expect(statSync(copied).mtimeMs).toBe(before);
});

test("seedDictionaries replaces a truncated or altered copy", () => {
  const source = tempDir();
  const target = tempDir();
  writeFileSync(join(source, fake.file), "abcd");
  for (const stale of ["ab", "abce"]) {
    // "abce" has the right size: only the SHA-256 tells it apart.
    writeFileSync(join(target, fake.file), stale);
    expect(seedDictionaries(source, target, [fake])).toEqual({
      ready: ["xx-XX"],
      failed: [],
    });
    expect(readFileSync(join(target, fake.file), "utf8")).toBe("abcd");
  }
});

test("seedDictionaries deletes the language's other versions, and nothing else", () => {
  const source = tempDir();
  const target = tempDir();
  writeFileSync(join(source, fake.file), "abcd");
  for (const name of [
    "xx-XX-10-1.bdic",
    "xx-XX-9-3.bdic",
    "xx-XX-notes.bdic",
    "yy-YY-10-1.bdic",
    "custom-words.txt",
  ])
    writeFileSync(join(target, name), "old");
  seedDictionaries(source, target, [fake]);
  expect(readdirSync(target).sort()).toEqual([
    "custom-words.txt",
    "xx-XX-10-2.bdic",
    "xx-XX-notes.bdic",
    "yy-YY-10-1.bdic",
  ]);
});

test("a failed write leaves no temp file behind", () => {
  const source = tempDir();
  const target = tempDir();
  writeFileSync(join(source, fake.file), "abcd");
  // A non-empty directory where the dictionary goes: the rename fails.
  mkdirSync(join(target, fake.file));
  writeFileSync(join(target, fake.file, "keep"), "");
  expect(seedDictionaries(source, target, [fake])).toEqual({
    ready: [],
    failed: ["xx-XX"],
  });
  expect(readdirSync(target)).toEqual([fake.file]);
});

test("seedDictionaries reports a missing or altered source as failed", () => {
  const source = tempDir();
  const target = join(tempDir(), "Dictionaries");
  expect(seedDictionaries(source, target, [fake])).toEqual({
    ready: [],
    failed: ["xx-XX"],
  });
  writeFileSync(join(source, fake.file), "abcdef");
  expect(seedDictionaries(source, target, [fake]).failed).toEqual(["xx-XX"]);
  writeFileSync(join(source, fake.file), "abce");
  expect(seedDictionaries(source, target, [fake]).failed).toEqual(["xx-XX"]);
  mkdirSync(target, { recursive: true });
  expect(readdirSync(target)).toEqual([]);
});
