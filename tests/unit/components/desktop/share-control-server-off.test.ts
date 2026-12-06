/**
 * #469 review: when Share finds sharing off on the server, the button
 * shows the reason and stays pressable. A disabled button never asked the
 * server again, so every window stayed greyed out after the kill switch
 * came back on, until the app restarted.
 */
import { afterEach, expect, test } from "bun:test";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import { ShareControl } from "@/components/desktop/share/share-control";
import {
  type LiveShare,
  SERVER_OFF_REASON,
} from "@/components/desktop/share/use-live-share";
import { LOCAL } from "@/lib/sync/doc-sync-state";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

const noop = () => {};

test("Share with sharing off on the server says why and stays pressable", () => {
  let presses = 0;
  const live: LiveShare = {
    enabled: true,
    serverOff: true,
    resolved: true,
    state: LOCAL,
    owner: false,
    links: [],
    notice: null,
    forkId: null,
    progress: null,
    openFork: noop,
    share: () => {
      presses++;
    },
    cancel: noop,
    copyLink: noop,
    manage: noop,
    retry: noop,
    keepAsLocal: noop,
    clearNotice: noop,
  };
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(createElement(ShareControl, { live, title: "Q4" })));

  const button = host.querySelector<HTMLButtonElement>(".dk-share-button");
  expect(button?.disabled).toBe(false);
  const reason = host.querySelector(".dk-share-off");
  expect(reason?.textContent).toBe(SERVER_OFF_REASON);
  expect(button?.getAttribute("aria-describedby")).toBe(reason?.id ?? "");
  act(() => button?.click());
  expect(presses).toBe(1);
  host.remove();
});
