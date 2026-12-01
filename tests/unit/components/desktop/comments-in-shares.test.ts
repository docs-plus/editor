/**
 * Comments in shares and copies on desktop (P4.11, comments design §6.3,
 * §6.4, §11.9, §11.10): the role a share gives comments, the Paused
 * `comments_full` actions, the New dot's stored record and the copy.
 */
import { afterEach, describe, expect, test } from "bun:test";

import { consentCommentsLine } from "@/components/desktop/consent/consent-root";
import { includeCommentsLabel } from "@/components/desktop/file-dialogs";
import {
  MAX_SEEN_DOCS,
  SEEN_KEY,
  seenStorageFor,
} from "@/components/desktop/share/seen-storage";
import { actionsFor } from "@/components/desktop/share/share-control";
import { commentAccess } from "@/components/desktop/share/use-doc-comments";
import { present } from "@/components/desktop/status-chip/present";
import type { SyncState } from "@/lib/sync/doc-sync-state";
import { HEALTHY, LOCAL } from "@/lib/sync/doc-sync-state";

const live: SyncState = { kind: "live", connection: "online", attempt: 0 };
const viewOnly: SyncState = { kind: "view_only", forkedEdits: false };

afterEach(() => localStorage.removeItem(SEEN_KEY));

describe("the role a document gives comments", () => {
  test("Local is the owner's; a share follows its link", () => {
    expect(commentAccess(LOCAL, false)).toEqual({
      kind: "local",
      role: "owner",
    });
    expect(commentAccess(live, true)).toEqual({ kind: "share", role: "owner" });
    expect(commentAccess(live, false)).toEqual({ kind: "share", role: "edit" });
  });

  test("a view-only share reads comments only, its sharer too", () => {
    for (const owner of [true, false]) {
      expect(commentAccess(viewOnly, owner)).toEqual({
        kind: "share",
        role: "view",
      });
      expect(
        commentAccess(
          {
            kind: "shares_off",
            resume: { kind: "view_only", forkedEdits: false },
          },
          owner,
        ).role,
      ).toBe("view");
    }
  });
});

describe("Paused: comments full", () => {
  test("the chip offers Show Comments and Retry", () => {
    const state: SyncState = {
      kind: "paused",
      reason: "comments_full",
      attempt: 0,
    };
    const view = present({
      sync: state,
      readOnly: null,
      health: HEALTHY,
      title: "Plan",
    });
    expect(actionsFor(state, false, view.actions)).toEqual([
      "show_comments",
      "retry",
    ]);
  });
});

describe("the New dot's record on this device", () => {
  test("keeps one record per document and reads it back", () => {
    const store = seenStorageFor("doc-a");
    expect(store.read()).toBeNull();
    store.write({ sv: { 7: 3 }, pending: ["Q".repeat(22)] });
    expect(seenStorageFor("doc-a").read()).toEqual({
      sv: { 7: 3 },
      pending: ["Q".repeat(22)],
    });
    expect(seenStorageFor("doc-b").read()).toBeNull();
  });

  test("keeps only the most recent documents", () => {
    let clock = 0;
    for (let i = 0; i <= MAX_SEEN_DOCS; i++)
      seenStorageFor(`doc-${i}`, () => clock++).write({ sv: {}, pending: [] });
    expect(seenStorageFor("doc-0").read()).toBeNull();
    expect(seenStorageFor(`doc-${MAX_SEEN_DOCS}`).read()).not.toBeNull();
  });

  test("treats a damaged slot as empty", () => {
    localStorage.setItem(SEEN_KEY, "{not json");
    expect(seenStorageFor("doc-a").read()).toBeNull();
    localStorage.setItem(
      SEEN_KEY,
      JSON.stringify({ v: 1, docs: { "doc-a": { sv: "x", pending: [] } } }),
    );
    expect(seenStorageFor("doc-a").read()).toBeNull();
  });
});

describe("copy (§11.10)", () => {
  test("consent counts the comments that go live", () => {
    expect(consentCommentsLine(12)).toBe(
      "Everyone with the link will see this document and its 12 comments.",
    );
    expect(consentCommentsLine(1)).toBe(
      "Everyone with the link will see this document and its 1 comment.",
    );
  });

  test("Send a copy names its checkbox", () => {
    expect(includeCommentsLabel(12)).toBe("Include comments (12)");
  });
});
