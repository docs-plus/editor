/**
 * Main's side of the backup thread: started on first use, one request at a
 * time, each with a deadline. A request past it, `stop()` (cancel, quit) or
 * a crash terminates the thread and rejects what was waiting; the next
 * request starts a fresh one. `idleMs` after the last answer the thread
 * exits, so it holds no memory between passes.
 */
import { Worker } from "node:worker_threads";

import type {
  BackupWorkerFailure,
  BackupWorkerReply,
  BackupWorkerRequest,
  InspectedBackup,
  RenderedMarkdown,
} from "../../backup-thread/protocol";

/** One document's Markdown; the import worker's deadline is 20 s too. */
export const RENDER_TIMEOUT_MS = 20_000;
const IDLE_MS = 30_000;

export class BackupWorkerError extends Error {
  constructor(
    readonly code: "timeout" | "stopped" | "crashed" | BackupWorkerFailure,
  ) {
    super(code);
  }
}

type Waiting = {
  resolve: (reply: BackupWorkerReply & { ok: true }) => void;
  reject: (error: BackupWorkerError) => void;
  timer: ReturnType<typeof setTimeout>;
};

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

export class BackupWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly waiting = new Map<number, Waiting>();
  private queue: Promise<unknown> = Promise.resolve();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped by `stop()`: requests queued before it are refused too. */
  private epoch = 0;

  constructor(
    private readonly path: string,
    private readonly options: { timeoutMs?: number; idleMs?: number } = {},
  ) {}

  /**
   * Markdown with front matter for a document's state (null when the
   * schema can't read it) and the images it references. The state is
   * copied: the caller still writes it to the `.tinydoc`.
   */
  async render(input: {
    state: Uint8Array;
    tags: readonly string[];
    createdAt: number;
    modifiedAt: number;
  }): Promise<RenderedMarkdown> {
    const reply = await this.request({ op: "render", ...input });
    if (!("rendered" in reply)) throw new BackupWorkerError("crashed");
    return reply.rendered;
  }

  /**
   * A backup file's contents (Restore from backup…), converted as an import
   * is; main never parses it. The bytes are transferred: the caller must
   * not use them afterwards.
   */
  async inspect(name: string, bytes: Uint8Array): Promise<InspectedBackup> {
    const reply = await this.request({ op: "inspect", name, bytes });
    if (!("inspected" in reply)) throw new BackupWorkerError("crashed");
    return reply.inspected;
  }

  /** Terminates the thread; anything waiting rejects with `stopped`. */
  stop(): void {
    this.epoch += 1;
    this.kill("stopped");
  }

  private request(
    message: DistributiveOmit<BackupWorkerRequest, "id">,
  ): Promise<BackupWorkerReply & { ok: true }> {
    const epoch = this.epoch;
    const run = () =>
      epoch === this.epoch
        ? this.send(message)
        : Promise.reject(new BackupWorkerError("stopped"));
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private send(
    message: DistributiveOmit<BackupWorkerRequest, "id">,
  ): Promise<BackupWorkerReply & { ok: true }> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    const worker = this.ensure();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.kill("timeout"),
        this.options.timeoutMs ?? RENDER_TIMEOUT_MS,
      );
      this.waiting.set(id, { resolve, reject, timer });
      // A render's state is copied (the mirror still writes it to the
      // `.tinydoc`); an inspect's file bytes are the caller's to give.
      const transfer =
        message.op === "inspect" &&
        message.bytes.byteOffset === 0 &&
        message.bytes.byteLength === message.bytes.buffer.byteLength
          ? [message.bytes.buffer as ArrayBuffer]
          : [];
      worker.postMessage({ ...message, id }, transfer);
    });
  }

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(this.path);
    worker.on("message", (reply: BackupWorkerReply) => {
      const waiting = this.waiting.get(reply.id);
      if (!waiting) return;
      this.waiting.delete(reply.id);
      clearTimeout(waiting.timer);
      if (reply.ok) waiting.resolve(reply);
      else waiting.reject(new BackupWorkerError(reply.code));
      if (this.waiting.size === 0) this.scheduleIdle();
    });
    worker.on("error", () => this.kill("crashed"));
    worker.on("exit", () => {
      if (this.worker === worker) this.kill("crashed");
    });
    this.worker = worker;
    return worker;
  }

  private scheduleIdle(): void {
    this.idleTimer = setTimeout(() => {
      if (this.waiting.size === 0) this.kill("stopped");
    }, this.options.idleMs ?? IDLE_MS);
    this.idleTimer.unref?.();
  }

  private kill(code: "timeout" | "stopped" | "crashed"): void {
    const worker = this.worker;
    this.worker = null;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    for (const [id, waiting] of this.waiting) {
      clearTimeout(waiting.timer);
      waiting.reject(new BackupWorkerError(code));
      this.waiting.delete(id);
    }
    if (worker) void worker.terminate().catch(() => undefined);
  }
}
