/**
 * The paste worker client (P2.12): an answer within the deadline is used,
 * a late or failed one pastes plain text and the stuck worker is ended.
 */
import { describe, expect, it } from "bun:test";

import { createPasteConverter } from "@/lib/markdown/paste-worker-client";

type Listener = (event: { data: unknown }) => void;

function fakeWorker(reply: (text: string, id: number) => unknown | undefined) {
  const listeners = new Map<string, Set<Listener>>();
  let terminated = 0;
  return {
    terminated: () => terminated,
    worker: {
      addEventListener(type: string, listener: Listener) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(listener);
      },
      removeEventListener(type: string, listener: Listener) {
        listeners.get(type)?.delete(listener);
      },
      postMessage({ id, text }: { id: number; text: string }) {
        const result = reply(text, id);
        if (result === undefined) return;
        queueMicrotask(() => {
          for (const listener of listeners.get("message") ?? [])
            listener({ data: { id, result } });
        });
      },
      terminate() {
        terminated++;
      },
    },
  };
}

describe("createPasteConverter", () => {
  it("uses an answer within the deadline", async () => {
    const fake = fakeWorker(() => ({ content: [] }));
    const converter = createPasteConverter({
      createWorker: () => fake.worker as never,
    });
    expect(await converter.convert("**a**")).toEqual({
      kind: "slice",
      json: { content: [] },
    });
    expect(
      await createPasteConverter({
        createWorker: () => fakeWorker(() => "main").worker as never,
      }).convert("<u>a</u>"),
    ).toEqual({ kind: "main" });
    expect(
      await createPasteConverter({
        createWorker: () => fakeWorker(() => null).worker as never,
      }).convert("a"),
    ).toEqual({ kind: "plain" });
  });

  it("pastes plain text past the deadline and ends a warm worker", async () => {
    // Answers the warm-up, then never again.
    let answered = false;
    const fake = fakeWorker(() => {
      if (answered) return undefined;
      answered = true;
      return null;
    });
    const converter = createPasteConverter({
      createWorker: () => fake.worker as never,
      deadlineMs: 20,
    });
    await converter.warm();
    expect(await converter.convert("**a**")).toEqual({ kind: "plain" });
    expect(fake.terminated()).toBe(1);
  });

  it("leaves a worker that is still starting up running, and waits longer for it", async () => {
    const fake = fakeWorker(() => undefined);
    const converter = createPasteConverter({
      createWorker: () => fake.worker as never,
      deadlineMs: 5,
      coldDeadlineMs: 60,
    });
    const started = Date.now();
    expect(await converter.convert("**a**")).toEqual({ kind: "plain" });
    // The cold deadline, not the warm one.
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
    expect(await converter.convert("**b**")).toEqual({ kind: "plain" });
    expect(fake.terminated()).toBe(0);
  });

  it("pastes plain text when no worker can start", async () => {
    const converter = createPasteConverter({
      createWorker: () => {
        throw new Error("no workers");
      },
    });
    expect(await converter.convert("**a**")).toEqual({ kind: "plain" });
  });

  it("parses in the real worker with the headless schema", async () => {
    const converter = createPasteConverter({
      createWorker: () =>
        new Worker(
          new URL("../../../lib/markdown/paste-worker.ts", import.meta.url),
          { type: "module" },
        ),
      deadlineMs: 10_000,
    });
    try {
      const result = await converter.convert("## Hi\n\n- **a**");
      expect(result.kind).toBe("slice");
      expect(JSON.stringify(result)).toContain('"bulletList"');
      // Inline HTML needs the main thread's DOMParser.
      expect(await converter.convert("a <sup>b</sup> **c**")).toEqual({
        kind: "main",
      });
    } finally {
      converter.dispose();
    }
  }, 30_000);
});
