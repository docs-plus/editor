/**
 * Production runs from ecosystem.config.cjs, and scripts/deploy.sh restarts
 * apps from it by name. The daily retention purge (editor-purge) must stay a
 * run-once cron job on the same database as the servers, and every app the
 * deploy names must exist in the file. The Deploy workflow's automatic path
 * must keep its kill switch.
 */
import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import * as espree from "espree";
import { parse } from "yaml";

import { APP_ORIGIN } from "@/desktop/shared/app-identity";
import { parsePurgeKeepDocuments } from "@/lib/security/purge-keep";
import { showcaseDocIds } from "@/lib/showcase/writer/cli";
import { DEFAULT_NAMESPACE } from "@/lib/showcase/writer/ids";
import { DEPLOY_MARKER_NAME } from "@/scripts/purge-retention";

interface App {
  name: string;
  cwd?: string;
  script: string;
  args?: string;
  env?: Record<string, string | number>;
  cron_restart?: string;
  autorestart?: boolean;
}

const ROOT = process.cwd();
const require = createRequire(import.meta.url);
const { apps } = require(path.join(ROOT, "ecosystem.config.cjs")) as {
  apps: App[];
};
const app = (name: string) => {
  const found = apps.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`${name} is not in ecosystem.config.cjs`);
  return found;
};
const deployScript = readFileSync(path.join(ROOT, "scripts/deploy.sh"), "utf8");

describe("ecosystem.config.cjs editor-purge", () => {
  const purge = app("editor-purge");

  it("runs the retention purge once a day and is not kept alive", () => {
    expect(purge.script).toBe("bun");
    expect(purge.args).toBe("scripts/purge-retention.ts");
    expect(existsSync(path.join(ROOT, "scripts/purge-retention.ts"))).toBe(
      true,
    );
    expect(purge.cwd).toBe(ROOT);
    expect(purge.cron_restart).toBe("17 3 * * *");
    expect(purge.autorestart).toBe(false);
  });

  // The first real purge permanently deletes documents: it stays a dry run
  // until the owner switches the file to on in a pull request.
  it("sets an explicit PURGE_MODE that never deletes without review", () => {
    expect(["off", "dry-run", "on"]).toContain(String(purge.env?.PURGE_MODE));
  });

  // The showcase is seeded once and nobody edits it: without the keep list
  // the purge would delete and tombstone it after RETENTION_DAYS.
  it("keeps exactly the default-namespace showcase documents", () => {
    const list = parsePurgeKeepDocuments(
      String(purge.env?.PURGE_KEEP_DOCUMENTS),
    );
    expect(list.invalid).toEqual([]);
    expect(list.overLimit).toEqual([]);
    expect([...list.names]).toEqual(showcaseDocIds(DEFAULT_NAMESPACE));
  });

  it("uses the same database and retention env as the servers", () => {
    const storageKeys = (env: App["env"] = {}) =>
      Object.keys(env).filter((key) => /^DB_PATH$|RETENTION/.test(key));
    for (const server of ["editor-hocus", "editor-next"]) {
      const env = app(server).env ?? {};
      for (const key of storageKeys(env)) {
        expect(purge.env?.[key], `${server} ${key}`).toBe(env[key]);
      }
    }
    expect(purge.env?.DB_PATH).toBe(app("editor-hocus").env?.DB_PATH);
  });
});

// Production turns live shares on (deploy/production.env has the web side).
// Each setting must be one the server accepts, images and comments only
// with shares, and the share endpoints may answer only the site's origin.
describe("ecosystem.config.cjs share server", () => {
  const hocus = app("editor-hocus").env ?? {};

  it("turns shares and comments on, share images read-only", () => {
    const modes = ["on", "readonly", "off"];
    expect(modes).toContain(String(hocus.HOCUS_SHARES));
    expect(modes).toContain(String(hocus.HOCUS_ASSETS));
    expect(modes).toContain(String(hocus.HOCUS_COMMENTS));
    expect(hocus).toMatchObject({
      HOCUS_SHARES: "on",
      HOCUS_ASSETS: "readonly",
      HOCUS_COMMENTS: "on",
    });
  });

  it("lets only origins that may open sockets call the share endpoints", () => {
    const list = (value: unknown) =>
      String(value ?? "")
        .split(",")
        .map((origin) => origin.trim())
        .filter(Boolean);
    const shareOrigins = list(hocus.HOCUS_SHARE_ORIGINS);
    expect(shareOrigins.length).toBeGreaterThan(0);
    for (const origin of shareOrigins) {
      expect(origin).toMatch(/^https:\/\/[a-z0-9.-]+$/);
      expect(list(hocus.HOCUS_ALLOWED_ORIGINS)).toContain(origin);
    }
  });

  // Desktop sharing is on in release builds: a live document's socket
  // opens from the app's window, whose Origin is `app://tinydocy`.
  it("lets the desktop app's window open a live document's socket", () => {
    const origins = String(hocus.HOCUS_ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((origin) => origin.trim());
    expect(origins).toContain(APP_ORIGIN);
    expect(origins).toContain("https://tiny.docs.plus");
  });

  // Hocus and the purge's asset sweep must agree on when a share expires.
  it("sets SHARE_EXPIRY_DAYS only through the shared storageEnv", () => {
    const purge = app("editor-purge").env ?? {};
    expect(hocus.SHARE_EXPIRY_DAYS).toBe(purge.SHARE_EXPIRY_DAYS);
  });
});

describe("scripts/deploy.sh PM2 commands", () => {
  const onlyNames = [...deployScript.matchAll(/--only (\S+)/g)].map(
    (match) => match[1],
  );

  it("names only apps that exist in ecosystem.config.cjs", () => {
    expect(onlyNames.length).toBeGreaterThan(0);
    for (const name of onlyNames) app(name);
  });

  // PM2 runs an app when it adds or restarts it. The marker, written next to
  // the database just before, makes that run exit: deploys never purge.
  it("registers editor-purge without purging", () => {
    const register =
      "pm2 startOrRestart ecosystem.config.cjs --only editor-purge --update-env";
    const marker = `date +%s > "$purge_marker"`;
    expect(deployScript).toContain(
      `purge_marker="$APP_DIR/${DEPLOY_MARKER_NAME}"`,
    );
    expect(deployScript).toContain(marker);
    expect(deployScript).toContain(register);
    expect(deployScript.indexOf(marker)).toBeLessThan(
      deployScript.indexOf(register),
    );
  });

  // The host's own node is Node 14; install scripts must run on Bun.
  it("installs only through install_deps, with Bun as node", () => {
    const installs = deployScript
      .split("\n")
      .filter((line) => /\bbun install\b/.test(line));
    expect(installs).toEqual([
      'install_deps() { HUSKY=0 PATH="$node_shim:$PATH" bun install --frozen-lockfile; }',
    ]);
    expect(deployScript).toContain(
      'ln -s "$(command -v bun)" "$node_shim/node"',
    );
    // Install before the env file is in the build checkout.
    const install = '(cd "$BUILD_DIR" && install_deps)';
    const copyEnv = 'cp .env.production "$BUILD_DIR/"';
    expect(deployScript).toContain(install);
    expect(deployScript).toContain(copyEnv);
    expect(deployScript.indexOf(install)).toBeLessThan(
      deployScript.indexOf(copyEnv),
    );
  });

  // The script looks for the marker next to DB_PATH; deploy.sh writes it in
  // the app directory, PM2's cwd for editor-purge.
  it("keeps the database in the app directory, where the marker goes", () => {
    expect(String(app("editor-purge").env?.DB_PATH)).not.toContain("/");
  });
});

describe("Deploy workflow", () => {
  const workflow = parse(
    readFileSync(path.join(ROOT, ".github/workflows/deploy.yml"), "utf8"),
  ) as {
    on: Record<string, { workflows?: string[]; branches?: string[] }>;
    concurrency: { group: string; "cancel-in-progress": boolean };
    jobs: { deploy: { if: string } };
  };
  const squash = (text: string) => text.replace(/\s+/g, " ").trim();

  it("deploys automatically after CI on main and keeps the manual path", () => {
    expect(workflow.on.workflow_run?.workflows).toEqual(["CI"]);
    expect(workflow.on.workflow_run?.branches).toEqual(["main"]);
    expect(workflow.on).toHaveProperty("workflow_dispatch");
  });

  it("deploys automatically only once AUTO_DEPLOY is on", () => {
    const condition = workflow.jobs.deploy.if;
    expect(condition).toContain("vars.AUTO_DEPLOY == 'on'");
    expect(condition).not.toContain("AUTO_DEPLOY != ");
    expect(condition).toMatch(
      /^github\.event_name == 'workflow_dispatch' \|\|/,
    );
  });

  // Every CI completion on main starts a Deploy run. A skipped one in the
  // production group would cancel a deploy waiting its turn, so only runs
  // that pass the job's condition may join it.
  it("puts only runs that will deploy in the production group", () => {
    const group = squash(workflow.concurrency.group);
    expect(group).toBe(
      `\${{ (${squash(workflow.jobs.deploy.if)}) && 'deploy-production' || format('deploy-skipped-{0}', github.run_id) }}`,
    );
    expect(workflow.concurrency["cancel-in-progress"]).toBe(false);
  });
});

describe("ecosystem.config.cjs operator socket", () => {
  const configPath = path.join(ROOT, "ecosystem.config.cjs");
  /** A fresh read of the file with `env` set, as PM2 reads it on each deploy. */
  function hocusEnv(env: Record<string, string | undefined>) {
    const saved = { ...process.env };
    Object.assign(process.env, env);
    try {
      delete require.cache[require.resolve(configPath)];
      const { apps: fresh } = require(configPath) as { apps: App[] };
      return fresh.find((candidate) => candidate.name === "editor-hocus")?.env;
    } finally {
      for (const key of Object.keys(env)) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
      delete require.cache[require.resolve(configPath)];
    }
  }

  it("is off unless the token file exists, and never carries the token", () => {
    const missing = hocusEnv({
      HOCUS_ADMIN_TOKEN_FILE: path.join(ROOT, "no-such-token-file"),
    });
    expect(missing).not.toHaveProperty("HOCUS_ADMIN_SOCKET");
    expect(missing).not.toHaveProperty("HOCUS_ADMIN_TOKEN");
    const present = hocusEnv({
      HOCUS_ADMIN_TOKEN_FILE: path.join(ROOT, "package.json"),
    });
    expect(present).toMatchObject({
      HOCUS_ADMIN_SOCKET: "/opt/projects/editor.docs.plus/run/hocus-admin.sock",
      HOCUS_ADMIN_TOKEN_FILE: path.join(ROOT, "package.json"),
    });
    expect(present).not.toHaveProperty("HOCUS_ADMIN_TOKEN");
    expect(readFileSync(configPath, "utf8")).not.toMatch(
      /HOCUS_ADMIN_TOKEN\s*:/,
    );
  });
});

describe("ecosystem.config.cjs runs on the host's Node 14 (PM2's CLI)", () => {
  const source = readFileSync(path.join(ROOT, "ecosystem.config.cjs"), "utf8");

  it("requires no node: modules", () => {
    expect(source).not.toMatch(/require\(\s*["']node:/);
  });

  it("parses as ES2019", () => {
    expect(() =>
      espree.parse(source, { ecmaVersion: 2019, sourceType: "script" }),
    ).not.toThrow();
  });
});

describe("scripts/deploy.sh operator socket check", () => {
  it("pings Hocus's socket after the restart, only with a token file, never failing", () => {
    const ping = deployScript.indexOf(
      "bun scripts/share-admin.ts ping || true",
    );
    expect(ping).toBeGreaterThan(
      deployScript.indexOf("--only editor-hocus --update-env"),
    );
    const guard = deployScript.lastIndexOf(
      'if [ -f "$admin_token_file" ]',
      ping,
    );
    expect(guard).toBeGreaterThan(-1);
    // The ping is the guarded block's last command, and it never fails.
    expect(deployScript).toContain(
      "bun scripts/share-admin.ts ping || true\nfi",
    );
  });
});
