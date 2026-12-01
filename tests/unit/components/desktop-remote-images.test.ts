/**
 * The desktop host's remote images (OF2 follow-up; UX §5.3): the consent
 * is read when a document opens, the banner shows only for a document with
 * remote images and no consent, Load Images saves it, and Load on one image
 * asks main first.
 */
import { describe, expect, test } from "bun:test";

import * as Y from "yjs";

import {
  createDesktopRemoteImages,
  hasRemoteImages,
} from "@/components/desktop/desktop-remote-images";
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import { parseRemoteImagePath } from "@/lib/assets/remote-image";

const DOC = "0f8fad5b-d9cb-469f-a165-70867728950e";
const PHOTO = "https://images.example.com/a.png";
const TOKEN = "0123456789abcdef0123456789abcdef";

function docWith(...srcs: string[]): Y.Doc {
  const doc = new Y.Doc();
  const heading = new Y.XmlElement("heading");
  heading.insert(0, [new Y.XmlText("Title")]);
  const items = srcs.map((src) => {
    const image = new Y.XmlElement("image");
    image.setAttribute("src", src);
    // Nested, as inside a list item or a table cell.
    const wrapper = new Y.XmlElement("listItem");
    wrapper.insert(0, [image]);
    return wrapper;
  });
  doc.getXmlFragment("default").insert(0, [heading, ...items]);
  return doc;
}

function fakeBridge(stored: boolean) {
  const sent: Array<[string, unknown]> = [];
  let consent = stored;
  const invoke = (async (channel: string, args: unknown) => {
    sent.push([channel, args]);
    if (channel === "remoteImages.get")
      return { ok: true, value: { on: consent, token: TOKEN } };
    if (channel === "remoteImages.set") {
      consent = (args as { on: boolean }).on;
      return { ok: true, value: null };
    }
    if (channel === "remoteImages.allowOne")
      return (args as { src: string }).src.startsWith("https:")
        ? { ok: true, value: null }
        : { ok: false, error: { code: "invalid_argument", retryable: false } };
    throw new Error(channel);
  }) as unknown as TinydocyBridge["invoke"];
  return { invoke, sent };
}

describe("hasRemoteImages", () => {
  test("finds a remote image anywhere in the content", () => {
    expect(hasRemoteImages(docWith(PHOTO))).toBe(true);
    expect(hasRemoteImages(docWith())).toBe(false);
    expect(
      hasRemoteImages(
        docWith(`asset:sha256-${"a".repeat(64)}`, "data:image/png;base64,AA=="),
      ),
    ).toBe(false);
  });
});

describe("createDesktopRemoteImages", () => {
  test("the banner shows for remote images without consent, and Load Images saves it", async () => {
    const { invoke, sent } = fakeBridge(false);
    const remote = createDesktopRemoteImages(invoke);
    const access = remote.access(DOC);
    let changes = 0;
    access.subscribe(() => changes++);

    expect(await remote.blocked(DOC, docWith(PHOTO))).toBe(true);
    expect(access.allows(PHOTO)).toBe(false);

    expect(await remote.allowAll(DOC)).toBe(true);
    expect(access.allows(PHOTO)).toBe(true);
    expect(changes).toBe(1);
    expect(sent).toEqual([
      ["remoteImages.get", { docId: DOC }],
      ["remoteImages.set", { docId: DOC, on: true }],
    ]);
  });

  test("no banner with consent, or without remote images", async () => {
    const consented = createDesktopRemoteImages(fakeBridge(true).invoke);
    expect(await consented.blocked(DOC, docWith(PHOTO))).toBe(false);
    expect(consented.access(DOC).allows(PHOTO)).toBe(true);
    const plain = createDesktopRemoteImages(fakeBridge(false).invoke);
    expect(await plain.blocked(DOC, docWith())).toBe(false);
  });

  test("Load on one image allows that image only, once main agrees", async () => {
    const remote = createDesktopRemoteImages(fakeBridge(false).invoke);
    const access = remote.access(DOC);
    expect(await access.allowOne(PHOTO)).toBe(true);
    expect(access.allows(PHOTO)).toBe(true);
    expect(access.allows(`${PHOTO}?b`)).toBe(false);
    expect(await access.allowOne("http://10.0.0.1/x.png")).toBe(false);
    expect(access.allows("http://10.0.0.1/x.png")).toBe(false);
  });

  test("draws from the /_remote/ route with main's token for the window", async () => {
    const remote = createDesktopRemoteImages(fakeBridge(false).invoke);
    await remote.blocked(DOC, docWith());
    expect(parseRemoteImagePath(remote.access(DOC).urlOf(PHOTO))).toEqual({
      token: TOKEN,
      src: PHOTO,
    });
  });

  test("Load before the consent was read asks main for the token first", async () => {
    const { invoke, sent } = fakeBridge(false);
    const access = createDesktopRemoteImages(invoke).access(DOC);
    expect(await access.allowOne(PHOTO)).toBe(true);
    expect(sent.map(([channel]) => channel)).toEqual([
      "remoteImages.get",
      "remoteImages.allowOne",
    ]);
    expect(parseRemoteImagePath(access.urlOf(PHOTO))?.token).toBe(TOKEN);
  });
});
