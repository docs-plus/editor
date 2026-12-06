import { describe, expect, it } from "bun:test";

import { buildShowcase } from "@/lib/showcase/content";
import {
  parseSeedCli,
  purgeKeepLine,
  showcaseDocIds,
  UsageError,
} from "@/lib/showcase/writer/cli";
import { showcaseDocId } from "@/lib/showcase/writer/ids";

const REMOTE = [
  "--target",
  "wss://ws.example.org",
  "--http",
  "https://example.org",
];
const LOCAL = [
  "--target",
  "ws://127.0.0.1:47312",
  "--http",
  "http://localhost:47311",
];

describe("seed:showcase options", () => {
  it("allows a dry run against a remote server without --yes-remote", () => {
    const cli = parseSeedCli([...REMOTE, "--dry-run"]);
    expect(cli).toMatchObject({ kind: "seed", dryRun: true, remote: true });
  });

  it("refuses to write to a remote server without --yes-remote", () => {
    expect(() => parseSeedCli(REMOTE)).toThrow(UsageError);
    expect(() => parseSeedCli(REMOTE)).toThrow(/--yes-remote/);
    expect(parseSeedCli([...REMOTE, "--yes-remote"])).toMatchObject({
      kind: "seed",
      dryRun: false,
      remote: true,
    });
  });

  it("refuses an unencrypted remote server, dry run or not", () => {
    const plain = [
      "--target",
      "ws://ws.example.org",
      "--http",
      "https://example.org",
    ];
    expect(() => parseSeedCli([...plain, "--dry-run"])).toThrow(/wss:\/\//);
    expect(() => parseSeedCli([...plain, "--yes-remote"])).toThrow(/wss:\/\//);
  });

  it("writes to localhost without confirmation", () => {
    expect(parseSeedCli(LOCAL)).toMatchObject({ kind: "seed", remote: false });
  });

  it("prints the purge keep list without a target", () => {
    expect(parseSeedCli(["--print-ids", "--namespace", "demo"])).toEqual({
      kind: "print-ids",
      namespace: "demo",
    });
    expect(() => parseSeedCli(["--print-ids", "--namespace", "No!"])).toThrow(
      UsageError,
    );
  });
});

describe("showcase purge keep list", () => {
  it("lists every showcase document id under the namespace, in order", () => {
    const ids = showcaseDocIds("demo");
    expect(ids).toEqual(
      buildShowcase().docs.map((doc) => showcaseDocId("demo", doc.slug)),
    );
    expect(purgeKeepLine("demo")).toBe(`PURGE_KEEP_DOCUMENTS=${ids.join(",")}`);
  });
});
