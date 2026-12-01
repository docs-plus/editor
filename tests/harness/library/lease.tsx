/**
 * The writer-lease harness page (web library §4, §10 "Multiple tabs", W3):
 * one library document on the real `IdbDocStore`, Web Locks and
 * BroadcastChannel, shown as a plain textarea under the shared
 * `LeaseBanner`. Two pages in one Playwright context are two tabs.
 *
 * Query: `doc=<id>` (default `lease-doc`), `theme=dark`. `window.__lease` exposes the
 * test hooks: block this tab's IndexedDB writes, ignore handoff requests,
 * read what storage holds.
 */
import "./harness.css";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createRoot } from "react-dom/client";
import * as Y from "yjs";

import { LeaseBanner } from "@/components/library/lease-banner";
import type { DocStore } from "@/lib/platform/doc-store";
import { IdbDocStore } from "@/lib/platform/web/library/idb-doc-store";
import { openLibraryDb } from "@/lib/platform/web/library/library-db";
import { createLibraryDoc } from "@/lib/platform/web/library/library-docs";
import {
  createWebDocSession,
  type WebDocSessionTestHooks,
} from "@/lib/platform/web/library/web-doc-session";

const params = new URLSearchParams(location.search);
const docId = params.get("doc") ?? "lease-doc";
document.documentElement.classList.toggle(
  "dark",
  params.get("theme") === "dark",
);

const library = openLibraryDb();
// Two tabs may race to create it: the loser's `add` fails, which is fine.
const created = library
  .then((db) => createLibraryDoc(db, { id: docId }))
  .catch(() => undefined);

const inner = new IdbDocStore({ library });
let gate: Promise<void> | null = null;
let openGate: () => void = () => {};
const store: DocStore = {
  load: async (id) => {
    await created;
    return inner.load(id);
  },
  append: async (id, record) => {
    if (gate) await gate;
    return inner.append(id, record);
  },
  compact: (id, state, upTo) => inner.compact(id, state, upTo),
  close: (id) => inner.close(id),
  flush: () => inner.flush(),
};

const hooks: WebDocSessionTestHooks = {};
const session = createWebDocSession({ store, testHooks: hooks });
const handle = session.open(docId);
const ytext = handle.doc.getText("t");

/** What storage holds now, read through a second connection. */
async function stored(): Promise<string> {
  const reader = new IdbDocStore({ library: openLibraryDb() });
  const loaded = await reader.load(docId);
  await reader.close(docId);
  const doc = new Y.Doc();
  if (loaded.snapshot) Y.applyUpdate(doc, loaded.snapshot);
  for (const update of loaded.updates) Y.applyUpdate(doc, update);
  return doc.getText("t").toString();
}

declare global {
  interface Window {
    __lease?: {
      text(): string;
      role(): string | undefined;
      notice(): string | null | undefined;
      readOnly(): string | null;
      blockWrites(): void;
      unblockWrites(): void;
      ignoreHandoff(value: boolean): void;
      flush(): Promise<void>;
      /** Compacts now when this tab writes the document (the soak). */
      compact(): Promise<void>;
      stored(): Promise<string>;
    };
  }
}

window.__lease = {
  text: () => ytext.toString(),
  role: () => session.lease(docId)?.getState().role,
  notice: () => session.lease(docId)?.getState().notice,
  readOnly: () => handle.getState().readOnlyReason,
  blockWrites() {
    gate = new Promise((resolve) => {
      openGate = resolve;
    });
  },
  unblockWrites() {
    gate = null;
    openGate();
  },
  ignoreHandoff(value) {
    hooks.ignoreHandoff = value;
  },
  flush: () => handle.flush(),
  compact: () => session.compactNow(docId),
  stored,
};

/** Applies a textarea edit to the Y.Text as one splice. */
function splice(before: string, after: string): void {
  let start = 0;
  while (start < before.length && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++;
  handle.doc.transact(() => {
    const removed = before.length - start - end;
    if (removed > 0) ytext.delete(start, removed);
    const inserted = after.slice(start, after.length - end);
    if (inserted) ytext.insert(start, inserted);
  });
}

function LeasePage() {
  const state = useSyncExternalStore(handle.subscribe, handle.getState);
  const lease = useMemo(
    () => (state.ready ? session.lease(docId) : null),
    [state.ready],
  );
  const [value, setValue] = useState(() => ytext.toString());
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const sync = () => setValue(ytext.toString());
    ytext.observe(sync);
    sync();
    return () => ytext.unobserve(sync);
  }, []);

  const readOnly = state.readOnlyReason !== null || !state.ready;
  return (
    <main className="h-lease">
      <h1>Lease harness</h1>
      <LeaseBanner lease={lease} onEditingHere={() => area.current?.focus()} />
      <textarea
        ref={area}
        aria-label="Document"
        data-testid="doc"
        aria-readonly={readOnly}
        readOnly={readOnly}
        value={value}
        onChange={(event) => {
          // WriteGate's job in the editor: a read-only tab makes no update.
          if (readOnly) return;
          splice(ytext.toString(), event.target.value);
        }}
      />
    </main>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<LeasePage />);
