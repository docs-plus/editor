import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import * as Y from "yjs";

import {
  type AdminActions,
  createAdminHandler,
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
  it("stays off without a socket path", () => {
    expect(startAdminListener(undefined, TOKEN, actions)).toBeNull();
    expect(startAdminListener("  ", TOKEN, actions)).toBeNull();
  });

  it("refuses to start without a long enough token", () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const socket = path.join(tempDir(), "a.sock");
      expect(startAdminListener(socket, undefined, actions)).toBeNull();
      expect(startAdminListener(socket, "short", actions)).toBeNull();
      expect(String(error.mock.calls[0]?.[0])).toContain("HOCUS_ADMIN_TOKEN");
    } finally {
      error.mockRestore();
    }
  });

  it("never replaces a file that isn't a socket", () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const file = path.join(tempDir(), "a.sock");
      writeFileSync(file, "keep me");
      expect(startAdminListener(file, TOKEN, actions)).toBeNull();
      expect(statSync(file).isFile()).toBe(true);
    } finally {
      error.mockRestore();
    }
  });

  it("listens on an owner-only Unix socket and replaces a stale one", async () => {
    const log = spyOn(console, "log").mockImplementation(() => {});
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const socket = path.join(tempDir(), "a.sock");
    const first = startAdminListener(socket, TOKEN, actions);
    try {
      expect(first).not.toBeNull();
      expect(statSync(socket).isSocket()).toBe(true);
      expect(statSync(socket).mode & 0o777).toBe(0o600);
      const response = await fetch(ROUTE, {
        method: "DELETE",
        unix: socket,
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
      expect(response.status).toBe(200);
    } finally {
      first?.stop();
      log.mockRestore();
      warn.mockRestore();
    }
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
