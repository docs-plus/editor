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
/**
 * How long the first paste waits while the worker starts (it is fetched on
 * the first paste that looks like Markdown, then stays warm).
 */
export const PASTE_WORKER_COLD_DEADLINE_MS = 1_500;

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
  coldDeadlineMs = PASTE_WORKER_COLD_DEADLINE_MS,
}: {
  createWorker: () => WorkerLike;
  deadlineMs?: number;
  coldDeadlineMs?: number;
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
        // Ends only this paste's worker, and only a warm one: a worker
        // still starting is left to finish (on a slow device every paste
        // would otherwise kill it before it ever got warm).
        const wasWarm = warm;
        const timer = setTimeout(
          () => {
            if (warm && worker === current) kill();
            done({ kind: "plain" });
          },
          wasWarm ? deadlineMs : coldDeadlineMs,
        );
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
 * Where `scripts/build-workers.ts` put `paste-worker.ts`. Built outside
 * Next.js on purpose: through `new URL(…, import.meta.url)` Turbopack
 * re-chunks the editor group around the modules the worker shares with
 * it (+117 KB gz of first load, measured).
 */
export const PASTE_WORKER_URL = process.env.NEXT_PUBLIC_PASTE_WORKER_URL ?? "";

/**
 * The app's converter, on the separately built worker. Its file name
 * carries its content hash (`next.config.ts` reads it from the build's
 * manifest), so a deploy never serves a page another build's worker.
 */
export function createAppPasteConverter(): PasteConverter {
  return createPasteConverter({
    createWorker: () => {
      if (!PASTE_WORKER_URL) throw new Error("no paste worker in this build");
      return new Worker(PASTE_WORKER_URL, { type: "module" });
    },
  });
}
