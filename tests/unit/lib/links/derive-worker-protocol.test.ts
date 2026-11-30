import { describe, expect, it } from "bun:test";

import * as Y from "yjs";

import type { DerivedRows } from "@/lib/headless/derive";
import { DOCUMENT_FRAGMENT } from "@/lib/headless/headless-schema";
import type { DeriveEvent, DeriveJob } from "@/lib/links/derive-queue";
import {
  attachDeriveWorker,
  type DeriveStorage,
  type Endpoint,
  type FromDeriveWorker,
  serveDeriveQueue,
  type ToDeriveWorker,
} from "@/lib/links/derive-worker-protocol";

/**
 * The derive worker's messages (LK4a), over a real `MessageChannel`: the
 * worker side runs the queue with the real headless deriver; the host
 * side forwards its storage calls.
 */
function titled(title: string): Uint8Array {
  const ydoc = new Y.Doc();
  const heading = new Y.XmlElement("heading");
  heading.setAttribute("level", 1 as unknown as string);
  heading.insert(0, [new Y.XmlText(title)]);
  ydoc.getXmlFragment(DOCUMENT_FRAGMENT).insert(0, [heading]);
  return Y.encodeStateAsUpdate(ydoc);
}

function channel() {
  const { port1, port2 } = new MessageChannel();
  port1.start();
  port2.start();
  return {
    host: port1 as unknown as Endpoint<FromDeriveWorker, ToDeriveWorker>,
    worker: port2 as unknown as Endpoint<ToDeriveWorker, FromDeriveWorker>,
    close() {
      port1.close();
      port2.close();
    },
  };
}

function until(check: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = () => {
      if (check()) resolve();
      else if (Date.now() - started > 5000) reject(new Error("timed out"));
      else setTimeout(poll, 5);
    };
    poll();
  });
}

describe("derive worker protocol", () => {
  it("derives every job the host hands out and writes the rows back", async () => {
    const jobs: DeriveJob[] = [
      { docId: "a", atSeq: 3, snapshot: titled("Alpha"), updates: [] },
      { docId: "b", atSeq: 7, snapshot: null, updates: [titled("Beta")] },
    ];
    const puts: { docId: string; atSeq: number; rows: DerivedRows }[] = [];
    const skips: string[][] = [];
    const storage: DeriveStorage = {
      async nextDerive(skip) {
        skips.push([...skip]);
        return jobs.shift() ?? null;
      },
      async putDerived(docId, atSeq, rows) {
        puts.push({ docId, atSeq, rows });
        return "ok";
      },
    };
    const events: DeriveEvent[] = [];
    const { host, worker, close } = channel();
    serveDeriveQueue(worker);
    attachDeriveWorker(host, storage, {
      focused: false,
      onEvent: (event) => events.push(event),
    });
    try {
      await until(() => events.length === 2 && skips.length === 3);
      expect(
        puts.map(({ docId, atSeq, rows }) => [docId, atSeq, rows.title]),
      ).toEqual([
        ["a", 3, "Alpha"],
        ["b", 7, "Beta"],
      ]);
      expect(events.map((event) => event.type)).toEqual(["ok", "ok"]);
    } finally {
      close();
    }
  });

  it("carries a storage refusal back as the document's failure", async () => {
    let handed = false;
    const storage: DeriveStorage = {
      async nextDerive(skip) {
        if (skip.includes("a") || handed) return null;
        handed = true;
        return { docId: "a", atSeq: 1, snapshot: titled("A"), updates: [] };
      },
      async putDerived() {
        throw new Error("too many links");
      },
    };
    const events: DeriveEvent[] = [];
    const { host, worker, close } = channel();
    serveDeriveQueue(worker);
    attachDeriveWorker(host, storage, {
      focused: false,
      onEvent: (event) => events.push(event),
    });
    try {
      await until(() => events.length === 1);
      expect(events[0]).toEqual({
        type: "failed",
        docId: "a",
        reason: "Error: too many links",
      });
    } finally {
      close();
    }
  });

  it("wakes the queue when the host says something changed", async () => {
    const jobs: DeriveJob[] = [];
    const puts: string[] = [];
    let looks = 0;
    const storage: DeriveStorage = {
      async nextDerive() {
        looks += 1;
        return jobs.shift() ?? null;
      },
      async putDerived(docId) {
        puts.push(docId);
        return "ok";
      },
    };
    const { host, worker, close } = channel();
    serveDeriveQueue(worker);
    const handle = attachDeriveWorker(host, storage, { focused: false });
    try {
      await until(() => looks === 1);
      jobs.push({
        docId: "late",
        atSeq: 1,
        snapshot: titled("L"),
        updates: [],
      });
      handle.wake();
      await until(() => puts.length === 1);
      expect(puts).toEqual(["late"]);
    } finally {
      close();
    }
  });
});
