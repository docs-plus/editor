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
  SEEN_ENTRY_PREFIX,
  SEEN_KEY,
  SEEN_MAX_AGE_DAYS,
  seenStorageFor,
} from "@/components/desktop/share/seen-storage";
import { actionsFor } from "@/components/desktop/share/share-control";
import {
  commentAccess,
  lineageRetryMs,
  type StoredShare,
} from "@/components/desktop/share/use-doc-comments";
import { present } from "@/components/desktop/status-chip/present";
import type { SyncState } from "@/lib/sync/doc-sync-state";
import { HEALTHY, JOINING, LOCAL } from "@/lib/sync/doc-sync-state";

const live: SyncState = { kind: "live", connection: "online", attempt: 0 };
const viewOnly: SyncState = { kind: "view_only", forkedEdits: false };
const VIEW = { kind: "share", role: "view" } as const;

afterEach(() => {
  localStorage.removeItem(SEEN_KEY);
  localStorage.removeItem(`${SEEN_ENTRY_PREFIX}doc-a`);
  localStorage.removeItem(`${SEEN_ENTRY_PREFIX}doc-b`);
});

describe("the role a document gives comments (#355 review)", () => {
  const known = (state: SyncState, owner = false, enabled = true) => ({
    state,
    owner,
    enabled,
    resolved: true,
  });
  const editShare: StoredShare = { role: "edit", owner: false };

  test("nothing until the share state is known: never Local by default", () => {
    for (const stored of [null, editShare])
      expect(
        commentAccess(stored, { ...known(LOCAL), resolved: false }),
      ).toBeNull();
  });

  test("Local is the owner's; a share follows its link", () => {
    expect(commentAccess(null, known(LOCAL))).toEqual({
      kind: "local",
      role: "owner",
    });
    expect(commentAccess(editShare, known(live, true))).toEqual({
      kind: "share",
      role: "owner",
    });
    expect(commentAccess(editShare, known(live))).toEqual({
      kind: "share",
      role: "edit",
    });
  });

  test("a view link reads only, even before its first sync says so", () => {
    const viewLink: StoredShare = { role: "view", owner: false };
    expect(commentAccess(viewLink, known(JOINING))).toEqual(VIEW);
    expect(commentAccess(viewLink, known(live))).toEqual(VIEW);
  });

  test("a view-only share reads only, its sharer too", () => {
    for (const owner of [true, false]) {
      expect(commentAccess(editShare, known(viewOnly, owner))).toEqual(VIEW);
      expect(
        commentAccess(
          editShare,
          known(
            {
              kind: "shares_off",
              resume: { kind: "live", connection: "online", attempt: 0 },
            },
            owner,
          ),
        ),
      ).toEqual(VIEW);
    }
  });

  test("sharing off in main: a document with a share reads only", () => {
    expect(commentAccess(editShare, known(LOCAL, true, false))).toEqual(VIEW);
    expect(
      commentAccess({ role: "edit", owner: true }, known(LOCAL, true, false)),
    ).toEqual(VIEW);
    expect(commentAccess(null, known(LOCAL, false, false))).toEqual({
      kind: "local",
      role: "owner",
    });
  });

  test("a share kept as Local is the owner's again", () => {
    expect(commentAccess(editShare, known(LOCAL))).toEqual({
      kind: "local",
      role: "owner",
    });
  });

  test("doc.lineage retries back off to 30 s", () => {
    expect([0, 1, 2, 10].map(lineageRetryMs)).toEqual([
      500, 1000, 2000, 30_000,
    ]);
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
  test("keeps one record per document, in its own key", () => {
    const store = seenStorageFor("doc-a");
    expect(store.read()).toBeNull();
    store.write({ sv: { 7: 3 }, pending: ["Q".repeat(22)] });
    expect(seenStorageFor("doc-a").read()).toEqual({
      sv: { 7: 3 },
      pending: ["Q".repeat(22)],
    });
    expect(localStorage.getItem(`${SEEN_ENTRY_PREFIX}doc-a`)).toContain(
      '"7":3',
    );
    // The index holds times only, never another document's record.
    expect(localStorage.getItem(SEEN_KEY)).not.toContain("sv");
    expect(seenStorageFor("doc-b").read()).toBeNull();
  });

  test("keeps the latest 30 documents, as Continue does", () => {
    let clock = 0;
    for (let i = 0; i <= MAX_SEEN_DOCS; i++)
      seenStorageFor(`doc-${i}`, () => clock++).write({ sv: {}, pending: [] });
    expect(seenStorageFor("doc-0", () => clock).read()).toBeNull();
    expect(localStorage.getItem(`${SEEN_ENTRY_PREFIX}doc-0`)).toBeNull();
    expect(
      seenStorageFor(`doc-${MAX_SEEN_DOCS}`, () => clock).read(),
    ).not.toBeNull();
    for (let i = 0; i <= MAX_SEEN_DOCS; i++)
      localStorage.removeItem(`${SEEN_ENTRY_PREFIX}doc-${i}`);
  });

  test("forgets a record after 14 days", () => {
    const day = 24 * 60 * 60 * 1000;
    seenStorageFor("doc-a", () => 0).write({ sv: {}, pending: [] });
    expect(seenStorageFor("doc-a", () => 13 * day).read()).not.toBeNull();
    expect(
      seenStorageFor("doc-a", () => (SEEN_MAX_AGE_DAYS + 1) * day).read(),
    ).toBeNull();
  });

  test("treats a damaged record or index as empty", () => {
    localStorage.setItem(SEEN_KEY, "{not json");
    expect(seenStorageFor("doc-a").read()).toBeNull();
    seenStorageFor("doc-a").write({ sv: {}, pending: [] });
    localStorage.setItem(
      `${SEEN_ENTRY_PREFIX}doc-a`,
      '{"sv":"x","pending":[]}',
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
