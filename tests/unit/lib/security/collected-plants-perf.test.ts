/**
 * #421 review: the guard's record of clocks written as collected must stay
 * cheap however many runs an attacker writes. A linear scan per run (and
 * per anchored item) made a 540 KB frame take ten seconds on one Hocus
 * process, stalling every document.
 */
import { describe, expect, it, spyOn } from "bun:test";

import * as Y from "yjs";

import { DocumentGuard } from "@/lib/security/hocus-document-guard";
import {
  FUZZ_DOCUMENT,
  fuzzBase,
  syncFrame,
} from "@/tests/helpers/pending-overlap-fuzz";
import { encodeUpdate, type Struct } from "@/tests/helpers/raw-yjs-update";
import { budget } from "@/tests/helpers/time-budget";

const WRITER = 7777;
const RUNS = 60_000;

/** The guard in front of a fresh server document; `send` times one frame. */
async function guarded() {
  const server = new Y.Doc();
  Y.applyUpdate(server, fuzzBase());
  const guard = new DocumentGuard({
    maxDocumentBytes: () => 1e9,
    maxAwarenessStateBytes: 4096,
  });
  await guard.afterLoadDocument({
    document: server,
    documentName: FUZZ_DOCUMENT,
  } as never);
  const send = async (update: Uint8Array) => {
    await guard.beforeHandleMessage({
      documentName: FUZZ_DOCUMENT,
      update: syncFrame(FUZZ_DOCUMENT, update),
      requestHeaders: new Headers(),
      document: server,
      connection: { sendStateless() {} },
    } as never);
    Y.applyUpdate(server, update, "connection");
  };
  return { send };
}

/** `RUNS` collected runs apart, each followed by an item anchored on it. */
function manyRuns(): Uint8Array {
  const structs: Struct[] = [];
  for (let run = 0; run < RUNS; run++)
    structs.push(
      { kind: "gc", len: 1 },
      {
        kind: "item",
        origin: { client: WRITER, clock: 2 * run },
        content: { k: "string", s: "a" },
      },
    );
  return encodeUpdate([{ client: WRITER, clock: 0, structs }]);
}

/** `RUNS` items, each anchored on the writer's own collected clocks. */
function anchoredOnRuns(): Uint8Array {
  const structs: Struct[] = [];
  for (let item = 0; item < RUNS; item++)
    structs.push({
      kind: "item",
      origin: { client: WRITER, clock: 1 },
      rightOrigin: { client: WRITER, clock: 1 },
      content: { k: "string", s: "b" },
    });
  return encodeUpdate([{ client: WRITER, clock: 2 * RUNS, structs }]);
}

describe("collected runs stay cheap (#421 review)", () => {
  it(`${RUNS} runs, then ${RUNS} items anchored next to them`, async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const setup = manyRuns();
      const attack = anchoredOnRuns();
      const timed = async (frame: Uint8Array) => {
        const { send } = await guarded();
        let started = performance.now();
        await send(setup);
        const recorded = performance.now() - started;
        started = performance.now();
        await send(frame).catch(() => {});
        return { recorded, checked: performance.now() - started };
      };
      // Measured on a developer machine: about 100 ms and 30 ms; the
      // quadratic record took 2.5 s and 10 s. Best of three, as
      // `fastestOf` does, so a pause can't fail it.
      const limit = budget(1_000);
      let best = await timed(attack);
      for (
        let attempt = 1;
        attempt < 3 && Math.max(best.recorded, best.checked) >= limit;
        attempt++
      ) {
        const next = await timed(attack);
        best = {
          recorded: Math.min(best.recorded, next.recorded),
          checked: Math.min(best.checked, next.checked),
        };
      }
      expect(best.recorded).toBeLessThan(limit);
      expect(best.checked).toBeLessThan(limit);
    } finally {
      warn.mockRestore();
    }
  }, 120_000);
});
