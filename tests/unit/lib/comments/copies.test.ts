/**
 * Comments in copies (comments design §6.4, §10 "Copies"): a copy without
 * comments has no `comments` root and none of the comment text in its
 * bytes, and keeps the document's text.
 */
import { describe, expect, it } from "bun:test";

import * as Y from "yjs";

import {
  COMMENTS_ROOT_NAME,
  cloneDocumentInto,
  countThreads,
  documentOnlyState,
  stateWithoutComments,
} from "@/lib/comments/copies";
import { COMMENTS_ROOT } from "@/lib/comments/model";
import { yDocToJSON } from "@/lib/headless/headless-schema";

import { createHarnessClient } from "../../../helpers/comment-harness";

const SECRET = "Only the reviewers should read this";

const bytesHold = (bytes: Uint8Array, text: string) =>
  new TextDecoder("utf-8", { fatal: false }).decode(bytes).includes(text);

function decoded(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc;
}

describe("copies without comments", () => {
  it("drops the comments root and every comment byte, keeping the text", () => {
    const client = createHarnessClient();
    client.createThread({ from: 14, to: 18 }, SECRET);
    client.createThread({ from: 19, to: 24 }, "Second");
    const full = Y.encodeStateAsUpdate(client.doc);
    expect(bytesHold(full, SECRET)).toBe(true);
    expect(countThreads(decoded(full))).toBe(2);

    const stripped = stateWithoutComments(full);
    expect(bytesHold(stripped, SECRET)).toBe(false);
    expect(bytesHold(stripped, "comments")).toBe(false);
    const copy = decoded(stripped);
    expect(copy.share.has("comments")).toBe(false);
    expect(countThreads(copy)).toBe(0);
    expect(yDocToJSON(copy)).toEqual(yDocToJSON(decoded(full)));
  });

  it("drops a comments root whose keys were all deleted", () => {
    const client = createHarnessClient();
    const tid = client.createThread({ from: 14, to: 18 }, SECRET);
    expect(tid).not.toBeNull();
    client.doc.transact(() => {
      for (const key of [...client.store.map.keys()])
        client.store.map.delete(key);
    });
    const full = Y.encodeStateAsUpdate(client.doc);
    // A deleted key still names its root in the bytes.
    expect(bytesHold(full, "comments")).toBe(true);
    expect(bytesHold(stateWithoutComments(full), "comments")).toBe(false);
  });

  it("returns a state that never had comments unchanged", () => {
    const client = createHarnessClient();
    const full = Y.encodeStateAsUpdate(client.doc);
    expect(stateWithoutComments(full)).toBe(full);
    expect(countThreads(new Y.Doc())).toBe(0);
  });

  it("copies only the document fragment of an open Y.Doc", () => {
    const client = createHarnessClient();
    client.createThread({ from: 14, to: 18 }, SECRET);
    const copy = decoded(documentOnlyState(client.doc));
    expect(copy.share.has("comments")).toBe(false);
    expect(yDocToJSON(copy)).toEqual(yDocToJSON(client.doc));
  });

  it("clones into another Y.Doc in one transaction, under its client id", () => {
    const client = createHarnessClient();
    client.createThread({ from: 14, to: 18 }, SECRET);
    const target = new Y.Doc();
    const origins: unknown[] = [];
    target.on("update", (_update: Uint8Array, origin: unknown) =>
      origins.push(origin),
    );
    const origin = Symbol("copy");
    cloneDocumentInto(client.doc, target, origin);
    expect(origins).toEqual([origin]);
    expect(target.share.has("comments")).toBe(false);
    expect(yDocToJSON(target)).toEqual(yDocToJSON(client.doc));
    const { structs } = Y.decodeUpdate(Y.encodeStateAsUpdate(target));
    expect(structs.every((s) => s.id.client === target.clientID)).toBe(true);
    // An empty source writes nothing.
    cloneDocumentInto(new Y.Doc(), target, origin);
    expect(origins).toHaveLength(1);
  });

  it("names the same root as the model", () => {
    expect(COMMENTS_ROOT_NAME).toBe(COMMENTS_ROOT);
  });

  it("counts nothing in a damaged root", () => {
    const damaged = new Y.Doc();
    damaged.getText("comments").insert(0, "x");
    expect(countThreads(damaged)).toBe(0);
  });
});
