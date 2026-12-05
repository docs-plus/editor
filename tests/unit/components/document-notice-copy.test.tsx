/**
 * The size notice's Copy to a new document (#431): offered only for a
 * document over the size limit, by a host that can make documents.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { DocumentNotice } from "@/components/document-editor/document-notice";
import type { CopyOutcome, CopyProgress } from "@/lib/tab-copy";
import { settle } from "@/tests/helpers/platform-fakes";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: { root: Root; container: HTMLElement }[] = [];

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
});

function render(element: React.ReactElement): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  act(() => root.render(element));
  return container;
}

/** An `onCopy` the test moves along and finishes with an outcome. */
function pendingCopy() {
  let finish: (outcome: CopyOutcome) => void = () => {};
  let progress: (progress: CopyProgress) => void = () => {};
  let calls = 0;
  const onCopy = (onProgress: (progress: CopyProgress) => void) => {
    calls++;
    progress = onProgress;
    return new Promise<CopyOutcome>((resolve) => {
      finish = resolve;
    });
  };
  return {
    onCopy,
    finish: (o: CopyOutcome) => finish(o),
    progress: (p: CopyProgress) => progress(p),
    calls: () => calls,
  };
}

const button = (container: HTMLElement) => container.querySelector("button");
const busy = (container: HTMLElement) =>
  button(container)?.getAttribute("aria-disabled") === "true";
const status = (container: HTMLElement) =>
  container.querySelector('[role="status"]')?.textContent ?? null;
const alertText = (container: HTMLElement) =>
  container.querySelector('[role="alert"]')?.textContent ?? null;

async function click(container: HTMLElement) {
  await act(async () => {
    button(container)?.click();
    await settle();
  });
}

describe("DocumentNotice Copy to a new document", () => {
  it("is offered for a document over the size limit", () => {
    const container = render(
      <DocumentNotice
        reason="document_too_large"
        onCopy={pendingCopy().onCopy}
      />,
    );
    expect(alertText(container)).toContain(
      "Copy it to a new document to keep editing.",
    );
    expect(button(container)?.textContent).toBe("Copy to a new document");
    // The status line is there, empty, before there is anything to say.
    expect(status(container)).toBe("");
  });

  it("is not offered without a host copy, or for other reasons", () => {
    const withoutHost = render(<DocumentNotice reason="document_too_large" />);
    expect(withoutHost.textContent).toContain(
      "Copy what you need into a new tab.",
    );
    expect(button(withoutHost)).toBeNull();
    const deleted = render(
      <DocumentNotice
        reason="document_deleted"
        onCopy={pendingCopy().onCopy}
      />,
    );
    expect(button(deleted)).toBeNull();
  });

  it("copies once at a time and says how the copy went, outside the alert", async () => {
    const copy = pendingCopy();
    const container = render(
      <DocumentNotice reason="document_too_large" onCopy={copy.onCopy} />,
    );
    await click(container);
    // aria-disabled, not disabled: keyboard focus stays on the button.
    expect(busy(container)).toBe(true);
    expect(button(container)?.disabled).toBe(false);
    expect(button(container)?.textContent).toBe("Copying…");
    await click(container);
    expect(copy.calls()).toBe(1);

    await act(async () => {
      copy.progress("saving");
      await settle();
    });
    expect(status(container)).toBe("Still saving the copy…");
    expect(busy(container)).toBe(true);
    expect(alertText(container)).not.toContain("Still saving");

    await act(async () => {
      copy.finish("failed");
      await settle();
    });
    expect(busy(container)).toBe(false);
    expect(status(container)).toContain("The copy couldn't be saved.");

    await click(container);
    expect(copy.calls()).toBe(2);
    expect(status(container)).toBe("");
    await act(async () => {
      copy.finish("tab_limit");
      await settle();
    });
    expect(status(container)).toContain("You have the most tabs allowed.");

    await click(container);
    await act(async () => {
      copy.finish("offline");
      await settle();
    });
    expect(status(container)).toBe(
      "You're offline. Try again once you're back online.",
    );
    expect(alertText(container)).not.toContain("offline");
  });

  it("treats a copy that throws (its chunk didn't load) as failed", async () => {
    const container = render(
      <DocumentNotice
        reason="document_too_large"
        onCopy={() => Promise.reject(new Error("chunk"))}
      />,
    );
    await click(container);
    expect(status(container)).toContain("The copy couldn't be saved.");
  });
});
