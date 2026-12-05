import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Subprocess } from "bun";

const REPO_ROOT = path.resolve(import.meta.dir, "../..");
const READY_LINE = "Hocuspocus listening";
const READY_TIMEOUT_MS = 15_000;
const PORT_ATTEMPTS = 3;
/** Longer than hocus-server's own 10 s shutdown bound. */
const STOP_TIMEOUT_MS = 12_000;

/** The raised socket limits the e2e dev servers run with (playwright.config.ts). */
const E2E_LIMITS = {
  DOC_CREATION_RATE_LIMIT: "2000",
  WS_CONNECTION_LIMIT: "200",
  WS_SOCKETS_PER_IP: "600",
  WS_UPGRADE_RATE_LIMIT: "6000",
};

export type SpawnedHocus = {
  url: string;
  dbPath: string;
  pid: number;
  /** Everything the server wrote to stdout and stderr so far. */
  logs(): string;
  /** What the server wrote to stderr alone (abuse events, hook errors). */
  stderr(): string;
  /**
   * SIGTERM, then SIGKILL after `timeoutMs`; waits for exit and for the
   * output to drain, then removes the temp DB unless the caller owns it.
   */
  stop(options?: { timeoutMs?: number }): Promise<void>;
};

/** Servers still running, killed if this process exits first. */
const running = new Set<Subprocess>();
let exitHooksInstalled = false;

function killRunning(): void {
  for (const proc of running) proc.kill("SIGKILL");
  running.clear();
}

/**
 * Kills every spawned server when this process exits or is interrupted. A
 * SIGKILL of this process runs no hook: each server also exits when its
 * stdin pipe closes (`HOCUS_EXIT_ON_STDIN_EOF`).
 */
function installExitHooks(): void {
  if (exitHooksInstalled) return;
  exitHooksInstalled = true;
  process.on("exit", killRunning);
  // A signal listener replaces the default exit, so exit explicitly.
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const) {
    process.once(signal, () => {
      killRunning();
      process.exit(code);
    });
  }
}

async function exitWithin(proc: Subprocess, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  const result = await Promise.race([proc.exited, timedOut]);
  clearTimeout(timer);
  if (result !== "timeout") return;
  proc.kill("SIGKILL");
  await proc.exited;
}

function randomPort(): number {
  return 20_000 + Math.floor(Math.random() * 20_000);
}

/** A fresh temp directory holding `db.sqlite`; callers that pass it own it. */
export function createTempDbPath(): string {
  return path.join(mkdtempSync(path.join(tmpdir(), "hocus-")), "db.sqlite");
}

/**
 * An operator tool's connection to a running server's file, as
 * `bun scripts/share-admin.ts` opens it: its writes wait up to 10 s for
 * the server's lock. Without the wait, a write that met the server's
 * debounced store failed at once with SQLITE_BUSY.
 */
export function openOperatorDb(dbPath: string): Database {
  const db = new Database(dbPath);
  db.exec("PRAGMA busy_timeout = 10000;");
  return db;
}

async function startOnce(
  port: number,
  env: Record<string, string>,
): Promise<SpawnedHocus | null> {
  const dbPath = env.DB_PATH ?? createTempDbPath();
  const merged: Record<string, string | undefined> = {
    ...process.env,
    // Env from other test files in this process must not leak into the server.
    HOCUS_MIN_CLIENT_SCHEMA: undefined,
    HOCUS_ALLOWED_ORIGINS: undefined,
    HOCUS_SHARES: undefined,
    HOCUS_DELETE_ROUTE: undefined,
    HOCUS_SHARE_ORIGINS: undefined,
    NODE_ENV: "test",
    HOCUS_HOST: "127.0.0.1",
    HOCUS_PORT: String(port),
    DB_PATH: dbPath,
    HOCUS_THROTTLE: "0",
    HOCUS_LOGGER: "0",
    HOCUS_ALLOW_ISOLATED_TABS_DOCS: "1",
    ...E2E_LIMITS,
    ...env,
    HOCUS_EXIT_ON_STDIN_EOF: "1",
  };
  const childEnv = Object.fromEntries(
    Object.entries(merged).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  installExitHooks();
  const proc = Bun.spawn(["bun", "scripts/hocus-server.ts"], {
    cwd: REPO_ROOT,
    env: childEnv,
    // Never written: the server exits when this pipe closes with us.
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  running.add(proc);
  void proc.exited.then(() => running.delete(proc));

  let output = "";
  let errorOutput = "";
  let onOutput = () => {};
  const drain = async (
    stream: ReadableStream<Uint8Array>,
    onText?: (text: string) => void,
  ) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true });
      output += text;
      onText?.(text);
      onOutput();
    }
  };
  const drained = Promise.all([
    drain(proc.stdout),
    drain(proc.stderr, (text) => {
      errorOutput += text;
    }),
  ]);

  const ready = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), READY_TIMEOUT_MS);
    onOutput = () => {
      if (!output.includes(READY_LINE)) return;
      clearTimeout(timer);
      resolve(true);
    };
    onOutput();
    proc.exited.then(() => {
      clearTimeout(timer);
      resolve(output.includes(READY_LINE));
    });
  });

  const cleanup = () => {
    if (!env.DB_PATH)
      rmSync(path.dirname(dbPath), { recursive: true, force: true });
  };

  if (!ready) {
    proc.kill("SIGKILL");
    await proc.exited;
    await drained;
    cleanup();
    if (output.includes("EADDRINUSE") || /address.*in use/i.test(output)) {
      return null;
    }
    throw new Error(`hocus-server did not start:\n${output}`);
  }

  return {
    url: `ws://127.0.0.1:${port}`,
    dbPath,
    pid: proc.pid,
    logs: () => output,
    stderr: () => errorOutput,
    async stop({ timeoutMs = STOP_TIMEOUT_MS } = {}) {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill("SIGTERM");
      }
      await exitWithin(proc, timeoutMs);
      await drained;
      cleanup();
    },
  };
}

/**
 * Runs `bun scripts/hocus-server.ts` on a random port (20000–40000) with a
 * temp `DB_PATH`, throttle and logger off, isolated tab lists allowed and the
 * raised e2e socket limits, then `env` on top. Resolves once it listens.
 * `stop()` removes the temp DB; to read the database after the server
 * stopped, pass your own `DB_PATH` (from `createTempDbPath()`) and remove
 * it yourself. The server never outlives this process.
 */
export async function spawnHocus(
  env: Record<string, string> = {},
): Promise<SpawnedHocus> {
  for (let attempt = 0; attempt < PORT_ATTEMPTS; attempt++) {
    const server = await startOnce(randomPort(), env);
    if (server) return server;
  }
  throw new Error("hocus-server: no free port after retries");
}

/**
 * {@link spawnHocus} on a fixed port: the desktop app's sync server is
 * baked in at build time (`NEXT_PUBLIC_HOCUS_URL`), so its Electron specs
 * need the server on that exact port (`E2E_HOCUS_PORT`).
 */
export async function spawnHocusAt(
  port: number,
  env: Record<string, string> = {},
): Promise<SpawnedHocus> {
  const server = await startOnce(port, env);
  if (!server) throw new Error(`hocus-server: port ${port} is taken`);
  return server;
}
