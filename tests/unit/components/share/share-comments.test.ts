/**
 * Comments on the web `/s/` view (P4.11; comments design §6.3): by the
 * link's role, the server's switch and the build's, mounted only once the
 * share went live; read-only for the session's reasons, each with its own
 * copy (§11.10).
 */
import { describe, expect, test } from "bun:test";

import { blockedCopy, COMMENT_COPY } from "@/components/comments/copy";
import { shareCommentRole } from "@/components/share/share-view";
import { canComment } from "@/lib/comments/permissions";

const base = {
  build: true,
  server: "on" as const,
  role: "edit" as const,
  wentLive: true,
};

describe("shareCommentRole", () => {
  test("an edit link comments; a view link reads", () => {
    expect(shareCommentRole(base)).toBe("edit");
    expect(shareCommentRole({ ...base, role: "view" })).toBe("view");
  });

  test("nothing before the first live connection", () => {
    expect(shareCommentRole({ ...base, wentLive: false })).toBeNull();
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
  test("a view link asks for an edit link", () => {
    expect(blockedCopy("view", "view_only")).toBe(COMMENT_COPY.viewLink);
  });

  test("an edit link on a view-only share: editing is off for everyone", () => {
    // The session's reason: the gate refuses, and the copy doesn't ask
    // for the edit link they already hold.
    expect(
      canComment({
        role: "edit",
        kind: "share",
        readOnlyReason: "view_only",
        feature: "on",
      }),
    ).toBe(false);
    expect(blockedCopy("edit", "view_only")).toBe(
      "Editing was turned off for everyone, so comments are read-only too.",
    );
  });

  test("a stopped share, then the server's read-only switch", () => {
    expect(blockedCopy("edit", "stopped")).toBe(
      "This document stopped syncing, so comments are read-only.",
    );
    expect(blockedCopy("edit", null, true)).toBe(
      "Comments are read-only on the server right now.",
    );
    expect(blockedCopy("edit", null)).toBeNull();
  });
});
