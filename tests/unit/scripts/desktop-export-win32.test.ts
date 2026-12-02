/**
 * #103 on Windows, run on any OS: Next 16.4's export names each segment
 * payload with `convertSegmentPathToStaticExportFilename` over a segment
 * path from `path.relative`, so on Windows the `\` separator survives and
 * the payload lands in a `__next.<segment>/` directory instead of under the
 * dotted name the client asks for. These tests replay Next's own naming
 * with `path.win32` into an in-memory Windows `out\`, then run
 * `flattenSegmentLayout` over it with `path.win32`.
 *
 * Only a Windows export (`bun run build:desktop` on Windows) confirms the
 * real filesystem's behaviour; the spike's listing of one is in
 * `docs/research/spike-evidence/windows-export/repro-out-listing.txt`.
 */
import { describe, expect, it } from "bun:test";
import { posix, win32 } from "node:path";

import { convertSegmentPathToStaticExportFilename } from "next/dist/shared/lib/segment-cache/segment-value-encoding";

import { resolveExportFile } from "@/desktop/shared/export-paths";
import {
  BUSY_RETRY_MS,
  flattenSegmentLayout,
  type SegmentLayoutHost,
} from "@/scripts/desktop-export";

const OUT = "C:\\a\\editor\\out";
const SEGMENTS = "C:\\a\\editor\\.next\\server\\app";
const RSC_SEGMENT_SUFFIX = ".segment.rsc";

/** The pages and segment files of the spike's repro app and our export. */
const ROUTES: Record<string, string[][]> = {
  "/": [["_tree"], ["_full"], ["__PAGE__"]],
  "/about": [["_tree"], ["_full"], ["about", "__PAGE__"]],
  "/_not-found": [["_tree"], ["_full"], ["_not-found", "__PAGE__"]],
  "/docs/guide": [["_tree"], ["docs", "guide"], ["docs", "guide", "__PAGE__"]],
};

/**
 * Where Next 16.4.6's `exportAppImpl` writes each segment payload, with
 * `path` as the OS's path module: `relative` from the segments directory,
 * `'/' + …`, `convertSegmentPathToStaticExportFilename`, `join` under the
 * route. Only the last step is Next's own code: a Next fix there makes the
 * flatten test fail, but a fix that only changes how Next builds the
 * segment path (`collectSegmentPaths`) leaves this replay, and the test,
 * unchanged.
 */
function nextExportPaths(path: typeof win32 | typeof posix, out: string) {
  const files: string[] = [];
  for (const [route, segments] of Object.entries(ROUTES)) {
    const routeSegments = path.join(SEGMENTS, ...route.split("/"));
    for (const parts of segments) {
      const source = path.relative(
        routeSegments,
        path.join(routeSegments, ...parts) + RSC_SEGMENT_SUFFIX,
      );
      const segmentPath = `/${source.slice(0, -RSC_SEGMENT_SUFFIX.length)}`;
      files.push(
        path.join(
          out,
          ...route.split("/"),
          convertSegmentPathToStaticExportFilename(segmentPath),
        ),
      );
    }
  }
  return files.sort();
}

/** An in-memory Windows filesystem: `\\` paths, no symlinks. */
function windowsDisk(files: string[]) {
  const disk = new Map<string, Uint8Array>();
  const dirs = new Set<string>();
  const addDirs = (path: string) => {
    for (let dir = win32.dirname(path); dir !== win32.dirname(dir); ) {
      dirs.add(dir);
      dir = win32.dirname(dir);
    }
  };
  for (const file of files) {
    disk.set(file, new TextEncoder().encode(win32.basename(file)));
    addDirs(file);
  }
  const sleeps: number[] = [];
  const entry = (name: string, isDir: boolean) => ({
    name,
    isFile: () => !isDir,
    isDirectory: () => isDir,
    isSymbolicLink: () => false,
  });
  const notFound = (path: string) =>
    Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
  const host: SegmentLayoutHost = {
    path: win32,
    readdir: (dir) => [
      ...[...dirs]
        .filter((d) => win32.dirname(d) === dir && d !== dir)
        .map((d) => entry(win32.basename(d), true)),
      ...[...disk.keys()]
        .filter((f) => win32.dirname(f) === dir)
        .map((f) => entry(win32.basename(f), false)),
    ],
    lstat: (path) =>
      disk.has(path)
        ? { isFile: () => true, isSymbolicLink: () => false }
        : undefined,
    rename: (from, to) => {
      const bytes = disk.get(from);
      if (!bytes) throw notFound(from);
      disk.delete(from);
      disk.set(to, bytes);
    },
    readFile: (path) => {
      const bytes = disk.get(path);
      if (!bytes) throw notFound(path);
      return bytes;
    },
    rm: (path) => {
      disk.delete(path);
    },
    rmdir: (path) => {
      if (host.readdir(path).length > 0)
        throw Object.assign(new Error("ENOTEMPTY"), { code: "ENOTEMPTY" });
      dirs.delete(path);
    },
    sleep: (ms) => {
      sleeps.push(ms);
    },
  };
  const tree = () =>
    [...disk.keys()]
      .map((file) => win32.relative(OUT, file).split("\\").join("/"))
      .sort();
  return { host, disk, dirs, sleeps, tree };
}

describe("a Windows export (path.win32, simulated)", () => {
  const windows = nextExportPaths(win32, OUT);
  const flat = nextExportPaths(posix, "/out").map((file) =>
    posix.relative("/out", file),
  );

  it("Next's own naming puts payloads in __next.<segment>\\ on Windows only", () => {
    expect(windows).toContain(`${OUT}\\about\\__next.about\\__PAGE__.txt`);
    expect(windows).toContain(
      `${OUT}\\_not-found\\__next._not-found\\__PAGE__.txt`,
    );
    expect(flat).toContain("about/__next.about.__PAGE__.txt");
    expect(flat).toContain("docs/guide/__next.docs.guide.__PAGE__.txt");
  });

  it("flattens into exactly the layout macOS and Linux write", () => {
    const disk = windowsDisk(windows);
    const fix = flattenSegmentLayout(OUT, disk.host);
    expect(fix.problems).toEqual([]);
    expect(disk.tree()).toEqual([...flat].sort());
    expect(fix.moved).toContainEqual([
      "about/__next.about/__PAGE__.txt",
      "about/__next.about.__PAGE__.txt",
    ]);
    expect(fix.moved).toContainEqual([
      "docs/guide/__next.docs/guide/__PAGE__.txt",
      "docs/guide/__next.docs.guide.__PAGE__.txt",
    ]);
    // No `__next.*` directory is left, and each file kept its bytes.
    expect(
      [...disk.dirs].filter((dir) => win32.basename(dir).startsWith("__next.")),
    ).toEqual([]);
    expect(
      new TextDecoder().decode(
        disk.disk.get(`${OUT}\\about\\__next.about.__PAGE__.txt`),
      ),
    ).toBe("__PAGE__.txt");
    // The protocol handler's rule now finds the name the client asks for.
    const isFile = (rel: string) =>
      disk.disk.has(win32.join(OUT, ...rel.split("/")));
    expect(
      resolveExportFile("/about/__next.about.__PAGE__.txt", isFile),
    ).toMatchObject({ file: "about/__next.about.__PAGE__.txt" });
  });

  it("retries a rename Windows refuses while a scanner holds the file", () => {
    const disk = windowsDisk([`${OUT}\\about\\__next.about\\__PAGE__.txt`]);
    const rename = disk.host.rename;
    let refusals = 2;
    disk.host.rename = (from, to) => {
      if (refusals-- > 0)
        throw Object.assign(new Error("EPERM: operation not permitted"), {
          code: "EPERM",
        });
      rename(from, to);
    };
    const fix = flattenSegmentLayout(OUT, disk.host);
    expect(fix.problems).toEqual([]);
    expect(disk.sleeps).toEqual(BUSY_RETRY_MS.slice(0, 2));
    expect(disk.tree()).toEqual(["about/__next.about.__PAGE__.txt"]);
  });

  it("gives up after about 1.5 s and fails the build with a problem line", () => {
    const disk = windowsDisk([`${OUT}\\about\\__next.about\\__PAGE__.txt`]);
    disk.host.rename = () => {
      throw Object.assign(new Error("EBUSY: resource busy or locked"), {
        code: "EBUSY",
      });
    };
    const fix = flattenSegmentLayout(OUT, disk.host);
    expect(disk.sleeps).toEqual(BUSY_RETRY_MS);
    const waited = BUSY_RETRY_MS.reduce((sum, ms) => sum + ms, 0);
    expect(waited).toBeGreaterThanOrEqual(1000);
    expect(waited).toBeLessThanOrEqual(2000);
    expect(fix.problems).toEqual([
      "could not move about/__next.about/__PAGE__.txt (EBUSY)",
      "segment directory not emptied: about/__next.about",
    ]);
  });

  it("retries removing a duplicate and its directory while a scanner holds them", () => {
    const disk = windowsDisk([
      `${OUT}\\about\\__next.about\\__PAGE__.txt`,
      `${OUT}\\about\\__next.about.__PAGE__.txt`,
    ]);
    // Both layouts hold the same bytes, so the nested copy is removed.
    const same = disk.disk.get(`${OUT}\\about\\__next.about.__PAGE__.txt`);
    disk.disk.set(
      `${OUT}\\about\\__next.about\\__PAGE__.txt`,
      same as Uint8Array,
    );
    const busy = (code: string) => () => {
      throw Object.assign(new Error(code), { code });
    };
    const { rm, rmdir } = disk.host;
    const refuse = (
      times: number,
      code: string,
      op: (path: string) => void,
    ) => {
      let left = times;
      return (path: string) => (left-- > 0 ? busy(code)() : op(path));
    };
    disk.host.rm = refuse(1, "EBUSY", rm);
    disk.host.rmdir = refuse(2, "ENOTEMPTY", rmdir);
    const fix = flattenSegmentLayout(OUT, disk.host);
    expect(fix.problems).toEqual([]);
    expect(disk.sleeps).toEqual([
      BUSY_RETRY_MS[0],
      ...BUSY_RETRY_MS.slice(0, 2),
    ]);
    expect(disk.tree()).toEqual(["about/__next.about.__PAGE__.txt"]);
  });

  it("doesn't retry an error that isn't a busy file", () => {
    const disk = windowsDisk([`${OUT}\\about\\__next.about\\__PAGE__.txt`]);
    disk.host.rename = () => {
      throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
    };
    const fix = flattenSegmentLayout(OUT, disk.host);
    expect(disk.sleeps).toEqual([]);
    expect(fix.problems[0]).toBe(
      "could not move about/__next.about/__PAGE__.txt (ENOSPC)",
    );
  });
});
