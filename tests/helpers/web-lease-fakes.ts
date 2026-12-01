/**
 * Fakes for the web library's lease (W3): a Web Locks manager, a
 * BroadcastChannel hub and a page lifecycle, all in memory, so several
 * "tabs" can share them inside one `bun test` process.
 */
import type {
  ChannelFactory,
  ChannelLike,
  DocChannelMessage,
} from "@/lib/platform/web/library/doc-channel";
import type { PageLifecycle } from "@/lib/platform/web/library/web-doc-session";
import type { LocksLike } from "@/lib/platform/web/library/web-lease";

type Request = {
  callback: (lock: Lock | null) => unknown;
  resolve(value: unknown): void;
  reject(error: unknown): void;
  signal?: AbortSignal;
};

const abortError = () => new DOMException("aborted", "AbortError");

/**
 * The Web Locks semantics the lease relies on: exclusive locks granted in
 * queue order, `ifAvailable`, `steal` (the old holder's request rejects with
 * `AbortError`) and `signal` (aborts a request still waiting).
 */
export class FakeLocks implements LocksLike {
  private readonly holders = new Map<string, Request>();
  private readonly queues = new Map<string, Request[]>();

  /** Who holds `name` (for assertions): true when held. */
  isHeld(name: string): boolean {
    return this.holders.has(name);
  }

  request(
    name: string,
    optionsOrCallback: LockOptions | LockGrantedCallback<unknown>,
    maybeCallback?: LockGrantedCallback<unknown>,
  ): Promise<never> {
    const options =
      typeof optionsOrCallback === "function" ? {} : optionsOrCallback;
    const callback = (
      typeof optionsOrCallback === "function"
        ? optionsOrCallback
        : maybeCallback
    ) as (lock: Lock | null) => unknown;
    return new Promise<unknown>((resolve, reject) => {
      const request: Request = {
        callback,
        resolve,
        reject,
        signal: options.signal,
      };
      const queue = this.queues.get(name) ?? [];
      this.queues.set(name, queue);
      if (options.steal) {
        const holder = this.holders.get(name);
        if (holder) holder.reject(abortError());
        this.holders.delete(name);
        this.grant(name, request);
        return;
      }
      if (options.ifAvailable) {
        if (this.holders.has(name) || queue.length > 0) {
          Promise.resolve(callback(null)).then(resolve, reject);
          return;
        }
        this.grant(name, request);
        return;
      }
      if (options.signal?.aborted) {
        reject(abortError());
        return;
      }
      options.signal?.addEventListener("abort", () => {
        const index = queue.indexOf(request);
        if (index >= 0) {
          queue.splice(index, 1);
          reject(abortError());
        }
      });
      queue.push(request);
      this.next(name);
    }) as Promise<never>;
  }

  private next(name: string): void {
    if (this.holders.has(name)) return;
    const request = this.queues.get(name)?.shift();
    if (request) this.grant(name, request);
  }

  private grant(name: string, request: Request): void {
    this.holders.set(name, request);
    const lock = { name, mode: "exclusive" } as Lock;
    Promise.resolve()
      .then(() => request.callback(lock))
      .then(
        (value) => {
          request.resolve(value);
          this.done(name, request);
        },
        (error) => {
          request.reject(error);
          this.done(name, request);
        },
      );
  }

  private done(name: string, request: Request): void {
    if (this.holders.get(name) !== request) return;
    this.holders.delete(name);
    this.next(name);
  }

  /** A tab crashed: its locks go, and the next in line is granted. */
  crash(name: string): void {
    this.holders.delete(name);
    this.next(name);
  }
}

/** BroadcastChannels in one process: a post reaches every other instance. */
export class FakeChannelHub {
  private readonly members = new Map<string, Set<ChannelLike>>();
  /** Every message posted, in order (for assertions). */
  readonly posted: DocChannelMessage[] = [];

  factory: ChannelFactory = (name) => {
    const set = this.members.get(name) ?? new Set<ChannelLike>();
    this.members.set(name, set);
    const channel: ChannelLike = {
      onmessage: null,
      postMessage: (message) => {
        this.posted.push(message);
        // Structured clone keeps bytes as bytes; asynchronous, as browsers.
        for (const other of set) {
          if (other === channel) continue;
          queueMicrotask(() => other.onmessage?.({ data: message }));
        }
      },
      close: () => {
        set.delete(channel);
      },
    };
    set.add(channel);
    return channel;
  };
}

/** A page whose visibility, `pagehide` and `pageshow` the test drives. */
export class FakeLifecycle implements PageLifecycle {
  visible = true;
  private readonly visibility = new Set<(visible: boolean) => void>();
  private readonly hides = new Set<() => void>();
  private readonly shows = new Set<(persisted: boolean) => void>();

  isVisible(): boolean {
    return this.visible;
  }
  onVisibility(listener: (visible: boolean) => void): () => void {
    this.visibility.add(listener);
    return () => this.visibility.delete(listener);
  }
  onPageHide(listener: () => void): () => void {
    this.hides.add(listener);
    return () => this.hides.delete(listener);
  }
  onPageShow(listener: (persisted: boolean) => void): () => void {
    this.shows.add(listener);
    return () => this.shows.delete(listener);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    for (const listener of this.visibility) listener(visible);
  }
  pageHide(): void {
    for (const listener of this.hides) listener();
  }
  pageShow(persisted: boolean): void {
    for (const listener of this.shows) listener(persisted);
  }
}
