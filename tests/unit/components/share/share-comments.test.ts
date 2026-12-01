/**
 * Comments on the web `/s/` view (P4.11; comments design §6.3): by the
 * link's role, the server's switch and the build's, mounted only once the
 * share went live.
 */
import { describe, expect, test } from "bun:test";

import { shareCommentRole } from "@/components/share/share-view";
import { canComment } from "@/lib/comments/permissions";
import type { ShareConnection } from "@/lib/platform/web/share-doc-session";

const live = (readOnly = false): ShareConnection =>
  ({ kind: "live", readOnly }) as ShareConnection;
const base = {
  build: true,
  server: "on" as const,
  role: "edit" as const,
  connection: live(),
  wentLive: true,
};

describe("shareCommentRole", () => {
  test("an edit link comments; a view link reads", () => {
    expect(shareCommentRole(base)).toBe("edit");
    expect(shareCommentRole({ ...base, role: "view" })).toBe("view");
  });

  test("an edit link reads once the share is view-only for everyone", () => {
    expect(shareCommentRole({ ...base, connection: live(true) })).toBe("view");
  });

  test("nothing before the first live connection", () => {
    expect(
      shareCommentRole({
        ...base,
        wentLive: false,
        connection: { kind: "connecting" } as ShareConnection,
      }),
    ).toBeNull();
  });

  test("a later retry keeps the comments mounted", () => {
    expect(
      shareCommentRole({
        ...base,
        connection: {
          kind: "retrying",
          reason: "comment_rate",
          retryInMs: 2000,
        } as ShareConnection,
      }),
    ).toBe("edit");
  });

  test("off in the build or on the server: none; readonly still mounts", () => {
    expect(shareCommentRole({ ...base, build: false })).toBeNull();
    expect(shareCommentRole({ ...base, server: "off" })).toBeNull();
    expect(shareCommentRole({ ...base, server: "readonly" })).toBe("edit");
    // Mounted read-only: the gate refuses every write.
    expect(
      canComment({
        role: "edit",
        kind: "share",
        readOnlyReason: null,
        feature: "readonly",
      }),
    ).toBe(false);
  });
});

describe("why the share's comments are read-only (§11.10)", () => {
  test("a view link, then the server's read-only switch", async () => {
    const { blockedCopy, COMMENT_COPY } = await import(
      "@/components/comments/copy"
    );
    expect(blockedCopy("view", null, true)).toBe(COMMENT_COPY.viewLink);
    expect(blockedCopy("edit", null, true)).toBe(
      "Comments are read-only on the server right now.",
    );
    expect(blockedCopy("edit", null)).toBeNull();
  });
});
