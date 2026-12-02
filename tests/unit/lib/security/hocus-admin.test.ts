import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import * as Y from "yjs";

import {
  type AdminActions,
  createAdminHandler,
  MAX_TOKEN_FILE_BYTES,
  privateDirProblem,
  readAdminToken,
  startAdminListener,
} from "@/lib/security/hocus-admin";
import { deleteThreadKeys } from "@/lib/sharing/share-comment-takedown";

const TOKEN = "t".repeat(43);
const SHARE_ID = "0b0e0f6a-8c1d-4e2f-9a3b-4c5d6e7f8a9b";
const TID = "T".repeat(22);
const ROUTE = `http://localhost/shares/${SHARE_ID}/comments/${TID}`;

const calls: [string, string][] = [];
const actions: AdminActions = {
  async deleteComment(shareId, threadId) {
    calls.push([shareId, threadId]);
    return threadId === TID
      ? { kind: "deleted", removed: 3 }
      : { kind: "missing-thread" };
  },
};

const dirs: string[] = [];
afterEach(() => {
  calls.length = 0;
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** Short paths: a Unix socket path is limited to about 104 bytes. */
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "hadm-"));
  dirs.push(dir);
  return dir;
}

async function logged(run: () => Promise<Response>) {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const response = await run();
    return {
      status: response.status,
      body: await response.json(),
      events: warn.mock.calls.map((call) => JSON.parse(String(call[0]))),
    };
  } finally {
    warn.mockRestore();
  }
}

describe("hocus admin handler", () => {
  const handle = createAdminHandler(TOKEN, actions);
  const request = (
    url: string,
    init: RequestInit & { token?: string | null } = {},
  ) => {
    const { token = TOKEN, ...rest } = init;
    return new Request(url, {
      method: "DELETE",
      ...rest,
      headers: token === null ? {} : { Authorization: `Bearer ${token}` },
    });
  };

  it("deletes a thread with the token and logs it without the token", async () => {
    const result = await logged(() => handle(request(ROUTE)));
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ kind: "deleted", removed: 3 });
    expect(calls).toEqual([[SHARE_ID, TID]]);
    expect(result.events).toEqual([
      expect.objectContaining({
        event: "hocus_admin_request",
        method: "DELETE",
        status: 200,
        share_id: SHARE_ID,
        thread_id: TID,
        result: "deleted",
      }),
    ]);
    expect(JSON.stringify(result.events)).not.toContain(TOKEN);
  });

  it("refuses a missing or wrong token and logs the attempt", async () => {
    for (const token of [null, "", `${TOKEN}x`, TOKEN.slice(1)]) {
      const result = await logged(() => handle(request(ROUTE, { token })));
      expect(result.status).toBe(401);
      expect(result.events[0]).toMatchObject({ status: 401 });
    }
    const basic = await logged(() =>
      handle(
        new Request(ROUTE, {
          method: "DELETE",
          headers: { Authorization: TOKEN },
        }),
      ),
    );
    expect(basic.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("refuses other routes, methods and malformed ids", async () => {
    expect(
      (await logged(() => handle(request("http://localhost/x")))).status,
    ).toBe(404);
    expect(
      (await logged(() => handle(request(ROUTE, { method: "POST" })))).status,
    ).toBe(405);
    for (const url of [
      `http://localhost/shares/not-a-share/comments/${TID}`,
      `http://localhost/shares/${SHARE_ID}/comments/short`,
      `http://localhost/shares/${SHARE_ID}/comments/${"T".repeat(21)}%2F`,
    ])
      expect((await logged(() => handle(request(url)))).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("answers 404 for a thread that isn't there", async () => {
    const other = ROUTE.replace(TID, "U".repeat(22));
    const result = await logged(() => handle(request(other)));
    expect(result).toMatchObject({
      status: 404,
      body: { kind: "missing-thread" },
    });
  });
});

describe("startAdminListener", () => {
  /** Runs `start`, capturing what it logs to stderr and stdout. */
  async function quietly<T>(start: () => Promise<T>) {
    const error = spyOn(console, "error").mockImplementation(() => {});
    const log = spyOn(console, "log").mockImplementation(() => {});
    try {
      const result = await start();
      return {
        result,
        refusal: error.mock.calls.map((call) => String(call[0])).join("\n"),
      };
    } finally {
      error.mockRestore();
      log.mockRestore();
    }
  }
  const listeners: { stop(): void }[] = [];
  afterEach(() => {
    for (const listener of listeners.splice(0)) listener.stop();
  });
  /** A 0600 token file in its own private directory. */
  const tokenFile = (token = TOKEN) => {
    const file = path.join(tempDir(), "token");
    writeFileSync(file, `${token}\n`, { mode: 0o600 });
    return file;
  };
  const start = async (
    socketPath: string,
    config: { tokenFile?: string } = {},
  ) => {
    const outcome = await quietly(() =>
      startAdminListener(
        { socketPath, tokenFile: tokenFile(), ...config },
        actions,
      ),
    );
    if (outcome.result) listeners.push(outcome.result);
    return outcome;
  };

  it("stays off without a socket path", async () => {
    expect(
      await startAdminListener({ tokenFile: tokenFile() }, actions),
    ).toBeNull();
    expect(
      await startAdminListener(
        { socketPath: "  ", tokenFile: tokenFile() },
        actions,
      ),
    ).toBeNull();
  });

  it("is off, without a refusal, when the token file is missing", async () => {
    const socket = path.join(tempDir(), "a.sock");
    const log = spyOn(console, "log").mockImplementation(() => {});
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const listener = await startAdminListener(
        { socketPath: socket, tokenFile: path.join(tempDir(), "none") },
        actions,
      );
      expect(listener).toBeNull();
      expect(error).not.toHaveBeenCalled();
      expect(String(log.mock.calls[0]?.[0])).toContain(
        "admin socket off: no token file",
      );
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it("refuses without a token file setting or with a short token", async () => {
    const socket = path.join(tempDir(), "a.sock");
    const unset = await quietly(() =>
      startAdminListener({ socketPath: socket }, actions),
    );
    expect(unset.result).toBeNull();
    expect(unset.refusal).toContain("HOCUS_ADMIN_TOKEN_FILE is not set");
    const short = await start(socket, { tokenFile: tokenFile("short") });
    expect(short.result).toBeNull();
    expect(short.refusal).toContain("at least 32 characters");
  });

  it("reads the token file without following a symlink or blocking on a FIFO", async () => {
    const real = tokenFile();
    const link = path.join(tempDir(), "token");
    symlinkSync(real, link);
    expect(() => readAdminToken(link)).toThrow("is a symlink");
    const fifoDir = tempDir();
    const fifo = path.join(fifoDir, "token");
    expect(Bun.spawnSync(["mkfifo", "-m", "600", fifo]).exitCode).toBe(0);
    const started = Date.now();
    expect(() => readAdminToken(fifo)).toThrow("is not a regular file");
    expect(Date.now() - started < 1000).toBe(true);
    const socket = path.join(tempDir(), "a.sock");
    expect((await start(socket, { tokenFile: link })).result).toBeNull();
    expect((await start(socket, { tokenFile: fifo })).result).toBeNull();
  });

  it("refuses a token file larger than it reads, never truncating it", () => {
    const file = tokenFile(TOKEN + "x".repeat(MAX_TOKEN_FILE_BYTES));
    expect(() => readAdminToken(file)).toThrow(
      `larger than ${MAX_TOKEN_FILE_BYTES} bytes`,
    );
    // At the limit it is still read whole.
    const exact = tokenFile("t".repeat(MAX_TOKEN_FILE_BYTES - 1));
    expect(readAdminToken(exact)).toHaveLength(MAX_TOKEN_FILE_BYTES - 1);
  });

  it("refuses a token file in a directory others can write to", () => {
    const file = tokenFile();
    chmodSync(path.dirname(file), 0o770);
    expect(() => readAdminToken(file)).toThrow("writable by group or others");
    chmodSync(path.dirname(file), 0o700);
    expect(readAdminToken(file)).toBe(TOKEN);
    expect(() => readAdminToken("relative/token")).toThrow("absolute path");
  });

  it("refuses relative, abstract and too-long paths without touching the disk", async () => {
    const cases: [string, string][] = [
      ["relative.sock", "must be absolute"],
      ["\0abstract", "abstract"],
      ["@abstract", "abstract"],
      [`/tmp/${"x".repeat(120)}.sock`, "longer than"],
    ];
    for (const [socket, why] of cases) {
      const { result, refusal } = await start(socket);
      expect(result).toBeNull();
      expect(refusal).toContain(why);
    }
  });

  it("creates a missing directory 0700, but never its parents", async () => {
    const root = tempDir();
    const made = await start(path.join(root, "run", "a.sock"));
    expect(made.result).not.toBeNull();
    expect(statSync(path.join(root, "run")).mode & 0o777).toBe(0o700);
    const deep = await start(path.join(root, "no", "such", "a.sock"));
    expect(deep.result).toBeNull();
    expect(deep.refusal).toContain("cannot create");
  });

  it("refuses a directory others can write to", async () => {
    const dir = tempDir();
    chmodSync(dir, 0o777);
    const { result, refusal } = await start(path.join(dir, "a.sock"));
    expect(result).toBeNull();
    expect(refusal).toContain("writable by group or others");
    expect(privateDirProblem(dir)).toContain("mode 777");
  });

  it("refuses a directory owned by someone else", () => {
    const dir = tempDir();
    const uid = (process.getuid?.() ?? 0) + 1;
    expect(privateDirProblem(dir, uid)).toContain("is owned by uid");
  });

  it("never replaces a file or a symlink at the path", async () => {
    const dir = tempDir();
    const file = path.join(dir, "a.sock");
    writeFileSync(file, "keep me");
    const kept = await start(file);
    expect(kept.result).toBeNull();
    expect(kept.refusal).toContain("is not a socket");
    expect(readFileSync(file, "utf8")).toBe("keep me");
    const link = path.join(dir, "b.sock");
    symlinkSync(path.join(dir, "missing-target"), link);
    const dangling = await start(link);
    expect(dangling.result).toBeNull();
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
  });

  it("leaves a live socket alone and replaces a stale one", async () => {
    const socket = path.join(tempDir(), "a.sock");
    const first = await start(socket);
    expect(first.result).not.toBeNull();
    const second = await start(socket);
    expect(second.result).toBeNull();
    expect(second.refusal).toContain("another process is listening");
    // The first still answers.
    const ping = await fetch("http://localhost/ping", {
      unix: socket,
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(ping.status).toBe(200);
    // A stale socket file: its listener died without removing it (Bun
    // removes it on a clean stop, so move it aside while stopping).
    const stalePath = path.join(path.dirname(socket), "s.sock");
    const gone = Bun.serve({ unix: stalePath, fetch: () => new Response("") });
    renameSync(stalePath, `${stalePath}.tmp`);
    gone.stop(true);
    renameSync(`${stalePath}.tmp`, stalePath);
    expect(lstatSync(stalePath).isSocket()).toBe(true);
    // A socket it can't connect to for another reason (here no write
    // permission: EACCES) is neither live nor proven stale: left alone.
    chmodSync(stalePath, 0o000);
    const unknown = await start(stalePath);
    expect(unknown.result).toBeNull();
    expect(unknown.refusal).toContain("cannot tell whether");
    expect(lstatSync(stalePath).isSocket()).toBe(true);
    chmodSync(stalePath, 0o600);
    const replaced = await start(stalePath);
    expect(replaced.result).not.toBeNull();
  });

  it("listens on an owner-only Unix socket with the token from an owner-only file", async () => {
    const dir = tempDir();
    const file = path.join(dir, "token");
    writeFileSync(file, `${TOKEN}\n`, { mode: 0o644 });
    const loose = await start(path.join(dir, "a.sock"), { tokenFile: file });
    expect(loose.result).toBeNull();
    expect(loose.refusal).toContain("use 0600");
    chmodSync(file, 0o600);
    const socket = path.join(dir, "a.sock");
    const { result } = await start(socket, { tokenFile: file });
    expect(result).not.toBeNull();
    expect(statSync(socket).mode & 0o777).toBe(0o600);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const response = await fetch(ROUTE, {
        method: "DELETE",
        unix: socket,
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(response.status).toBe(200);
    } finally {
      warn.mockRestore();
    }
    expect(readAdminToken(file)).toBe(TOKEN);
    expect(() => readAdminToken(path.join(dir, "none"))).toThrow(
      "no token file",
    );
  });
});

describe("deleteThreadKeys", () => {
  it("deletes the thread's head, anchors, status and messages only", () => {
    const doc = new Y.Doc();
    const map = doc.getMap<unknown>("comments");
    const other = "U".repeat(22);
    for (const key of [
      `t:${TID}`,
      `a:${TID}`,
      `s:${TID}`,
      `m:${TID}:${TID}`,
      `m:${TID}:${"M".repeat(22)}`,
      `t:${other}`,
      `m:${other}:${other}`,
    ])
      map.set(key, {});
    expect(deleteThreadKeys(map, TID)).toBe(5);
    expect([...map.keys()].sort()).toEqual([
      `m:${other}:${other}`,
      `t:${other}`,
    ]);
    expect(deleteThreadKeys(map, TID)).toBe(0);
  });
});
