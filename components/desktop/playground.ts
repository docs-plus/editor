/**
 * The desktop Playground (onboarding OB1, §1.3): the teaching document,
 * written into the Playground's row the first time it opens empty, and
 * written again by Reset Playground. A lazy desktop module: the editor
 * chunk never imports it.
 *
 * The one image enters the library through the image store (`origin:
 * 'insert'`), so it is backed up and shows offline like any other; if the
 * store refuses it, the document keeps the bundled same-origin URL, which
 * also works offline.
 */
import type { JSONContent } from "@tiptap/core";
import * as Y from "yjs";

import type { ImageStoreHost } from "@/components/document-editor/image-store-host";
import {
  buildTeachingPlayground,
  PLAYGROUND_IMAGE_URL,
  type TeachingPlatform,
} from "@/components/document-editor/playground-teaching";
import { announce } from "@/lib/announce";
import { DOCUMENT_FRAGMENT, jsonToYDoc } from "@/lib/headless/headless-schema";
import type { DocSession } from "@/lib/platform/doc-session";

import { loadThrough } from "./desktop-shell";
import {
  applyVersion,
  type OpenOutcome,
  waitForEditor,
} from "./restore-version";

export type PlaygroundHost = {
  platform: TeachingPlatform;
  images?: ImageStoreHost;
  /** Tests: fetches the bundled image. */
  fetchImage?: (url: string) => Promise<Blob>;
};

/**
 * The image's `src` for this Playground: its `asset:` ref once the store
 * has it, else the bundled URL.
 */
export async function playgroundImageSrc(
  id: string,
  host: PlaygroundHost,
): Promise<string> {
  if (!host.images) return PLAYGROUND_IMAGE_URL;
  try {
    const fetchImage =
      host.fetchImage ??
      (async (url: string) => {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`image ${response.status}`);
        return response.blob();
      });
    const blob = await fetchImage(PLAYGROUND_IMAGE_URL);
    const file = new File([blob], "welcome.png", { type: "image/png" });
    return await host.images.upload(id, file);
  } catch {
    return PLAYGROUND_IMAGE_URL;
  }
}

/** The teaching document for this desktop, with its stored image. */
export async function playgroundContent(
  id: string,
  host: PlaygroundHost,
): Promise<JSONContent> {
  return buildTeachingPlayground({
    platform: host.platform,
    target: "desktop",
    locale: "en",
    imageSrc: await playgroundImageSrc(id, host),
  });
}

/** Writes `json` into an empty document as one local edit. */
export function writeInto(doc: Y.Doc, json: JSONContent): void {
  const update = Y.encodeStateAsUpdate(jsonToYDoc(json));
  Y.applyUpdate(doc, update);
}

/**
 * Gives the Playground its content the first time it opens empty (a new
 * library, or a row made again). Leaves a Playground with content alone,
 * and one another window holds. Resolves once the edit is saved.
 */
export async function seedPlayground(
  session: DocSession,
  id: string,
  host: PlaygroundHost,
): Promise<boolean> {
  const opened = await loadThrough(session, id);
  if (!opened.ok) return false;
  const { handle } = opened;
  try {
    if (handle.getState().readOnlyReason) return false;
    if (handle.doc.getXmlFragment(DOCUMENT_FRAGMENT).length > 0) return false;
    const json = await playgroundContent(id, host);
    // Another open of the same handle may have filled it meanwhile.
    if (handle.doc.getXmlFragment(DOCUMENT_FRAGMENT).length > 0) return false;
    writeInto(handle.doc, json);
    await handle.flush();
    return true;
  } finally {
    handle.release();
  }
}

/**
 * Reset Playground (UX §5.3 sheet, after the person confirmed): opens it
 * in this window and replaces its content with the original as one
 * forward edit, so ⌘Z puts the person's version back. Keeps its id, so its
 * outline and continue position stay keyed.
 */
export async function resetPlayground(request: {
  id: string;
  host: PlaygroundHost;
  open: (id: string) => Promise<OpenOutcome>;
  isCurrent?: () => boolean;
  waitMs?: number;
}): Promise<boolean> {
  const outcome = await request.open(request.id);
  if (outcome === "already_open") {
    announce("The Playground is open in another window. Reset it there.");
    return false;
  }
  if (outcome === "superseded") return false;
  const editor =
    outcome === "opened"
      ? await waitForEditor(request.id, request.waitMs, request.isCurrent)
      : null;
  if (editor === "moved") return false;
  if (!editor || !editor.isEditable) {
    announce("Couldn't reset the Playground.");
    return false;
  }
  const json = await playgroundContent(request.id, request.host);
  if (!applyVersion(editor, json)) {
    announce("Couldn't reset the Playground.");
    return false;
  }
  announce("Reset the Playground.", { done: true });
  return true;
}
