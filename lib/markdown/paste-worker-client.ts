/**
 * Runs the Markdown paste decision in `paste-worker.ts` (P2.12): a paste
 * waits at most {@link PASTE_WORKER_DEADLINE_MS} for it, then pastes plain
 * text. A worker that has answered before and misses the deadline is
 * terminated (it may be stuck on a pathological text), and the next paste
 * starts a new one. One still starting up (loading its chunk and schema)
 * is left to finish: ending it would leave every paste on a slow device
 * waiting for a worker that never gets warm.
 */

/** How long a paste waits for its Markdown. */
export const PASTE_WORKER_DEADLINE_MS = 150;

export type PasteWorkerRequest = { id: number; text: string };
/** The slice as JSON, `null` (plain text), or `main` (parse on the main thread). */
export type PasteWorkerReply = {
  id: number;
  result: Record<string, unknown> | null | "main";
};

export type PasteResult =
  | { kind: "slice"; json: Record<string, unknown> }
  | { kind: "main" }
  | { kind: "plain" };

type WorkerLike = Pick<
  Worker,
  "postMessage" | "terminate" | "addEventListener" | "removeEventListener"
>;

export type PasteConverter = {
  convert(text: string): Promise<PasteResult>;
  /**
   * Starts the worker ahead of the first paste (its chunk and schema);
   * resolves once it has answered once, with no deadline.
   */
  warm(): Promise<void>;
  dispose(): void;
};

export function createPasteConverter({
  createWorker,
  deadlineMs = PASTE_WORKER_DEADLINE_MS,
}: {
  createWorker: () => WorkerLike;
  deadlineMs?: number;
}): PasteConverter {
  let worker: WorkerLike | null = null;
  /** The current worker has answered at least once. */
  let warm = false;
  let nextId = 1;

  const kill = () => {
    worker?.terminate();
    worker = null;
    warm = false;
  };
  const ensure = (): WorkerLike | null => {
    if (worker) return worker;
    try {
      const created = createWorker();
      created.addEventListener("message", () => {
        if (worker === created) warm = true;
      });
      worker = created;
      return worker;
    } catch {
      return null;
    }
  };

  return {
    convert(text) {
      return new Promise<PasteResult>((resolve) => {
        const current = ensure();
        if (!current) {
          resolve({ kind: "plain" });
          return;
        }
        const id = nextId++;
        const done = (result: PasteResult) => {
          clearTimeout(timer);
          current.removeEventListener("message", onMessage as EventListener);
          current.removeEventListener("error", onError);
          resolve(result);
        };
        const onMessage = (event: MessageEvent<PasteWorkerReply>) => {
          if (event.data?.id !== id) return;
          const { result } = event.data;
          done(
            result === "main"
              ? { kind: "main" }
              : result
                ? { kind: "slice", json: result }
                : { kind: "plain" },
          );
        };
        const onError = () => {
          kill();
          done({ kind: "plain" });
        };
        const timer = setTimeout(() => {
          if (warm) kill();
          done({ kind: "plain" });
        }, deadlineMs);
        current.addEventListener("message", onMessage as EventListener);
        current.addEventListener("error", onError);
        current.postMessage({ id, text } satisfies PasteWorkerRequest);
      });
    },
    warm() {
      const current = ensure();
      if (!current) return Promise.resolve();
      const id = nextId++;
      return new Promise<void>((resolve) => {
        const onMessage = (event: MessageEvent<PasteWorkerReply>) => {
          if (event.data?.id !== id) return;
          current.removeEventListener("message", onMessage as EventListener);
          resolve();
        };
        current.addEventListener("message", onMessage as EventListener);
        current.postMessage({
          id,
          text: "**warm**",
        } satisfies PasteWorkerRequest);
      });
    },
    dispose: kill,
  };
}

/**
 * Where `scripts/build-workers.ts` puts `paste-worker.ts`. Built outside
 * Next.js on purpose: through `new URL(…, import.meta.url)` Turbopack
 * re-chunks the editor group around the modules the worker shares with
 * it (+117 KB gz of first load, measured).
 */
export const PASTE_WORKER_URL = "/workers/markdown-paste.js";

/** The app's converter, on the separately built worker. */
export function createAppPasteConverter(): PasteConverter {
  return createPasteConverter({
    createWorker: () => new Worker(PASTE_WORKER_URL, { type: "module" }),
  });
}
