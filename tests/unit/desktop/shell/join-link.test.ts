/**
 * Open Link… and `tinydocy://` input (P4.5): only a whole link to this
 * build's server joins; everything else is refused with words, never
 * opened, and never echoes the secret.
 */
import { describe, expect, it } from "bun:test";
import { randomBytes } from "node:crypto";

import { fromDeepLink, parseJoinText } from "@/desktop/main/join-link";
import {
  formatShareDeepLink,
  OTHER_SERVER_COPY,
} from "@/lib/sharing/deep-link";
import { LINK_PROBLEM_COPY } from "@/lib/sharing/link";

const HOST = "tiny.docs.plus";
const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
const e = randomBytes(16).toString("base64url");
const v = randomBytes(32).toString("base64url");
const NOT_A_LINK =
  "That isn't a TinyDocy link. Copy the whole link you were sent.";

describe("pasted share links", () => {
  it("an edit link joins with its role and secret", () => {
    expect(parseJoinText(`https://${HOST}/s/${id}#e=${e}`, HOST)).toEqual({
      kind: "join",
      shareId: id,
      role: "edit",
      secret: e,
    });
  });

  it("a view link joins view-only; spaces around the paste are fine", () => {
    expect(parseJoinText(`  https://${HOST}/s/${id}#v=${v}\n`, HOST)).toEqual({
      kind: "join",
      shareId: id,
      role: "view",
      secret: v,
    });
  });

  it("another server's link is refused with its own words", () => {
    expect(parseJoinText(`https://evil.example/s/${id}#e=${e}`, HOST)).toEqual({
      kind: "refused",
      message: OTHER_SERVER_COPY,
    });
  });

  it("a truncated or newer fragment says what is wrong", () => {
    expect(
      parseJoinText(`https://${HOST}/s/${id}#e=${e.slice(0, 10)}`, HOST),
    ).toEqual({ kind: "refused", message: LINK_PROBLEM_COPY.incomplete });
    expect(parseJoinText(`https://${HOST}/s/${id}`, HOST)).toEqual({
      kind: "refused",
      message: LINK_PROBLEM_COPY.missing,
    });
    expect(parseJoinText(`https://${HOST}/s/${id}#k=abc`, HOST)).toEqual({
      kind: "refused",
      message: LINK_PROBLEM_COPY.newer,
    });
  });

  it("anything else is not a link: no join, no secret in the words", () => {
    const refusals = [
      "",
      "   ",
      "hello",
      `http://${HOST}/s/${id}#e=${e}`,
      `https://${HOST}/s/not-a-uuid#e=${e}`,
      `https://${HOST}/s/${id}/extra#e=${e}`,
      `https://${HOST}/d/${id}#e=${e}`,
      `javascript:alert(1)//${id}#e=${e}`,
      `file:///s/${id}#e=${e}`,
      `https://${HOST}/s/${id}#e=${e}${"x".repeat(5000)}`,
      42,
      null,
      { url: `https://${HOST}/s/${id}#e=${e}` },
    ];
    for (const text of refusals) {
      const target = parseJoinText(text, HOST);
      expect(target.kind).toBe("refused");
      if (target.kind === "refused") expect(target.message).not.toContain(e);
    }
    expect(parseJoinText("hello", HOST)).toEqual({
      kind: "refused",
      message: NOT_A_LINK,
    });
  });
});

describe("pasted deep links", () => {
  it("a tinydocy:// link joins like the share link", () => {
    const link = formatShareDeepLink({
      server: HOST,
      shareId: id,
      role: "edit",
      secret: e,
    });
    expect(parseJoinText(link, HOST)).toEqual({
      kind: "join",
      shareId: id,
      role: "edit",
      secret: e,
    });
  });

  it("another server's deep link is refused", () => {
    const link = formatShareDeepLink({
      server: "evil.example",
      shareId: id,
      role: "view",
      secret: v,
    });
    expect(parseJoinText(link, HOST)).toEqual({
      kind: "refused",
      message: OTHER_SERVER_COPY,
    });
  });

  it("a mangled tinydocy: text is not a link", () => {
    expect(parseJoinText("tinydocy://settings", HOST)).toEqual({
      kind: "refused",
      message: NOT_A_LINK,
    });
  });

  it("every deep-link verdict maps to a target", () => {
    expect(fromDeepLink({ kind: "newer", server: HOST, shareId: id })).toEqual({
      kind: "refused",
      message: LINK_PROBLEM_COPY.newer,
    });
    expect(
      fromDeepLink({ kind: "incomplete", server: HOST, shareId: id }),
    ).toEqual({ kind: "refused", message: LINK_PROBLEM_COPY.incomplete });
    expect(fromDeepLink({ kind: "other_server", server: "x.example" })).toEqual(
      { kind: "refused", message: OTHER_SERVER_COPY },
    );
  });
});
