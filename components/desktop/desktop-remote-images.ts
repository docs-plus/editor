/**
 * Remote images in the desktop app (OF2 follow-up; UX §5.3 "Remote images
 * blocked"; preferences design §5.7 `doc_view.remote_images`).
 *
 * - **At open** (`blocked`, before the document shows): reads the
 *   document's "Load Images" consent from main and looks for remote images
 *   in its content. True means the banner shows with the document; it never
 *   appears mid-session (an image pasted later gets its placeholder only).
 * - **Load Images** (`allowAll`): saves the consent for this document and
 *   loads every remote image in it, now and each time it opens. Never a
 *   setting (UX §7).
 * - **Load** on one image (`RemoteImageAccess.allowOne`): main allows that
 *   image for this window's page only.
 *
 * The page never fetches a remote image: a loaded one draws from
 * `app://tinydocy/_remote/…`, which main serves after the same checks.
 * Desktop chunk only.
 */
import * as Y from "yjs";

import type { RemoteImagesHost } from "@/components/document-editor/image-store-host";
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import {
  isRemoteSrc,
  type RemoteImageAccess,
} from "@/extensions/hyper-multimedia/remote-media-gate";
import { remoteImagePath } from "@/lib/assets/remote-image";

type Invoke = TinydocyBridge["invoke"];

/** One document's access: its consent and the images loaded one by one. */
class DocRemoteImages implements RemoteImageAccess {
  consent = false;
  /** Main's token for this window and document (`remoteImages.get`). */
  private token = "";
  private readonly loaded = new Set<string>();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly docId: string,
    private readonly invoke: Invoke,
  ) {}

  allows(src: string): boolean {
    return this.consent || this.loaded.has(src);
  }

  urlOf(src: string): string {
    return remoteImagePath(this.token, src);
  }

  async allowOne(src: string): Promise<boolean> {
    if (!this.token) await this.read();
    const result = await this.invoke("remoteImages.allowOne", {
      docId: this.docId,
      src,
    });
    if (!result.ok) return false;
    this.loaded.add(src);
    this.emit();
    return true;
  }

  async allowAll(): Promise<boolean> {
    if (!this.token) await this.read();
    const result = await this.invoke("remoteImages.set", {
      docId: this.docId,
      on: true,
    });
    if (!result.ok) return false;
    this.consent = true;
    this.emit();
    return true;
  }

  /** Reads the stored consent and the token (the document is open here). */
  async read(): Promise<void> {
    const result = await this.invoke("remoteImages.get", { docId: this.docId });
    if (result.ok) this.token = result.value.token;
    const consent = result.ok && result.value.on;
    if (consent === this.consent) return;
    this.consent = consent;
    this.emit();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

/** Whether `doc`'s content has an image with a remote src. */
export function hasRemoteImages(doc: Y.Doc): boolean {
  const walk = (node: Y.XmlFragment | Y.XmlElement): boolean =>
    node
      .toArray()
      .some(
        (child) =>
          child instanceof Y.XmlElement &&
          ((child.nodeName === "image" &&
            isRemoteSrc(child.getAttribute("src"))) ||
            walk(child)),
      );
  return walk(doc.getXmlFragment("default"));
}

export interface DesktopRemoteImages extends RemoteImagesHost {
  /** The gate's access for `docId` (one object per document). */
  access(docId: string): RemoteImageAccess;
}

export function createDesktopRemoteImages(invoke: Invoke): DesktopRemoteImages {
  const docs = new Map<string, DocRemoteImages>();
  const of = (docId: string) => {
    let entry = docs.get(docId);
    if (!entry) {
      entry = new DocRemoteImages(docId, invoke);
      docs.set(docId, entry);
    }
    return entry;
  };
  return {
    access: of,
    async blocked(docId, doc) {
      const entry = of(docId);
      await entry.read().catch(() => undefined);
      return !entry.consent && hasRemoteImages(doc);
    },
    allowAll: (docId) =>
      of(docId)
        .allowAll()
        .catch(() => false),
  };
}
