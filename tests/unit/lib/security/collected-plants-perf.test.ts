/**
 * #421 review: checking writes over collected clocks must stay cheap
 * however many runs an attacker writes. An earlier record of them, scanned
 * per run and per anchored item, made a 540 KB frame take ten seconds on
 * one Hocus process, stalling every document. Every check is now a binary
 * search; so are the guard's own runs, which the sync step 2 looks up per
 * collected struct.
 */
import { describe, expect, it, spyOn } from "bun:test";

import * as Y from "yjs";

import {
  MAX_GUARD_RUNS,
  markGuardCollected,
} from "@/lib/security/collected-plants";
import { DocumentGuard } from "@/lib/security/hocus-document-guard";
import { encodeStateWithoutPending } from "@/lib/security/sync-step2-pending";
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
  return { server, send };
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
        const { server, send } = await guarded();
        // The guard's record at its cap, under the writer's id.
        for (let run = 0; run < MAX_GUARD_RUNS; run++)
          markGuardCollected(server, WRITER, 4 * run + 1, 4 * run + 2);
        let started = performance.now();
        await send(setup);
        const recorded = performance.now() - started;
        started = performance.now();
        await send(frame).catch(() => {});
        const checked = performance.now() - started;
        started = performance.now();
        encodeStateWithoutPending(server, Y.encodeStateVector(server));
        return { recorded, checked, answered: performance.now() - started };
      };
      // Measured on a developer machine: about 90 ms, 45 ms and 0.2 ms; the
      // quadratic record took 2.5 s and 10 s. Best of three, as
      // `fastestOf` does, so a pause can't fail it.
      const limit = budget(1_000);
      const worst = (times: Record<string, number>) =>
        Math.max(...Object.values(times));
      let best = await timed(attack);
      for (let attempt = 1; attempt < 3 && worst(best) >= limit; attempt++) {
        const next = await timed(attack);
        best = {
          recorded: Math.min(best.recorded, next.recorded),
          checked: Math.min(best.checked, next.checked),
          answered: Math.min(best.answered, next.answered),
        };
      }
      console.info("[bench] collected runs:", best);
      expect(best.recorded).toBeLessThan(limit);
      expect(best.checked).toBeLessThan(limit);
      expect(best.answered).toBeLessThan(limit);
    } finally {
      warn.mockRestore();
    }
  }, 120_000);
});
