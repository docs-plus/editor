import { afterAll, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { parse } from "yaml";

import { parseSha256Sums } from "@/lib/desktop-release";

// The desktop release (plan P3.1; test strategy §5.1 "Tag hygiene", Q12):
// `desktop-v*` tags start release-desktop.yml and never the web release,
// and web `v*` tags never start the desktop release. Its signing job is the
// only one with secrets; workflow-permissions.test.ts holds the rule that
// such a job names an environment and installs nothing.

interface Step {
  id?: string;
  name?: string;
  if?: string;
  run?: string;
  uses?: string;
  with?: Record<string, unknown>;
}

interface Job {
  if?: string;
  needs?: string | string[];
  environment?: string | { name: string };
  permissions?: Record<string, string>;
  steps?: Step[];
}

interface Workflow {
  on: Record<string, { tags?: string[]; branches?: string[] } | null>;
  jobs: Record<string, Job>;
}

const read = (file: string) =>
  parse(
    readFileSync(
      path.resolve(process.cwd(), ".github/workflows", file),
      "utf8",
    ),
  ) as Workflow;

const desktop = read("release-desktop.yml");
const web = read("release.yml");

const runOf = (job: Job, name: string) => {
  const step = job.steps?.find((s) => s.name === name);
  if (!step?.run) throw new Error(`no step named ${name}`);
  return step.run;
};

/**
 * GitHub's filter pattern for one ref name: `*` is any run of characters
 * but `/`, `**` any run at all, `[…]` a character class. The other
 * operators (`?`, `+`, `!`) throw, so a pattern that starts using them gets
 * this matcher extended before the test trusts it.
 */
function matchesFilter(pattern: string, ref: string): boolean {
  if (/[?+!]/.test(pattern)) throw new Error(`unsupported: ${pattern}`);
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "*" && pattern[i + 1] === "*") {
      source += ".*";
      i++;
    } else if (char === "*") source += "[^/]*";
    else if (char === "[") {
      const end = pattern.indexOf("]", i);
      if (end < 0) throw new Error(`unclosed class: ${pattern}`);
      source += pattern.slice(i, end + 1);
      i = end;
    } else source += char.replace(/[.\\^$(){}|]/g, "\\$&");
  }
  return new RegExp(`^${source}$`).test(ref);
}

const startsFor = (workflow: Workflow, tag: string) =>
  (workflow.on.push?.tags ?? []).some((pattern) => matchesFilter(pattern, tag));

describe("matchesFilter", () => {
  it("reads GitHub's * and ** like the docs", () => {
    expect(matchesFilter("v*", "v1.0.0")).toBe(true);
    expect(matchesFilter("v*", "release/v1")).toBe(false);
    expect(matchesFilter("v*", "a/v1")).toBe(false);
    expect(matchesFilter("v**", "v1/x")).toBe(true);
    expect(matchesFilter("v[0-9]*", "v1.2.3")).toBe(true);
    expect(matchesFilter("v[0-9]*", "vx")).toBe(false);
    expect(matchesFilter("desktop-v*", "desktop-v1.0.0")).toBe(true);
    expect(() => matchesFilter("v?.*", "v1")).toThrow();
  });
});

const DESKTOP_TAGS = [
  "desktop-v0.1.0-internal.1",
  "desktop-v0.2.0-beta.1",
  "desktop-v1.0.0-beta.12",
  "desktop-v1.0.0",
];
const WEB_TAGS = ["v0.1.0", "v0.3.0", "v1.0.0", "v1.0.0-rc.1"];

describe("tag patterns", () => {
  it.each(DESKTOP_TAGS)("%s starts only the desktop release", (tag) => {
    expect(startsFor(desktop, tag)).toBe(true);
    expect(startsFor(web, tag)).toBe(false);
  });

  it.each(WEB_TAGS)("%s starts only the web release", (tag) => {
    expect(startsFor(web, tag)).toBe(true);
    expect(startsFor(desktop, tag)).toBe(false);
  });

  it("leaves branch pushes to both alone", () => {
    for (const workflow of [desktop, web]) {
      expect(workflow.on.push?.branches).toBeUndefined();
      expect(workflow.on.push?.tags?.length).toBeGreaterThan(0);
    }
  });
});

describe("release-desktop.yml", () => {
  const { jobs } = desktop;

  it("runs only for a desktop tag or a manual dry run", () => {
    expect(Object.keys(desktop.on).sort()).toEqual([
      "push",
      "workflow_dispatch",
    ]);
    expect(desktop.on.push?.tags).toEqual(["desktop-v*"]);
  });

  it("builds in jobs with no secrets and no environment", () => {
    for (const name of [
      "prepare",
      "renderer",
      "package",
      "release",
      "attest",
    ]) {
      expect(JSON.stringify(jobs[name]), name).not.toContain("secrets.");
      expect(jobs[name].environment, name).toBeUndefined();
    }
  });

  it("signs in the desktop-release environment, for tag runs only", () => {
    const { sign } = jobs;
    expect(sign.environment).toBe("desktop-release");
    expect(sign.if).toBe("needs.prepare.outputs.release == 'true'");
    expect([sign.needs].flat()).toEqual(
      expect.arrayContaining(["prepare", "package"]),
    );
    // id-token only for Azure Artifact Signing over OIDC (P3.2).
    expect(sign.permissions).toEqual({ contents: "read", "id-token": "write" });
  });

  it("runs every signing step only for its OS and only with credentials", () => {
    const signing = (jobs.sign.steps ?? []).filter((step) =>
      / \((macOS|Windows)\)$/.test(step.name ?? ""),
    );
    expect(signing.length).toBeGreaterThanOrEqual(8);
    for (const step of signing) {
      const label = step.name?.endsWith("(macOS)") ? "mac" : "windows";
      // The keychain cleanup runs whenever a keychain was made.
      if (step.name === "Remove the signing keychain (macOS)") {
        expect(step.if).toBe(
          "always() && steps.keychain.outputs.keychain != ''",
        );
        continue;
      }
      expect(step.if, step.name).toBe(
        `matrix.label == '${label}' && steps.credentials.outputs.configured == 'true'`,
      );
    }
    const refresh = (jobs.sign.steps ?? []).find(
      (step) => step.name === "Refresh the update manifests",
    );
    expect(refresh?.if).toBe("steps.credentials.outputs.configured == 'true'");
  });

  it("signs Windows with a pinned client fetched before the Azure login", () => {
    const steps = jobs.sign.steps ?? [];
    const azure = steps
      .map((step) => step.uses?.split("@")[0])
      .filter((uses) => uses?.startsWith("azure/"));
    // No signing action: it would install tools after the login.
    expect(azure).toEqual(["azure/login"]);
    const names = steps.map((step) => step.name);
    const fetch = names.indexOf("Fetch the signing client (Windows)");
    const login = names.indexOf("Sign in to Azure (Windows)");
    const sign = names.indexOf("Sign the installer (Windows)");
    expect(fetch).toBeGreaterThan(-1);
    expect(fetch).toBeLessThan(login);
    expect(login).toBeLessThan(sign);
    const client = steps[fetch] as Step & { env?: Record<string, string> };
    expect(client.env?.CLIENT_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(client.env?.CLIENT_SHA256).toMatch(/^[0-9a-f]{64}$/);
    expect(client.run).toContain("Get-FileHash -Algorithm SHA256");
    expect(client.run).toContain("O=Microsoft Corporation");
    expect(steps[sign].run).toContain("/dlib $env:DLIB /dmdf $metadata");
  });

  // The updater's contract (P3.3, #240): a Windows tag build carries the
  // publisher name, a macOS tag build the Team ID, and nothing else ever
  // does. Evaluates the step's expressions for every leg and run kind.
  it.each([
    ["windows", "true", { publisher: "PUBLISHER", team: "" }],
    ["mac", "true", { publisher: "", team: "TEAM" }],
    ["linux", "true", { publisher: "", team: "" }],
    ["windows", "false", { publisher: "", team: "" }],
    ["mac", "false", { publisher: "", team: "" }],
  ])(
    "gives the %s build (release %s) its signer",
    (label, release, expected) => {
      const stage = (jobs.package.steps ?? []).find(
        (step) => step.name === "Bundle and stage (release)",
      ) as Step & { env?: Record<string, string> };
      const vars: Record<string, string> = {
        WINDOWS_PUBLISHER_NAME: "PUBLISHER",
        APPLE_TEAM_ID: "TEAM",
      };
      // `cond && cond && vars.X || ''`, the only shape these values take.
      const evaluate = (expression = "") => {
        const match = expression.match(
          /^\$\{\{ needs\.prepare\.outputs\.release == 'true' && matrix\.label == '(\w+)' && vars\.(\w+) \|\| '' \}\}$/,
        );
        if (!match) throw new Error(`unexpected expression: ${expression}`);
        return release === "true" && label === match[1] ? vars[match[2]] : "";
      };
      expect({
        publisher: evaluate(stage.env?.TINYDOCY_UPDATE_PUBLISHER_NAME),
        team: evaluate(stage.env?.TINYDOCY_UPDATE_MAC_TEAM_ID),
      }).toEqual(expected);
    },
  );

  it("asks for one hardened-runtime entitlement", () => {
    const plist = readFileSync(
      path.resolve(process.cwd(), "desktop/build/entitlements.mac.plist"),
      "utf8",
    ).replace(/<!--[\s\S]*?-->/g, "");
    expect(
      [...plist.matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]),
    ).toEqual(["com.apple.security.cs.allow-jit"]);
  });

  it("never checks out code in the signing job", () => {
    for (const step of jobs.sign.steps ?? []) {
      expect(step.uses?.startsWith("actions/checkout@") ?? false).toBe(false);
    }
  });

  it("attests provenance and the SBOM only on tag runs, without checking out", () => {
    const { attest, release } = jobs;
    // A dry run never holds an id-token: only `attest` (attestations) and
    // `sign` (Azure OIDC, P3.2) may, and both run on tag runs only.
    expect(release.permissions).toEqual({ contents: "read" });
    expect(attest.if).toBe("needs.prepare.outputs.release == 'true'");
    expect([attest.needs].flat()).toEqual(
      expect.arrayContaining(["prepare", "release"]),
    );
    expect(attest.permissions).toEqual({
      contents: "read",
      "id-token": "write",
      attestations: "write",
    });
    for (const [name, job] of Object.entries(jobs)) {
      if (name === "attest" || name === "sign") continue;
      expect(job.permissions?.["id-token"], name).not.toBe("write");
    }
    const steps = (attest.steps ?? []).filter((step) =>
      step.uses?.startsWith("actions/attest-"),
    );
    expect(steps.map((step) => step.uses?.split("@")[0]).sort()).toEqual([
      "actions/attest-build-provenance",
      "actions/attest-sbom",
    ]);
    for (const step of steps) {
      // Exactly the files SHA256SUMS lists (B3).
      expect(step.with?.["subject-checksums"]).toBe("release/SHA256SUMS");
    }
    // `release` writes the sums into the artifact `attest` downloads.
    expect((release.steps ?? []).map((step) => step.name)).toContain(
      "Write SHA256SUMS",
    );
    for (const job of [attest, release]) {
      for (const step of job.steps ?? []) {
        expect(step.uses?.startsWith("actions/checkout@") ?? false).toBe(false);
        expect(step.run ?? "").not.toMatch(/\bbun\b/);
      }
    }
  });

  it("collects the release only after signing passed, or for a dry run", () => {
    const condition = jobs.release.if ?? "";
    expect(condition).toContain("needs.sign.result == 'success'");
    expect(condition).toContain(
      "needs.sign.result == 'skipped' && needs.prepare.outputs.release != 'true'",
    );
  });

  it("checks the renderer manifest before staging on every OS", () => {
    const names = (jobs.package.steps ?? []).map((step) => step.name);
    expect(names.indexOf("Check the renderer manifest")).toBeGreaterThan(-1);
    expect(names.indexOf("Check the renderer manifest")).toBeLessThan(
      names.indexOf("Bundle and stage (release)"),
    );
    // The manifest's hash comes from the renderer job, not the artifact.
    const check = jobs.package.steps?.find(
      (step) => step.name === "Check the renderer manifest",
    );
    expect(check?.run).toContain('--expect "$MANIFEST_SHA256"');
    expect(JSON.stringify(check)).toContain(
      "needs.renderer.outputs.manifest-sha256",
    );
    expect(
      (jobs.renderer as Job & { outputs?: Record<string, string> }).outputs?.[
        "manifest-sha256"
      ],
    ).toBe(`$\{{ steps.manifest.outputs.sha256 }}`);
  });

  // oven-sh/setup-bun restores Bun from the Actions cache, which other
  // workflows on main write to: a release never trusts that cache.
  it("installs Bun without the Actions cache", () => {
    const setups = Object.values(jobs).flatMap((job) =>
      (job.steps ?? []).filter((step) =>
        step.uses?.startsWith("oven-sh/setup-bun@"),
      ),
    );
    expect(setups.length).toBeGreaterThan(0);
    for (const step of setups) expect(step.with?.["no-cache"]).toBe(true);
    for (const job of Object.values(jobs)) {
      for (const step of job.steps ?? []) {
        expect(step.uses?.startsWith("actions/cache") ?? false).toBe(false);
      }
    }
  });

  it("downloads each artifact into the release by name", () => {
    for (const step of jobs.release.steps ?? []) {
      if (!step.uses?.startsWith("actions/download-artifact@")) continue;
      expect(step.with?.name, step.name).toBeDefined();
      expect(step.with?.pattern, step.name).toBeUndefined();
      expect(step.with?.["merge-multiple"], step.name).toBeUndefined();
    }
  });

  it("compares the tag with the SHA of refs/heads/main", () => {
    const script = runOf(jobs.prepare, "Require the tagged commit on main");
    expect(script).toContain("git/ref/heads/main");
    expect(script).toContain('compare/$SHA...$main"');
  });
});

describe("release-desktop.yml scripts", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "release-desktop-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const run = (script: string, env: Record<string, string>) => {
    const output = path.join(dir, "output.txt");
    writeFileSync(output, "");
    const result = Bun.spawnSync(["bash", "-e", "-c", script], {
      env: { PATH: process.env.PATH ?? "", GITHUB_OUTPUT: output, ...env },
    });
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
      output: readFileSync(output, "utf8").trim().split("\n").join(" "),
    };
  };

  const version = runOf(desktop.jobs.prepare, "Name the version");
  const tagRun = (tag: string) =>
    run(version, { EVENT: "push", REF_TYPE: "tag", TAG: tag, RUN: "7" });

  it.each([
    ["desktop-v0.1.0-internal.3", "0.1.0-internal.3"],
    ["desktop-v0.2.0-beta.1", "0.2.0-beta.1"],
    ["desktop-v1.0.0", "1.0.0"],
  ])("releases %s as %s", (tag, expected) => {
    const result = tagRun(tag);
    expect(result.exitCode).toBe(0);
    expect(result.output).toBe(`version=${expected} release=true`);
  });

  it.each([
    "desktop-v1.0",
    "desktop-v01.0.0",
    "desktop-v1.0.0-alpha.1",
    "desktop-v1.0.0-beta",
    "desktop-v1.0.0+build.1",
    "desktop-v1.0.0-beta.1;rm -rf /",
  ])("refuses %s", (tag) => {
    expect(tagRun(tag).exitCode).not.toBe(0);
  });

  it("refuses a branch push", () => {
    expect(
      run(version, {
        EVENT: "push",
        REF_TYPE: "branch",
        TAG: "desktop-v1.0.0",
        RUN: "7",
      }).exitCode,
    ).not.toBe(0);
  });

  it("names a manual run a dry run", () => {
    const result = run(version, {
      EVENT: "workflow_dispatch",
      REF_TYPE: "branch",
      TAG: "main",
      RUN: "42",
    });
    expect(result.exitCode).toBe(0);
    expect(result.output).toBe("version=0.0.0-dryrun.42 release=false");
  });

  const credentials = runOf(desktop.jobs.sign, "Find the signing credentials");

  it.each(["mac", "windows"])(
    "says %s is unsigned when no credentials are set",
    (label) => {
      const result = run(credentials, { LABEL: label });
      expect(result.exitCode).toBe(0);
      expect(result.output).toBe("configured=false");
      expect(result.stdout).toContain(`the ${label} files are unsigned`);
    },
  );

  const MAC = {
    APPLE_CERTIFICATE_P12: "p12",
    APPLE_CERTIFICATE_PASSWORD: "pw",
    APPLE_API_KEY_P8: "p8",
    APPLE_API_KEY_ID: "KEYID",
    APPLE_API_ISSUER: "issuer",
    APPLE_TEAM_ID: "TEAM123456",
  };
  const WINDOWS = {
    AZURE_CLIENT_ID: "client",
    AZURE_TENANT_ID: "tenant",
    AZURE_SUBSCRIPTION_ID: "subscription",
    AZURE_SIGNING_ENDPOINT: "https://eus.codesigning.azure.net/",
    AZURE_SIGNING_ACCOUNT: "account",
    AZURE_CERTIFICATE_PROFILE: "profile",
    WINDOWS_PUBLISHER_NAME: "docs.plus",
  };

  it.each([
    ["mac", MAC],
    ["windows", WINDOWS],
  ])("signs %s when every credential is set", (label, env) => {
    const result = run(credentials, { LABEL: label, ...env });
    expect(result.exitCode).toBe(0);
    expect(result.output).toBe("configured=true");
  });

  // Each credential missing on its own fails: a build told its publisher
  // (the variables) but shipped unsigned would refuse its own updates.
  it.each([
    ...Object.keys(MAC).map((name) => ["mac", MAC, name] as const),
    ...Object.keys(WINDOWS).map((name) => ["windows", WINDOWS, name] as const),
  ])("fails %s with %s missing", (label, all, missing) => {
    const env: Record<string, string> = { ...all };
    delete env[missing];
    const result = run(credentials, { LABEL: label, ...env });
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout).toContain(`Missing: ${missing}`);
    expect(result.output).toBe("");
  });

  it("ignores the other platform's credentials", () => {
    const result = run(credentials, { LABEL: "mac", ...WINDOWS });
    expect(result.output).toBe("configured=false");
  });

  const sums = runOf(desktop.jobs.release, "Write SHA256SUMS");
  const hasSha256sum =
    Bun.spawnSync(["bash", "-c", "command -v sha256sum"]).exitCode === 0;

  /** Runs the step in a fresh release folder that `fill` populates. */
  const writeSums = (name: string, fill: (release: string) => void) => {
    const release = path.join(dir, name, "release");
    const temp = path.join(dir, name, "temp");
    mkdirSync(release, { recursive: true });
    mkdirSync(temp, { recursive: true });
    fill(release);
    const result = Bun.spawnSync(["bash", "-e", "-c", sums], {
      cwd: release,
      env: { PATH: process.env.PATH ?? "", RUNNER_TEMP: temp },
    });
    return {
      release,
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
    };
  };

  const writeFiles = (release: string, files: Record<string, string>) => {
    for (const [name, body] of Object.entries(files)) {
      writeFileSync(path.join(release, name), body);
    }
  };

  it.skipIf(!hasSha256sum)(
    "writes SHA256SUMS for every file in the release folder",
    () => {
      const { release, exitCode } = writeSums("sums-ok", (folder) =>
        writeFiles(folder, {
          "tinydocy-1.0.0-setup.exe": "exe",
          "tinydocy-1.0.0-arm64.dmg": "dmg",
          "latest.yml": "yml",
        }),
      );
      expect(exitCode).toBe(0);
      const parsed = parseSha256Sums(
        readFileSync(path.join(release, "SHA256SUMS"), "utf8"),
      );
      expect([...parsed.keys()]).toEqual([
        "latest.yml",
        "tinydocy-1.0.0-arm64.dmg",
        "tinydocy-1.0.0-setup.exe",
      ]);
      expect(parsed.get("latest.yml")).toBe(
        new Bun.CryptoHasher("sha256").update("yml").digest("hex"),
      );
    },
  );

  it.skipIf(!hasSha256sum)("fails closed on an empty release folder", () => {
    const { release, exitCode, stdout } = writeSums("sums-empty", () => {});
    expect(exitCode).not.toBe(0);
    expect(stdout).toContain("::error::the release folder is empty");
    expect(existsSync(path.join(release, "SHA256SUMS"))).toBe(false);
  });

  it.skipIf(!hasSha256sum)("fails closed on a subdirectory", () => {
    const { release, exitCode, stdout } = writeSums("sums-dir", (folder) => {
      writeFiles(folder, { "tinydocy-1.0.0-setup.exe": "exe" });
      mkdirSync(path.join(folder, "mac-arm64"));
    });
    expect(exitCode).not.toBe(0);
    // The guard refused it, not sha256sum tripping over a folder.
    expect(stdout).toContain("::error::not a plain file: mac-arm64");
    expect(existsSync(path.join(release, "SHA256SUMS"))).toBe(false);
  });

  it.skipIf(!hasSha256sum)("fails closed on a symbolic link", () => {
    const { exitCode, stdout } = writeSums("sums-link", (folder) => {
      writeFiles(folder, { "tinydocy-1.0.0-setup.exe": "exe" });
      symlinkSync("/etc/hosts", path.join(folder, "tinydocy-1.0.0-x64.dmg"));
    });
    expect(exitCode).not.toBe(0);
    expect(stdout).toContain(
      "::error::not a plain file: tinydocy-1.0.0-x64.dmg",
    );
  });

  const refresh = runOf(desktop.jobs.sign, "Refresh the update manifests");
  const b64 = (body: string) =>
    new Bun.CryptoHasher("sha512").update(body).digest("base64");

  /** A signed folder with electron-builder's manifests (stale values). */
  const refreshIn = (name: string, manifest: string) => {
    const root = path.join(dir, name);
    const files = path.join(root, "files");
    mkdirSync(files, { recursive: true });
    writeFileSync(path.join(files, "tinydocy-1.0.0-mac-arm64.zip"), "zip!");
    writeFileSync(path.join(files, "tinydocy-1.0.0-arm64.dmg"), "dmg!!");
    writeFileSync(
      path.join(files, "tinydocy-1.0.0-mac-arm64.zip.blockmap"),
      "m",
    );
    writeFileSync(path.join(files, "tinydocy-1.0.0-arm64.dmg.blockmap"), "m");
    writeFileSync(path.join(files, "latest-mac.yml"), manifest);
    const result = Bun.spawnSync(["bash", "-e", "-c", refresh], {
      cwd: root,
      env: { PATH: process.env.PATH ?? "" },
    });
    return { files, result };
  };

  const MANIFEST = [
    "version: 1.0.0",
    "files:",
    "  - url: tinydocy-1.0.0-mac-arm64.zip",
    "    sha512: stale",
    "    size: 1",
    "    blockMapSize: 99",
    "  - url: tinydocy-1.0.0-arm64.dmg",
    "    sha512: stale",
    "    size: 1",
    "path: tinydocy-1.0.0-mac-arm64.zip",
    "sha512: stale",
    "releaseDate: '2027-01-15T00:00:00.000Z'",
    "",
  ].join("\n");

  it("rewrites each manifest's sums and sizes for the signed files", () => {
    const { files, result } = refreshIn("refresh-ok", MANIFEST);
    expect(result.exitCode).toBe(0);
    expect(readFileSync(path.join(files, "latest-mac.yml"), "utf8")).toBe(
      [
        "version: 1.0.0",
        "files:",
        "  - url: tinydocy-1.0.0-mac-arm64.zip",
        `    sha512: ${b64("zip!")}`,
        "    size: 4",
        "  - url: tinydocy-1.0.0-arm64.dmg",
        `    sha512: ${b64("dmg!!")}`,
        "    size: 5",
        "path: tinydocy-1.0.0-mac-arm64.zip",
        `sha512: ${b64("zip!")}`,
        "releaseDate: '2027-01-15T00:00:00.000Z'",
        "",
      ].join("\n"),
    );
    // Stale block maps would patch against the unsigned bytes.
    expect(
      existsSync(path.join(files, "tinydocy-1.0.0-arm64.dmg.blockmap")),
    ).toBe(false);
    expect(
      existsSync(path.join(files, "tinydocy-1.0.0-mac-arm64.zip.blockmap")),
    ).toBe(false);
  });

  it("fails on a manifest that names a file outside the release", () => {
    const { result } = refreshIn(
      "refresh-unknown",
      MANIFEST.replace(
        "url: tinydocy-1.0.0-arm64.dmg",
        "url: tinydocy-1.0.0-x64.dmg",
      ),
    );
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain(
      "names tinydocy-1.0.0-x64.dmg, which is not in the release",
    );
  });

  // The real signing script, ad hoc (no Developer ID, no timestamp) on a
  // tiny app in a DMG: inside-out signing, helper entitlements, the
  // hardened runtime and the DMG layout survive the round trip.
  it.skipIf(process.platform !== "darwin")(
    "signs an app inside its DMG, inside out (macOS, ad hoc)",
    () => {
      const sign = runOf(
        desktop.jobs.sign,
        "Sign the apps and disk images (macOS)",
      );
      const root = path.join(dir, "mac-sign");
      const source = path.join(root, "source");
      const app = path.join(source, "Tiny.app");
      const bundle = (at: string, name: string, id: string) => {
        mkdirSync(path.join(at, "Contents/MacOS"), { recursive: true });
        writeFileSync(
          path.join(at, "Contents/Info.plist"),
          `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>${name}</string><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`,
        );
        Bun.spawnSync([
          "cp",
          "/usr/bin/true",
          path.join(at, "Contents/MacOS", name),
        ]);
      };
      bundle(app, "Tiny", "test.tiny");
      bundle(
        path.join(app, "Contents/Frameworks/Tiny Helper.app"),
        "Tiny Helper",
        "test.tiny.helper",
      );
      symlinkSync("/Applications", path.join(source, "Applications"));
      mkdirSync(path.join(root, "files"));
      const dmg = path.join(root, "files/tiny-1.0.0-arm64.dmg");
      expect(
        Bun.spawnSync([
          "hdiutil",
          "create",
          "-quiet",
          "-srcfolder",
          source,
          "-format",
          "UDZO",
          "-volname",
          "Tiny",
          dmg,
        ]).exitCode,
      ).toBe(0);
      const entitlements = path.resolve(
        process.cwd(),
        "desktop/build/entitlements.mac.plist",
      );
      const result = Bun.spawnSync(["bash", "-e", "-c", sign], {
        cwd: root,
        env: {
          PATH: process.env.PATH ?? "",
          IDENTITY: "-",
          ENTITLEMENTS: entitlements,
          WORK: path.join(root, "work"),
        },
      });
      expect(result.exitCode, result.stderr.toString()).toBe(0);

      const mnt = path.join(root, "mnt");
      Bun.spawnSync([
        "hdiutil",
        "attach",
        dmg,
        "-quiet",
        "-nobrowse",
        "-noautoopen",
        "-readonly",
        "-mountpoint",
        mnt,
      ]);
      try {
        const details = (target: string) =>
          Bun.spawnSync([
            "codesign",
            "-dv",
            "--entitlements",
            "-",
            target,
          ]).stderr.toString() +
          Bun.spawnSync([
            "codesign",
            "-d",
            "--entitlements",
            "-",
            target,
          ]).stdout.toString();
        const mounted = path.join(mnt, "Tiny.app");
        expect(
          Bun.spawnSync(["codesign", "--verify", "--deep", "--strict", mounted])
            .exitCode,
        ).toBe(0);
        for (const target of [
          mounted,
          path.join(mounted, "Contents/Frameworks/Tiny Helper.app"),
        ]) {
          const info = details(target);
          expect(info, target).toMatch(/flags=.*runtime/);
          expect(info, target).toContain("com.apple.security.cs.allow-jit");
        }
        // The DMG's own layout survives.
        expect(existsSync(path.join(mnt, "Applications"))).toBe(true);
      } finally {
        Bun.spawnSync(["hdiutil", "detach", mnt, "-quiet"]);
      }
      // The DMG itself is signed too.
      expect(Bun.spawnSync(["codesign", "--verify", dmg]).exitCode).toBe(0);
    },
    60_000,
  );
});
