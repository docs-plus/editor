import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { parse } from "yaml";

type Permissions = string | Record<string, string> | undefined;

interface Step {
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
}

interface Job {
  if?: string;
  environment?: string | { name: string; url?: string };
  permissions?: Permissions;
  secrets?: unknown;
  steps?: Step[];
  uses?: string;
}

interface Workflow {
  on?: Record<string, unknown> | string | string[];
  permissions?: Permissions;
  jobs: Record<string, Job>;
}

const WORKFLOWS_DIR = path.resolve(process.cwd(), ".github/workflows");
const WORKFLOW_FILES = readdirSync(WORKFLOWS_DIR).filter((f) =>
  /\.ya?ml$/.test(f),
);

// Commands that execute (or install) third-party package code.
const RUNS_DEPENDENCIES = /\bbun (install|update|run (test|build|lint))\b/;
const PINNED_USES = /@[0-9a-f]{40}( #.*)?$/;
// A local reusable workflow resolves at the caller's own commit.
const LOCAL_WORKFLOW = /^\.\/\.github\/workflows\/[\w.-]+\.ya?ml$/;

const isPinned = (ref: string) =>
  LOCAL_WORKFLOW.test(ref) || PINNED_USES.test(ref);

const actionRefs = (source: string): string[] =>
  source
    .split("\n")
    .map((line) => line.match(/^\s*(?:-\s+)?uses:\s*(.+?)\s*$/)?.[1])
    .filter((value): value is string => value !== undefined);

const readWorkflow = (file: string) => {
  const source = readFileSync(path.join(WORKFLOWS_DIR, file), "utf8");
  return { source, workflow: parse(source) as Workflow };
};

const isReadOnly = (permissions: Permissions) => {
  if (permissions === undefined) return false;
  if (typeof permissions === "string") return permissions === "read-all";
  return Object.values(permissions).every((level) => level !== "write");
};

const grantsWrite = (permissions: Permissions, scope: string) => {
  if (permissions === "write-all") return true;
  if (typeof permissions !== "object") return false;
  return permissions[scope] === "write";
};

const runsDependencies = (job: Job) =>
  (job.steps ?? []).some((step) => RUNS_DEPENDENCIES.test(step.run ?? ""));

describe.each(WORKFLOW_FILES)("workflow %s", (file) => {
  const { source, workflow } = readWorkflow(file);
  const jobs = Object.entries(workflow.jobs);

  it("defaults the token to read-only at the top level", () => {
    expect(isReadOnly(workflow.permissions)).toBe(true);
  });

  it("never gives write tokens to jobs that install or run dependencies", () => {
    for (const [name, job] of jobs) {
      if (!runsDependencies(job)) continue;
      expect(
        job.permissions,
        `${name} must set explicit permissions`,
      ).toBeDefined();
      expect(grantsWrite(job.permissions, "contents"), name).toBe(false);
      expect(grantsWrite(job.permissions, "pull-requests"), name).toBe(false);
    }
  });

  it("does not persist git credentials in jobs that run dependencies", () => {
    for (const [name, job] of jobs) {
      if (!runsDependencies(job)) continue;
      for (const step of job.steps ?? []) {
        if (!step.uses?.startsWith("actions/checkout@")) continue;
        expect(step.with?.["persist-credentials"], name).toBe(false);
      }
    }
  });

  it("pins every action to a full commit SHA", () => {
    for (const ref of actionRefs(source)) {
      expect(isPinned(ref), ref).toBe(true);
    }
  });
});

// A job that holds secrets (plan §7 "Supply chain", P3.1): it names an
// environment, so the secrets live behind that environment's protection
// rules, and it installs nothing, so no package or toolchain download runs
// next to them. The job token (secrets.GITHUB_TOKEN) is governed by
// `permissions`, not this rule.
const SECRET_REF = /\$\{\{[^}]*\bsecrets\.(?!GITHUB_TOKEN\b)[A-Za-z_]/;
const INSTALLS =
  /\b(bun (install|add|update|x)|bunx|npm|npx|pnpm|yarn|pip3? install|gem install|cargo install|go install|apt(-get)? install|brew install|choco install|winget install)\b/;
const INSTALLING_ACTIONS = /^(actions\/setup-[\w-]+|oven-sh\/setup-bun)@/;

/** Whether a job reads repository or environment secrets. */
const usesSecrets = (job: Job) =>
  job.secrets !== undefined || SECRET_REF.test(JSON.stringify(job));

/** Why a job breaks the secrets rule; empty when it keeps it. */
const secretJobProblems = (job: Job): string[] => {
  const secrets = usesSecrets(job);
  if (!secrets && job.environment === undefined) return [];
  const problems: string[] = [];
  if (secrets && job.environment === undefined) {
    problems.push("uses secrets without naming an environment");
  }
  if (job.uses !== undefined) {
    problems.push("hands its secrets to a reusable workflow");
  }
  for (const step of job.steps ?? []) {
    const install = step.run?.match(INSTALLS)?.[0];
    if (install) problems.push(`installs: ${install}`);
    if (step.uses && INSTALLING_ACTIONS.test(step.uses)) {
      problems.push(`installs: ${step.uses.split("@")[0]}`);
    }
  }
  return problems;
};

describe.each(WORKFLOW_FILES)("secrets in workflow %s", (file) => {
  const { workflow } = readWorkflow(file);

  it("names an environment and installs nothing in every job with secrets", () => {
    for (const [name, job] of Object.entries(workflow.jobs)) {
      expect(secretJobProblems(job), name).toEqual([]);
    }
  });
});

it("finds the jobs that hold secrets", () => {
  const holders = WORKFLOW_FILES.flatMap((file) =>
    Object.entries(readWorkflow(file).workflow.jobs)
      .filter(([, job]) => usesSecrets(job))
      .map(([name]) => `${file} → ${name}`),
  );
  expect(holders).toEqual(
    expect.arrayContaining([
      "deploy.yml → deploy",
      "release-desktop.yml → sign",
    ]),
  );
});

describe("secretJobProblems", () => {
  const SECRET = "$" + "{{ secrets.APPLE_CERTIFICATE_P12 }}";

  it("fails a job that uses secrets and installs dependencies", () => {
    expect(
      secretJobProblems({
        environment: "desktop-release",
        steps: [
          { run: "bun install --frozen-lockfile" },
          { run: "sign", with: { key: SECRET } },
        ],
      }),
    ).toEqual(["installs: bun install"]);
  });

  it("fails a job that uses secrets without an environment", () => {
    expect(secretJobProblems({ steps: [{ run: `echo ${SECRET}` }] })).toEqual([
      "uses secrets without naming an environment",
    ]);
  });

  it("fails toolchain installs and package runners in an environment job", () => {
    expect(
      secretJobProblems({
        environment: { name: "desktop-release" },
        steps: [
          {
            uses: "oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6",
          },
          {
            uses: "actions/setup-node@0c5077e51419868618aeaa5fe8019c62421857d6",
          },
          { run: "bunx electron-builder" },
          { run: "npx notarize" },
          { run: "brew install jsign" },
        ],
      }),
    ).toEqual([
      "installs: oven-sh/setup-bun",
      "installs: actions/setup-node",
      "installs: bunx",
      "installs: npx",
      "installs: brew install",
    ]);
  });

  it("fails secrets handed to a reusable workflow", () => {
    expect(
      secretJobProblems({
        environment: "production",
        uses: "./.github/workflows/x.yml",
        secrets: "inherit",
      }),
    ).toEqual(["hands its secrets to a reusable workflow"]);
  });

  it("passes a signing job that only downloads and signs", () => {
    expect(
      secretJobProblems({
        environment: "desktop-release",
        steps: [
          {
            uses: "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333",
          },
          {
            run: 'codesign --sign "$IDENTITY" files/*.dmg',
            with: { p12: SECRET },
          },
        ],
      }),
    ).toEqual([]);
  });

  it("ignores the job token and jobs without secrets", () => {
    expect(
      secretJobProblems({
        steps: [
          {
            run: "bun install",
            with: { token: "$" + "{{ secrets.GITHUB_TOKEN }}" },
          },
        ],
      }),
    ).toEqual([]);
  });
});

const triggers = (workflow: Workflow): string[] => {
  const on = workflow.on;
  if (typeof on === "string") return [on];
  if (Array.isArray(on)) return on;
  return Object.keys(on ?? {});
};

const WORKFLOW_RUN_FILES = WORKFLOW_FILES.filter((file) =>
  triggers(readWorkflow(file).workflow).includes("workflow_run"),
);

// A workflow_run workflow runs with secrets after another workflow, which may
// have run for a pull request from a fork. It must never run that code, and
// must only act on runs that came from a push.
describe.each(WORKFLOW_RUN_FILES)("workflow_run workflow %s", (file) => {
  const { workflow } = readWorkflow(file);
  const jobs = Object.entries(workflow.jobs);

  it("never checks out or runs repository code", () => {
    for (const [name, job] of jobs) {
      for (const step of job.steps ?? []) {
        expect(step.uses?.startsWith("actions/checkout@") ?? false, name).toBe(
          false,
        );
      }
      expect(runsDependencies(job), name).toBe(false);
    }
  });

  it("acts only on successful runs from a push", () => {
    for (const [name, job] of jobs) {
      const condition = job.if ?? "";
      expect(condition, name).toContain(
        "github.event.workflow_run.conclusion == 'success'",
      );
      expect(condition, name).toContain(
        "github.event.workflow_run.event == 'push'",
      );
    }
  });
});

it("finds the workflow_run workflows", () => {
  expect(WORKFLOW_RUN_FILES).toContain("deploy.yml");
});

// Pull request and merge queue runs build code nobody has merged yet (from a
// fork, for a pull request), so no job in them gets a write scope.
const UNTRUSTED_TRIGGER_FILES = WORKFLOW_FILES.filter((file) =>
  triggers(readWorkflow(file).workflow).some(
    (trigger) => trigger === "pull_request" || trigger === "merge_group",
  ),
);

describe.each(UNTRUSTED_TRIGGER_FILES)("pull request workflow %s", (file) => {
  const { workflow } = readWorkflow(file);

  it("gives every job explicit read-only permissions", () => {
    for (const [name, job] of Object.entries(workflow.jobs)) {
      expect(isReadOnly(job.permissions), name).toBe(true);
    }
  });
});

it("finds the pull request and merge queue workflows", () => {
  expect(UNTRUSTED_TRIGGER_FILES).toContain("ci.yml");
  expect(triggers(readWorkflow("ci.yml").workflow)).toContain("merge_group");
});

// A merge queue CI run is on a gh-readonly-queue/... branch and its event is
// merge_group: Deploy acts only on pushes to main (checked above), so the
// queue never deploys; the push that lands the merge does.
it("deploys only after CI on main", () => {
  const on = readWorkflow("deploy.yml").workflow.on as Record<
    string,
    { workflows?: string[]; branches?: string[] }
  >;
  expect(on.workflow_run.workflows).toEqual(["CI"]);
  expect(on.workflow_run.branches).toEqual(["main"]);
});

// A workflow may use no actions at all (release.yml only runs gh), but the
// parser above must still find the ones that exist.
it("finds the actions the workflows use", () => {
  const all = WORKFLOW_FILES.flatMap((file) =>
    actionRefs(readWorkflow(file).source),
  );
  expect(all.length).toBeGreaterThan(0);
});

// A called workflow's jobs get at most the caller job's token: when one asks
// for a scope the caller did not grant, GitHub refuses the whole run before
// any job starts (startup_failure, as nightly.yml did after desktop-shell.yml
// added pull-requests: read to its changes job).
const LEVELS = { none: 0, read: 1, write: 2 } as const;
type Level = keyof typeof LEVELS;

const levelOf = (permissions: Permissions, scope: string): Level => {
  if (permissions === "read-all") return "read";
  if (permissions === "write-all") return "write";
  if (typeof permissions !== "object") return "none";
  return (permissions[scope] as Level | undefined) ?? "none";
};

// The scopes a token names. read-all and write-all name every scope, which
// the caller side reads through levelOf; "*" stands for them here.
const scopesOf = (permissions: Permissions): string[] =>
  typeof permissions === "object" ? Object.keys(permissions) : ["*"];

// Only read-all and write-all expand to this list; update it when GitHub
// adds a token scope.
const ALL_SCOPES = [
  "actions",
  "attestations",
  "checks",
  "contents",
  "deployments",
  "discussions",
  "id-token",
  "issues",
  "models",
  "packages",
  "pages",
  "pull-requests",
  "repository-projects",
  "security-events",
  "statuses",
];

/**
 * The scopes jobs of `called` ask for beyond what `granted` (the caller
 * job's effective token) allows, as "job: scope wants X, caller grants Y".
 * A called job without permissions of its own (and no top-level ones)
 * inherits the caller's token and asks for nothing.
 */
const exceedingScopes = (granted: Permissions, called: Workflow): string[] =>
  Object.entries(called.jobs).flatMap(([name, job]) => {
    const asked = job.permissions ?? called.permissions;
    if (asked === undefined) return [];
    const scopes = scopesOf(asked).flatMap((scope) =>
      scope === "*" ? ALL_SCOPES : [scope],
    );
    return scopes
      .filter(
        (scope) =>
          LEVELS[levelOf(asked, scope)] > LEVELS[levelOf(granted, scope)],
      )
      .map(
        (scope) =>
          `${name}: ${scope} wants ${levelOf(asked, scope)}, caller grants ${levelOf(granted, scope)}`,
      );
  });

const REUSABLE_CALLS = WORKFLOW_FILES.flatMap((file) => {
  const { workflow } = readWorkflow(file);
  return Object.entries(workflow.jobs)
    .filter(([, job]) => job.uses !== undefined)
    .map(([name, job]) => ({
      caller: `${file} → ${name}`,
      uses: job.uses as string,
      granted: job.permissions ?? workflow.permissions,
    }));
});

describe.each(REUSABLE_CALLS)("reusable workflow call $caller", (call) => {
  // Deliberately local-only: isPinned would accept a SHA-pinned remote
  // workflow, but its jobs' permissions could not be read here.
  it("is a local workflow in this repository", () => {
    expect(LOCAL_WORKFLOW.test(call.uses), call.uses).toBe(true);
  });

  it("grants every permission the called workflow's jobs ask for", () => {
    const called = readWorkflow(path.basename(call.uses)).workflow;
    expect(exceedingScopes(call.granted, called)).toEqual([]);
  });
});

it("finds the reusable workflow calls", () => {
  expect(REUSABLE_CALLS.map((call) => call.caller)).toEqual(
    expect.arrayContaining([
      "nightly.yml → desktop-smoke",
      "nightly.yml → desktop-storage-soak",
      "nightly.yml → desktop-shell",
    ]),
  );
});

describe("exceedingScopes", () => {
  const called = (permissions: Permissions, top?: Permissions): Workflow => ({
    permissions: top,
    jobs: { changes: { permissions } },
  });

  it("flags a scope the caller did not grant (nightly before the fix)", () => {
    expect(
      exceedingScopes(
        { contents: "read" },
        called({ contents: "read", "pull-requests": "read" }),
      ),
    ).toEqual(["changes: pull-requests wants read, caller grants none"]);
  });

  it("flags a write the caller grants only as read", () => {
    expect(
      exceedingScopes({ contents: "read" }, called({ contents: "write" })),
    ).toEqual(["changes: contents wants write, caller grants read"]);
  });

  it("passes when the caller grants the same or more", () => {
    const asked = { contents: "read", "pull-requests": "read" };
    expect(exceedingScopes(asked, called(asked))).toEqual([]);
    expect(exceedingScopes("read-all", called(asked))).toEqual([]);
    expect(exceedingScopes({ contents: "write" }, called({}))).toEqual([]);
  });

  it("reads the called workflow's top level when a job sets none", () => {
    expect(
      exceedingScopes(
        { contents: "read" },
        called(undefined, { contents: "read", actions: "read" }),
      ),
    ).toEqual(["changes: actions wants read, caller grants none"]);
    expect(exceedingScopes({ contents: "read" }, called(undefined))).toEqual(
      [],
    );
  });

  it("expands read-all on the called side", () => {
    expect(exceedingScopes({ contents: "read" }, called("read-all"))).toContain(
      "changes: pull-requests wants read, caller grants none",
    );
  });
});

it("accepts local reusable workflows and nothing unpinned", () => {
  expect(isPinned("./.github/workflows/desktop-smoke.yml")).toBe(true);
  expect(
    isPinned("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7"),
  ).toBe(true);
  expect(isPinned("actions/checkout@v7")).toBe(false);
  expect(isPinned("./.github/actions/setup")).toBe(false);
  expect(isPinned("docs-plus/editor/.github/workflows/x.yml@main")).toBe(false);
});
