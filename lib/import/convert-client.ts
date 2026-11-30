/**
 * Runs `convertImportFile` in `convert-worker.ts` (onboarding design §4.6:
 * "a stuck file can be killed"). One worker converts one file at a time;
 * a file it hasn't answered after {@link CONVERT_TIMEOUT_MS} terminates it
 * and fails as `too_slow`, and the next file gets a new worker. A worker
 * that can't start, or that crashes, fails the file as `unreadable`: the
 * bytes never fall back to the renderer thread.
 */
import type { ConvertResult, ImportFailure } from "@/lib/import/single-file";

/** The onboarding design's per-file limit (§4.6, §4.7). */
export const CONVERT_TIMEOUT_MS = 20_000;

export type ConvertWorkerRequest = {
  id: number;
  name: string;
  bytes: Uint8Array;
};
export type ConvertWorkerReply = { id: number; result: ConvertResult };

export type ConvertFailure = ImportFailure | "too_slow" | "unreadable";
export type WorkerConvertResult =
  | Extract<ConvertResult, { ok: true }>
  | { ok: false; failure: ConvertFailure };

type WorkerLike = Pick<
  Worker,
  "postMessage" | "terminate" | "addEventListener" | "removeEventListener"
>;

export type Converter = {
  /** Takes ownership of `bytes`: they are transferred to the worker. */
  convert(name: string, bytes: Uint8Array): Promise<WorkerConvertResult>;
  /** Ends the worker (the window closed, or after a batch). */
  dispose(): void;
};

export function createConverter({
  createWorker,
  timeoutMs = CONVERT_TIMEOUT_MS,
}: {
  createWorker: () => WorkerLike;
  timeoutMs?: number;
}): Converter {
  let worker: WorkerLike | null = null;
  let nextId = 1;
  let queue: Promise<unknown> = Promise.resolve();

  const kill = () => {
    worker?.terminate();
    worker = null;
  };

  const run = (name: string, bytes: Uint8Array) =>
    new Promise<WorkerConvertResult>((resolve) => {
      try {
        worker ??= createWorker();
      } catch {
        resolve({ ok: false, failure: "unreadable" });
        return;
      }
      const current = worker;
      const id = nextId++;
      const done = (result: WorkerConvertResult) => {
        clearTimeout(timer);
        current.removeEventListener("message", onMessage as EventListener);
        current.removeEventListener("error", onError);
        resolve(result);
      };
      const onMessage = (event: MessageEvent<ConvertWorkerReply>) => {
        if (event.data?.id === id) done(event.data.result);
      };
      const onError = () => {
        kill();
        done({ ok: false, failure: "unreadable" });
      };
      const timer = setTimeout(() => {
        kill();
        done({ ok: false, failure: "too_slow" });
      }, timeoutMs);
      current.addEventListener("message", onMessage as EventListener);
      current.addEventListener("error", onError);
      // The bytes move to the worker (transferred, not copied): the caller
      // hands them over and must not read them again. A view into a larger
      // buffer is cut out first, so only the file itself moves.
      const whole =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? bytes
          : bytes.slice();
      current.postMessage(
        { id, name, bytes: whole } satisfies ConvertWorkerRequest,
        [whole.buffer as ArrayBuffer],
      );
    });

  return {
    convert(name, bytes) {
      const result = queue.then(() => run(name, bytes));
      queue = result.catch(() => undefined);
      return result;
    },
    dispose: kill,
  };
}

/** The app's converter: a module worker beside this file. */
export function createImportConverter(): Converter {
  return createConverter({
    createWorker: () =>
      new Worker(new URL("./convert-worker.ts", import.meta.url), {
        type: "module",
      }),
  });
}
