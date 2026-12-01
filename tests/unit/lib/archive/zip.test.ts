import { describe, expect, it } from "bun:test";

import { strToU8, Zip, ZipPassThrough, zipSync } from "fflate";

import {
  checkArchivePath,
  createZipWriter,
  decodeName,
  memorySink,
  readZipEntries,
  ZIP_IMPORT_LIMITS,
  type ZipLimits,
  type ZipSink,
} from "@/lib/archive/zip";
import {
  rawZip as buildZip,
  z64LocalHeaderOnly,
} from "@/tests/helpers/raw-zip";

async function readAll(
  input: Uint8Array | Blob,
  limits?: ZipLimits,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for await (const entry of readZipEntries(input, limits)) {
    out[entry.path] = new TextDecoder().decode(entry.data);
  }
  return out;
}

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  return new Uint8Array(Buffer.concat(chunks));
}

/** A zip whose entries carry exactly these names (fflate writes any name). */
function rawZip(names: readonly string[], data = strToU8("x")): Uint8Array {
  const chunks: Uint8Array[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(chunk);
  });
  for (const name of names) {
    const file = new ZipPassThrough(name);
    zip.add(file);
    file.push(data, true);
  }
  zip.end();
  return concat(chunks);
}

describe("checkArchivePath", () => {
  it("accepts relative paths of safe segments", () => {
    for (const path of [
      "library.json",
      "Documents/Q4 plan-1a2b3c4d.tinydoc",
      "Documents/a/b/ünïcode – name.md",
      "Documents/",
      ".hidden",
    ])
      expect(checkArchivePath(path)).toBeNull();
  });

  it("refuses traversal, absolute, drive, backslash and control paths", () => {
    expect(checkArchivePath("")).toBe("empty");
    expect(checkArchivePath("../x")).toBe("dot_segment");
    expect(checkArchivePath("a/../../x")).toBe("dot_segment");
    expect(checkArchivePath("a/./x")).toBe("dot_segment");
    expect(checkArchivePath("/etc/passwd")).toBe("absolute");
    expect(checkArchivePath("C:/Windows/x")).toBe("absolute");
    expect(checkArchivePath("c:x")).toBe("absolute");
    expect(checkArchivePath("a\\..\\x")).toBe("backslash");
    expect(checkArchivePath("a\u0000b")).toBe("control");
    expect(checkArchivePath("a//b")).toBe("empty_segment");
    expect(checkArchivePath("a".repeat(1025))).toBe("too_long");
    expect(checkArchivePath(Array(33).fill("a").join("/"))).toBe("too_deep");
  });
});

describe("zip writer", () => {
  it("round-trips files, deflated or stored, in order", async () => {
    const sink = memorySink();
    const writer = await createZipWriter(sink);
    await writer.add("library.json", strToU8('{"format":1}'));
    await writer.add("Documents/A/b.md", strToU8("# Hello\n".repeat(500)));
    await writer.add("assets/x.png", strToU8("PNG"), { compress: false });
    await writer.finish();
    const files = await readAll(concat(sink.chunks));
    expect(Object.keys(files)).toEqual([
      "library.json",
      "Documents/A/b.md",
      "assets/x.png",
    ]);
    expect(files["Documents/A/b.md"]).toBe("# Hello\n".repeat(500));
    // Also as a Blob, the way an import reads a picked file.
    const blob = new Blob(sink.chunks as Uint8Array<ArrayBuffer>[]);
    expect(Object.keys(await readAll(blob))).toHaveLength(3);
  });

  it("refuses unsafe and duplicate paths it would not read back", async () => {
    const writer = await createZipWriter(memorySink());
    expect(await code(writer.add("../x", strToU8("x")))).toBe("unsafe_path");
    expect(await code(writer.add("dir/", strToU8("x")))).toBe("unsafe_path");
    await writer.add("a.md", strToU8("x"));
    expect(await code(writer.add("a.md", strToU8("y")))).toBe("duplicate_path");
  });

  it("waits for a slow sink before the next file (backpressure)", async () => {
    let inFlight = 0;
    let most = 0;
    const sink: ZipSink = {
      async write() {
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight -= 1;
      },
      close() {},
    };
    const writer = await createZipWriter(sink);
    let resolved = 0;
    for (let n = 0; n < 5; n++) {
      await writer.add(`f${n}.md`, strToU8(`file ${n}`));
      resolved += 1;
      // Every byte of the file reached the sink before `add` resolved.
      expect(inFlight).toBe(0);
    }
    await writer.finish();
    expect(resolved).toBe(5);
    expect(most).toBe(1);
  });

  it("abort stops the archive and aborts the sink", async () => {
    let aborted = false;
    const writer = await createZipWriter({
      write() {},
      close() {
        throw new Error("never closed");
      },
      abort() {
        aborted = true;
      },
    });
    await writer.add("a.md", strToU8("x"));
    await writer.abort();
    expect(aborted).toBe(true);
    expect(await code(writer.add("b.md", strToU8("x")))).toBe("aborted");
  });

  it("a failing sink rejects the add that hit it", async () => {
    const writer = await createZipWriter({
      write() {
        throw new DOMException("full", "QuotaExceededError");
      },
      close() {},
    });
    await expect(writer.add("a.md", strToU8("x"))).rejects.toThrow("full");
  });
});

describe("zip reader (hostile archives)", () => {
  const small: ZipLimits = {
    ...ZIP_IMPORT_LIMITS,
    maxEntries: 3,
    maxEntryBytes: 4096,
    maxTotalBytes: 6000,
  };

  it("refuses traversal and absolute entry names", async () => {
    for (const name of [
      "../evil.tinydoc",
      "Documents/../../evil",
      "/abs.md",
      "C:/x.md",
      "a\\..\\b.md",
    ]) {
      expect(await code(readAll(rawZip([name])))).toBe("unsafe_path");
    }
  });

  it("refuses duplicate entry names", async () => {
    expect(await code(readAll(rawZip(["a.md", "a.md"])))).toBe(
      "duplicate_path",
    );
  });

  it("skips directory entries and macOS litter", async () => {
    const files = await readAll(
      rawZip([
        "Documents/",
        "Documents/a.md",
        "__MACOSX/._a.md",
        "x/.DS_Store",
      ]),
    );
    expect(Object.keys(files)).toEqual(["Documents/a.md"]);
  });

  it("caps the entry count", async () => {
    expect(await code(readAll(rawZip(["a", "b", "c", "d"]), small))).toBe(
      "too_many_entries",
    );
    expect(Object.keys(await readAll(rawZip(["a", "b", "c"]), small))).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("caps one entry and the total by the inflated bytes, not the header", async () => {
    const big = zipSync({ "a.md": new Uint8Array(5000) });
    expect(await code(readAll(big, small))).toBe("entry_too_large");
    const many = zipSync({
      "a.md": new Uint8Array(4000),
      "b.md": new Uint8Array(4000),
    });
    expect(await code(readAll(many, small))).toBe("too_large");
  });

  it("stops a zip bomb at the ratio cap", async () => {
    // 64 MiB of zeros deflates to about 64 KB: 1000×.
    const bomb = zipSync({ "bomb.tinydoc": new Uint8Array(64 * 1024 * 1024) });
    expect(bomb.length).toBeLessThan(200_000);
    expect(await code(readAll(bomb))).toBe("bomb");
  });

  it("refuses what isn't a zip, and truncated or damaged archives", async () => {
    expect(await code(readAll(strToU8("not a zip at all")))).toBe("corrupt");
    expect(await code(readAll(new Uint8Array(0)))).toBe("corrupt");
    const good = zipSync({ "a.md": strToU8("hello ".repeat(1000)) });
    expect(await code(readAll(good.subarray(0, 40)))).toBe("corrupt");
    const damaged = good.slice();
    damaged.fill(0xff, 40, 60);
    expect(await code(readAll(damaged))).toBe("corrupt");
  });

  it("refuses compression methods other than stored and deflate", async () => {
    const bzip = buildZip([
      {
        name: "a.md",
        content: strToU8("hello"),
        method: 0,
        central: { method: 12 },
        local: { method: 12 },
      },
    ]);
    expect(await code(readAll(bzip))).toBe("unsupported");
  });

  it("stopping the loop early stops reading", async () => {
    const zip = zipSync({ "a.md": strToU8("a"), "b.md": strToU8("b") });
    const seen: string[] = [];
    for await (const entry of readZipEntries(zip)) {
      seen.push(entry.path);
      break;
    }
    expect(seen).toEqual(["a.md"]);
  });
});

describe("zip reader (review round 1)", () => {
  it("never hangs on a local header claiming ZIP64 sizes (fflate's z64e loop)", async () => {
    expect(await code(readAll(z64LocalHeaderOnly()))).toBe("corrupt");
    // A regression loops forever: the test runner's timeout catches it.
    // And ZIP64 sizes in the directory are refused, not followed.
    const z64 = buildZip([
      { name: "a.md", content: strToU8("x"), central: { size: 0xffffffff } },
    ]);
    expect(await code(readAll(z64))).toBe("unsupported");
  });

  it("stops a data-descriptor bomb before inflating it", async () => {
    // Sizes only in the descriptor and the directory: the directory's say.
    const bomb = buildZip([
      {
        name: "a.tinydoc",
        content: new Uint8Array(8 * 1024 * 1024),
        descriptor: true,
      },
    ]);
    expect(bomb.length).toBeLessThan(100_000);
    expect(await code(readAll(bomb))).toBe("bomb");
    // A directory that understates the size: one byte past it stops inflation.
    const lying = buildZip([
      {
        name: "a.md",
        content: new Uint8Array(200_000),
        descriptor: true,
        central: { size: 1000 },
      },
    ]);
    expect(await code(readAll(lying))).toBe("bomb");
  });

  it("checks the ratio from 64 KiB, so a 1 MiB entry can't hide under a floor", async () => {
    const zip = buildZip([
      { name: "a.md", content: new Uint8Array(1024 * 1024) },
    ]);
    expect(await code(readAll(zip))).toBe("bomb");
    // Real text is far below the ratio.
    // Very repetitive text is still far below the ratio.
    const text = strToU8(
      "Lorem ipsum dolor sit amet, consectetur. ".repeat(3000),
    );
    expect(
      Object.keys(await readAll(buildZip([{ name: "t.md", content: text }]))),
    ).toEqual(["t.md"]);
  });

  it("refuses overlapping entries and a local header that disagrees with the directory", async () => {
    const overlap = buildZip([
      { name: "a.md", content: strToU8("aaaa".repeat(100)) },
      { name: "b.md", content: strToU8("b"), central: { offset: 0 } },
    ]);
    expect(await code(readAll(overlap))).toBe("bomb");
    const smuggled = buildZip([
      { name: "a.md", content: strToU8("a"), local: { name: "../evil.md" } },
    ]);
    expect(await code(readAll(smuggled))).toBe("corrupt");
    // An entry the directory doesn't list is never read.
    const between = buildZip([{ name: "a.md", content: strToU8("a") }], {
      between: buildZip([{ name: "../hidden.md", content: strToU8("x") }]),
    });
    expect(Object.keys(await readAll(between))).toEqual(["a.md"]);
  });

  it("refuses a checksum or size mismatch", async () => {
    expect(
      await code(
        readAll(
          buildZip([
            { name: "a.md", content: strToU8("a"), central: { crc: 1 } },
          ]),
        ),
      ),
    ).toBe("corrupt");
    expect(
      await code(
        readAll(
          buildZip([
            {
              name: "a.md",
              content: strToU8("abc"),
              method: 0,
              central: { size: 2, compressed: 2 },
            },
          ]),
        ),
      ),
    ).toBe("corrupt");
  });

  it("refuses encrypted entries and names that collide or hide their meaning", async () => {
    expect(
      await code(
        readAll(
          buildZip([{ name: "a.md", content: strToU8("a"), flags: 0x801 }]),
        ),
      ),
    ).toBe("unsupported");
    expect(
      await code(
        readAll(
          buildZip([
            { name: "Notes.md", content: strToU8("a") },
            { name: "NOTES.md", content: strToU8("b") },
          ]),
        ),
      ),
    ).toBe("duplicate_path");
    expect(
      await code(
        readAll(
          buildZip([
            { name: "caf\u00e9.md", content: strToU8("a") },
            { name: "cafe\u0301.md", content: strToU8("b") },
          ]),
        ),
      ),
    ).toBe("duplicate_path");
    expect(
      await code(
        readAll(buildZip([{ name: "a\u202Edm.exe", content: strToU8("a") }])),
      ),
    ).toBe("unsafe_path");
    expect(
      await code(
        readAll(buildZip([{ name: "a\u0085.md", content: strToU8("a") }])),
      ),
    ).toBe("unsafe_path");
  });

  it("skips directories and litter without inflating them", async () => {
    const zip = buildZip([
      { name: "Documents/", content: new Uint8Array(0), method: 0 },
      // Litter that would be a bomb if it were inflated.
      {
        name: "__MACOSX/._a.md",
        content: new Uint8Array(200),
        central: { crc: 1 },
      },
      { name: "Documents/a.md", content: strToU8("a") },
    ]);
    expect(Object.keys(await readAll(zip))).toEqual(["Documents/a.md"]);
  });

  it("counts the directory's entries against the cap", async () => {
    const names = Array.from({ length: 4 }, (_, n) => ({
      name: `d${n}/`,
      content: new Uint8Array(0),
      method: 0 as const,
    }));
    expect(
      await code(
        readAll(buildZip(names), { ...ZIP_IMPORT_LIMITS, maxEntries: 3 }),
      ),
    ).toBe("too_many_entries");
  });
});

describe("zip writer limits (review round 1)", () => {
  it("refuses what the reader would refuse, with the reader's codes", async () => {
    const limits = {
      ...ZIP_IMPORT_LIMITS,
      maxEntries: 2,
      maxEntryBytes: 10,
      maxTotalBytes: 15,
    };
    const writer = await createZipWriter(memorySink(), limits);
    expect(await code(writer.add("big.md", new Uint8Array(11)))).toBe(
      "entry_too_large",
    );
    await writer.add("a.md", new Uint8Array(10));
    expect(await code(writer.add("b.md", new Uint8Array(6)))).toBe("too_large");
    await writer.add("b.md", new Uint8Array(5));
    expect(await code(writer.add("c.md", new Uint8Array(1)))).toBe(
      "too_many_entries",
    );
    expect(await code(writer.add("A.MD", new Uint8Array(1)))).toBe(
      "duplicate_path",
    );
  });
});

describe("zip reader (review round 2)", () => {
  it("reads names as UTF-8 when valid, whatever bit 11 says, else CP437", () => {
    const utf8 = new TextEncoder().encode("中文笔记.md");
    // macOS Archive Utility: UTF-8 bytes, bit 11 clear.
    expect(decodeName(utf8, 0)).toBe("中文笔记.md");
    expect(decodeName(utf8, 0x800)).toBe("中文笔记.md");
    // Old DOS tools: CP437, which isn't valid UTF-8 here.
    expect(
      decodeName(new Uint8Array([0x82, 0x74, 0x65, 0x2e, 0x6d, 0x64]), 0),
    ).toBe("éte.md");
    expect(decodeName(new Uint8Array([0x81, 0xe1]), 0)).toBe("üß");
    // With bit 11 set, invalid UTF-8 is refused.
    expect(decodeName(new Uint8Array([0x82]), 0x800)).toBeNull();
  });

  it("imports a UTF-8 name written without the UTF-8 flag", async () => {
    const zip = buildZip([
      { name: "Notes/中文笔记.md", content: strToU8("x"), flags: 0 },
    ]);
    expect(Object.keys(await readAll(zip))).toEqual(["Notes/中文笔记.md"]);
  });

  it("reports 65,535 entries (ZIP64's marker) as too many", async () => {
    const zip = buildZip([{ name: "a.md", content: strToU8("a") }], {
      end: { count: 0xffff },
    });
    expect(await code(readAll(zip))).toBe("too_many_entries");
  });
});
