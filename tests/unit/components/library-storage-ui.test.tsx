/**
 * The web library's storage UI (W6): the Delete my library dialog (2 s
 * delay, waiting on other tabs, failure), the storage card's variants and
 * Keep my documents, the storage-health hook (marker, saving failures)
 * and the library-deleted banner.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";

import {
  DELETE_FAILED_TEXT,
  DELETE_WAITS_FOR_EXPORT_TEXT,
  DeleteLibraryDialog,
  type DeleteLibraryResult,
} from "@/components/library/delete-library-dialog";
import { LibraryProblem } from "@/components/library-web/library-problem";
import { StorageCard } from "@/components/library-web/storage-card";
import {
  type StorageHealth,
  useStorageHealth,
} from "@/components/library-web/storage-health-ui";
import { DocStoreError } from "@/lib/platform/doc-store";
import { EVICTION_MARKER_KEY } from "@/lib/platform/web/library/eviction";
import { DELETE_ELSEWHERE_COPY } from "@/lib/platform/web/library/storage-states";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: { root: Root; container: HTMLElement }[] = [];
const realAgent = navigator.userAgent;
const realStorage = navigator.storage;

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
  document.body.innerHTML = "";
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    get: () => realAgent,
  });
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    get: () => realStorage,
  });
  localStorage.clear();
});

function render(element: React.ReactElement): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  act(() => root.render(element));
  return container;
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label,
  );
  if (!found) throw new Error(`no button ${label}`);
  return found as HTMLButtonElement;
}

function stubBrowser(userAgent: string, storage: Partial<StorageManager>) {
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    get: () => userAgent,
  });
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    get: () => storage,
  });
}

const CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";

describe("Delete my library dialog", () => {
  it("keeps Delete everything disabled for 2 seconds, then deletes", async () => {
    let calls = 0;
    render(
      <DeleteLibraryDialog
        open
        onOpenChange={() => {}}
        documentCount={120}
        onDelete={async () => {
          calls += 1;
          return "deleted";
        }}
      />,
    );
    expect(document.body.textContent).toContain(
      "Delete all 120 documents stored in this browser?",
    );
    expect(button("Delete everything").disabled).toBe(true);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2050));
    });
    expect(button("Delete everything").disabled).toBe(false);
    await act(async () => button("Delete everything").click());
    expect(calls).toBe(1);
  });

  it("says when other tabs hold the library, and when the delete failed", async () => {
    let finish: (result: DeleteLibraryResult) => void = () => {};
    render(
      <DeleteLibraryDialog
        open
        onOpenChange={() => {}}
        documentCount={3}
        onDelete={(onBlocked) =>
          new Promise((resolve) => {
            onBlocked();
            finish = resolve;
          })
        }
      />,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2050));
    });
    await act(async () => button("Delete everything").click());
    expect(document.body.textContent).toContain(
      DELETE_ELSEWHERE_COPY.deleteBlocked.lines[0],
    );
    expect(button("Cancel").disabled).toBe(true);
    await act(async () => finish("failed"));
    expect(document.body.textContent).toContain(DELETE_FAILED_TEXT);
  });

  it("keeps Delete everything disabled while an export runs", async () => {
    render(
      <DeleteLibraryDialog
        open
        onOpenChange={() => {}}
        documentCount={2}
        onExportAll={() => {}}
        exporting
        onDelete={async () => "deleted"}
      />,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2050));
    });
    expect(button("Delete everything").disabled).toBe(true);
    expect(document.body.textContent).toContain(DELETE_WAITS_FOR_EXPORT_TEXT);
  });

  it("offers Export all only when the host can export", () => {
    render(
      <DeleteLibraryDialog
        open
        onOpenChange={() => {}}
        documentCount={2}
        onDelete={async () => "deleted"}
      />,
    );
    expect(() => button("Export all…")).toThrow();
  });
});

describe("Storage card", () => {
  it("is honest about a best-effort browser and runs Keep my documents", async () => {
    let asked = 0;
    stubBrowser(CHROME, {
      persisted: async () => false,
      persist: async () => {
        asked += 1;
        return false;
      },
      estimate: async () => ({
        usage: 12 * 1024 * 1024,
        quota: 10 * 1024 ** 3,
      }),
    });
    render(<StorageCard onDeleteLibrary={() => {}} />);
    await settle();
    const card = document.querySelector(".lw-storage-card") as HTMLElement;
    expect(card.dataset.variant).toBe("not_persistent");
    expect(card.textContent).toContain("About 12 MB used.");
    await act(async () => button("Keep my documents").click());
    await settle();
    expect(asked).toBe(1);
    expect(card.dataset.variant).toBe("refused");
    expect(() => button("Keep my documents")).toThrow();
  });

  it("warns a Safari tab whatever persisted() says, and opens the delete dialog", async () => {
    let deletes = 0;
    stubBrowser(SAFARI, {
      persisted: async () => true,
      estimate: async () => ({ usage: 0, quota: 1 }),
    });
    render(<StorageCard onDeleteLibrary={() => (deletes += 1)} />);
    await settle();
    expect(
      (document.querySelector(".lw-storage-card") as HTMLElement).dataset
        .variant,
    ).toBe("safari");
    await act(async () =>
      button("Delete my library from this browser…").click(),
    );
    expect(deletes).toBe(1);
  });
});

/** The hook's latest value, kept by `Probe` (a ref, never a reassigned global). */
const latest: { health: StorageHealth | null } = { health: null };
function Probe() {
  const value = useStorageHealth();
  useEffect(() => {
    latest.health = value;
  });
  return (
    <p
      data-failing={value.failing ?? ""}
      data-removed={String(value.removed)}
    />
  );
}

describe("storage health", () => {
  it("shows Can't save while any document's saves fail, and clears it", async () => {
    stubBrowser(CHROME, {
      estimate: async () => ({ usage: 0, quota: 10 * 1024 ** 3 }),
    });
    const container = render(<Probe />);
    const p = () => container.querySelector("p") as HTMLElement;
    act(() =>
      latest.health?.onHealth("a", {
        failing: new DocStoreError("quota_exceeded"),
        behind: false,
      }),
    );
    expect(p().dataset.failing).toBe("quota_exceeded");
    act(() => latest.health?.onHealth("a", { failing: null, behind: false }));
    expect(p().dataset.failing).toBe("");
  });

  it("reads a cleared library from the marker, and Start empty adopts this one", async () => {
    stubBrowser(CHROME, {
      estimate: async () => ({ usage: 0, quota: 10 * 1024 ** 3 }),
    });
    localStorage.setItem(EVICTION_MARKER_KEY, "old-library");
    const container = render(<Probe />);
    const p = () => container.querySelector("p") as HTMLElement;
    act(() => latest.health?.checkMarker("new-library"));
    expect(p().dataset.removed).toBe("true");
    // Not overwritten until the person chooses.
    expect(localStorage.getItem(EVICTION_MARKER_KEY)).toBe("old-library");
    act(() => latest.health?.startEmpty());
    expect(p().dataset.removed).toBe("false");
    expect(localStorage.getItem(EVICTION_MARKER_KEY)).toBe("new-library");
  });

  it("writes the marker only once the library holds a document (§3.4)", () => {
    stubBrowser(CHROME, {
      estimate: async () => ({ usage: 0, quota: 10 * 1024 ** 3 }),
    });
    render(<Probe />);
    act(() => latest.health?.checkMarker("lib-1"));
    // Opened and never used: nothing to misread later.
    act(() => latest.health?.noteDocuments(0));
    expect(localStorage.getItem(EVICTION_MARKER_KEY)).toBeNull();
    act(() => latest.health?.noteDocuments(1));
    expect(localStorage.getItem(EVICTION_MARKER_KEY)).toBe("lib-1");
  });

  it("a document arriving ends the removed notice and adopts this library", () => {
    stubBrowser(CHROME, {
      estimate: async () => ({ usage: 0, quota: 10 * 1024 ** 3 }),
    });
    localStorage.setItem(EVICTION_MARKER_KEY, "old-library");
    const container = render(<Probe />);
    const p = () => container.querySelector("p") as HTMLElement;
    act(() => latest.health?.checkMarker("new-library"));
    expect(p().dataset.removed).toBe("true");
    act(() => latest.health?.noteDocuments(2));
    expect(p().dataset.removed).toBe("false");
    expect(localStorage.getItem(EVICTION_MARKER_KEY)).toBe("new-library");
  });
});

describe("a delete that failed", () => {
  it("is a read-only alert with Reload", () => {
    const container = render(<LibraryProblem kind="delete_failed" />);
    const box = container.querySelector("[data-problem]") as HTMLElement;
    expect(box.getAttribute("role")).toBe("alert");
    expect(box.textContent).toContain("Couldn’t delete the library.");
    expect(button("Reload")).toBeTruthy();
  });
});

describe("library deleted in another tab", () => {
  it("is an alert with the proposed copy and Reload", () => {
    const container = render(<LibraryProblem kind="library_deleted" />);
    const box = container.querySelector("[data-problem]") as HTMLElement;
    expect(box.getAttribute("role")).toBe("alert");
    expect(box.textContent).toContain(
      DELETE_ELSEWHERE_COPY.deletedElsewhere.lines[0],
    );
    expect(button("Reload")).toBeTruthy();
  });
});
