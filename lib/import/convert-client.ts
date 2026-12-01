/**
 * Runs `convertImportFile` in `convert-worker.ts` (onboarding design §4.6:
 * "a stuck file can be killed"). One worker converts one file at a time;
 * a file it hasn't answered after {@link CONVERT_TIMEOUT_MS} terminates it
 * and fails as `too_slow`, and the next file gets a new worker. A worker
 * that can't start, or that crashes, fails the file as `unreadable`: the
 * bytes never fall back to the renderer thread.
 */
import type { JSONContent } from "@tiptap/core";

import type { DraftResult } from "@/lib/import/convert-document";
import type { EncodeResult } from "@/lib/import/encode-draft";
import type { ConvertResult, ImportFailure } from "@/lib/import/single-file";

/** The onboarding design's per-file limit (§4.6, §4.7). */
export const CONVERT_TIMEOUT_MS = 20_000;

export type ConvertWorkerRequest =
  | {
      id: number;
      name: string;
      bytes: Uint8Array;
      /** `file`: a finished state (`convertImportFile`); `draft`: the engine's draft. */
      mode?: "file" | "draft";
    }
  /** The engine's last step: finished JSON to a document state. */
  | { id: number; mode: "encode"; json: JSONContent; title: string };
export type ConvertWorkerReply =
  | { id: number; result: ConvertResult }
  | { id: number; draft: DraftResult }
  | { id: number; encoded: EncodeResult };

export type ConvertFailure = ImportFailure | "too_slow" | "unreadable";
export type WorkerConvertResult =
  | Extract<ConvertResult, { ok: true }>
  | { ok: false; failure: ConvertFailure };
export type WorkerDraftResult =
  | Extract<DraftResult, { ok: true }>
  | { ok: false; failure: ConvertFailure };
export type WorkerEncodeResult =
  | Extract<EncodeResult, { ok: true }>
  | { ok: false; failure: "corrupt" | "too_large" | "too_slow" | "unreadable" };

type WorkerLike = Pick<
  Worker,
  "postMessage" | "terminate" | "addEventListener" | "removeEventListener"
>;

export type Converter = {
  /** Takes ownership of `bytes`: they are transferred to the worker. */
  convert(name: string, bytes: Uint8Array): Promise<WorkerConvertResult>;
  /**
   * The import engine's draft (IM1): JSON the renderer finishes. Takes
   * ownership of `bytes` like `convert`.
   */
  convertDocument(name: string, bytes: Uint8Array): Promise<WorkerDraftResult>;
  /** The engine's last step in the worker: finished JSON to a state. */
  encodeDocument(json: JSONContent, title: string): Promise<WorkerEncodeResult>;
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

  const run = <R>(
    send: (worker: WorkerLike, id: number) => void,
  ): Promise<R | { ok: false; failure: "too_slow" | "unreadable" }> =>
    new Promise((resolve) => {
      try {
        worker ??= createWorker();
      } catch {
        resolve({ ok: false, failure: "unreadable" });
        return;
      }
      const current = worker;
      const id = nextId++;
      type Out = R | { ok: false; failure: "too_slow" | "unreadable" };
      const done = (result: Out) => {
        clearTimeout(timer);
        current.removeEventListener("message", onMessage as EventListener);
        current.removeEventListener("error", onError);
        resolve(result);
      };
      const onMessage = (event: MessageEvent<ConvertWorkerReply>) => {
        const reply = event.data;
        if (reply?.id !== id) return;
        done(
          ("draft" in reply
            ? reply.draft
            : "encoded" in reply
              ? reply.encoded
              : reply.result) as Out,
        );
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
      send(current, id);
    });

  /**
   * The bytes move to the worker (transferred, not copied): the caller
   * hands them over and must not read them again. A view into a larger
   * buffer is cut out first, so only the file itself moves.
   */
  const sendFile =
    (name: string, bytes: Uint8Array, mode: "file" | "draft") =>
    (target: WorkerLike, id: number) => {
      const whole =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? bytes
          : bytes.slice();
      target.postMessage(
        { id, name, bytes: whole, mode } satisfies ConvertWorkerRequest,
        [whole.buffer as ArrayBuffer],
      );
    };

  const enqueue = <R>(task: () => Promise<R>): Promise<R> => {
    const result = queue.then(task);
    queue = result.catch(() => undefined);
    return result;
  };

  return {
    convert: (name, bytes) =>
      enqueue(() => run<WorkerConvertResult>(sendFile(name, bytes, "file"))),
    convertDocument: (name, bytes) =>
      enqueue(() => run<WorkerDraftResult>(sendFile(name, bytes, "draft"))),
    encodeDocument: (json, title) =>
      enqueue(() =>
        run<WorkerEncodeResult>((target, id) =>
          target.postMessage({
            id,
            mode: "encode",
            json,
            title,
          } satisfies ConvertWorkerRequest),
        ),
      ),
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
