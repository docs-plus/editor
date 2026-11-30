/**
 * OF2: on desktop, a document opens without reaching the network. Embeds
 * and remote images, video and audio draw a placeholder; embeds load on a
 * click; the web keeps the kit's views.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  mock,
} from "bun:test";

import type {
  MediaAction,
  MediaActionContext,
  MediaActionsResolver,
} from "@docs.plus/extension-hypermultimedia";
import { Editor, type JSONContent } from "@tiptap/core";
import { StarterKit } from "@tiptap/starter-kit";

import { resolvedImageBlob } from "@/extensions/hyper-multimedia/asset-media-actions";
import {
  isRemoteSrc,
  REMOTE_MEDIA_COPY,
  withoutRemoteDownload,
} from "@/extensions/hyper-multimedia/remote-media-gate";
import { importFresh, resetModules } from "@/tests/helpers/import-fresh";

type KitModule =
  typeof import("@/extensions/hyper-multimedia/hyper-multimedia-kit");

const VIDEO = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const OTHER_VIDEO = "https://vimeo.com/76979871";
const PHOTO = "https://picsum.photos/id/10/800/600";
const DATA_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

let editor: Editor | undefined;
let fetchCalls: string[] = [];
const originalFetch = globalThis.fetch;

// happy-dom never loads an iframe's page (off by default) and logs each
// refusal; the kit's players are counted here, not loaded.
const consoleError = console.error;
beforeAll(() => {
  console.error = (...args: unknown[]) => {
    if (String(args[0]).includes("Iframe page loading is disabled")) return;
    consoleError(...args);
  };
});
afterAll(() => {
  console.error = consoleError;
});

beforeEach(() => {
  fetchCalls = [];
  globalThis.fetch = mock((input: RequestInfo | URL) => {
    fetchCalls.push(String(input instanceof Request ? input.url : input));
    return Promise.resolve(new Response(new Blob(["x"])));
  }) as unknown as typeof fetch;
});

afterEach(() => {
  editor?.destroy();
  editor = undefined;
  globalThis.fetch = originalFetch;
  delete process.env.NEXT_PUBLIC_APP_TARGET;
  resetModules();
  setOnline(true);
});

function setOnline(online: boolean): void {
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
}

const paragraph = (text: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});

async function createEditor(
  content: JSONContent[],
  target?: "desktop",
): Promise<Editor> {
  if (target) process.env.NEXT_PUBLIC_APP_TARGET = target;
  const { HyperMultimediaKit } = await importFresh<KitModule>(
    "@/extensions/hyper-multimedia/hyper-multimedia-kit",
  );
  const element = document.createElement("div");
  document.body.append(element);
  editor = new Editor({
    element,
    extensions: [StarterKit, HyperMultimediaKit],
    content: { type: "doc", content: [...content, paragraph("after")] },
  });
  return editor;
}

const dom = () => editor?.view.dom as HTMLElement;
const iframes = () => [...dom().querySelectorAll("iframe")];
const placeholders = () => [
  ...dom().querySelectorAll<HTMLElement>("[data-remote-media]"),
];
const loadButton = (index = 0) =>
  placeholders()[index]?.querySelector<HTMLButtonElement>(
    ".remote-media__load",
  );

describe("isRemoteSrc", () => {
  it.each([
    VIDEO,
    PHOTO,
    "http://example.com/a.png",
    "//example.com/a.png",
    "javascript:alert(1)",
  ])("treats %p as remote", (src) => {
    expect(isRemoteSrc(src)).toBe(true);
  });

  it.each([
    DATA_PNG,
    "blob:http://localhost/1234",
    "asset:sha256-abc",
    "/_asset/abc",
    "http://localhost/_asset/abc",
    "",
    null,
    42,
  ])("treats %p as on the device", (src) => {
    expect(isRemoteSrc(src)).toBe(false);
  });
});

describe("web build", () => {
  it("keeps the kit's embed and image views", async () => {
    await createEditor([
      { type: "youtube", attrs: { src: VIDEO } },
      { type: "image", attrs: { src: PHOTO } },
    ]);

    expect(placeholders()).toHaveLength(0);
    expect(iframes()).toHaveLength(1);
    expect(dom().querySelector(`img[src="${PHOTO}"]`)).not.toBeNull();
  });
});

describe("desktop build", () => {
  it.each([
    ["youtube", VIDEO, "YouTube video"],
    ["vimeo", OTHER_VIDEO, "Vimeo video"],
    [
      "loom",
      "https://www.loom.com/share/0281766fa2d04bb788eaf19e65135184",
      "Loom video",
    ],
    [
      "soundcloud",
      "https://soundcloud.com/forss/flickermood",
      "SoundCloud audio",
    ],
    [
      "spotify",
      "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC",
      "Spotify audio",
    ],
  ])(
    "draws a %s embed as a placeholder, with no frame",
    async (type, src, title) => {
      await createEditor([{ type, attrs: { src } }], "desktop");

      const [card] = placeholders();
      expect(card?.dataset.remoteMedia).toBe(type);
      expect(card?.contentEditable).toBe("false");
      expect(card?.querySelector(".remote-media__title")?.textContent).toBe(
        title,
      );
      expect(loadButton()?.textContent).toBe(REMOTE_MEDIA_COPY.load);
      expect(loadButton()?.type).toBe("button");
      expect(iframes()).toHaveLength(0);
      expect(fetchCalls).toEqual([]);
    },
  );

  it("names the URL and what loading tells its host", async () => {
    await createEditor([{ type: "youtube", attrs: { src: VIDEO } }], "desktop");

    expect(
      placeholders()[0]?.querySelector(".remote-media__url")?.textContent,
    ).toBe("youtube.com/watch?v=dQw4w9WgXcQ");
    expect(loadButton()?.title).toBe(REMOTE_MEDIA_COPY.hint("youtube.com"));
    expect(loadButton()?.getAttribute("aria-label")).toBe(
      "Load YouTube video from youtube.com",
    );
  });

  it("loads every copy of an embed on a click, outside the document and history", async () => {
    const ed = await createEditor(
      [
        { type: "youtube", attrs: { src: VIDEO } },
        { type: "vimeo", attrs: { src: OTHER_VIDEO } },
        { type: "youtube", attrs: { src: VIDEO } },
      ],
      "desktop",
    );
    const before = ed.getJSON();
    const html = ed.getHTML();
    const docBefore = ed.state.doc;

    loadButton(0)?.click();

    // Both YouTube copies are the kit's player; Vimeo still waits.
    expect(iframes()).toHaveLength(2);
    expect(placeholders().map((card) => card.dataset.remoteMedia)).toEqual([
      "vimeo",
    ]);
    expect(ed.state.doc).toBe(docBefore);
    expect(ed.getJSON()).toEqual(before);
    expect(ed.getHTML()).toBe(html);
    expect(ed.can().undo()).toBe(false);
  });

  it("keeps a loaded URL loaded for new copies of it", async () => {
    const ed = await createEditor(
      [{ type: "youtube", attrs: { src: VIDEO } }],
      "desktop",
    );
    loadButton()?.click();
    ed.commands.insertContentAt(ed.state.doc.content.size, {
      type: "youtube",
      attrs: { src: VIDEO },
    });

    expect(placeholders()).toHaveLength(0);
    expect(iframes()).toHaveLength(2);
  });

  it("draws the placeholder again when a loaded embed's URL changes", async () => {
    const ed = await createEditor(
      [{ type: "youtube", attrs: { src: VIDEO } }],
      "desktop",
    );
    loadButton()?.click();
    expect(iframes()).toHaveLength(1);

    ed.commands.command(({ tr }) => {
      tr.setNodeAttribute(0, "src", "https://www.youtube.com/watch?v=other");
      return true;
    });

    expect(iframes()).toHaveLength(0);
    expect(placeholders()).toHaveLength(1);
  });

  it("offline: says Connect to load until the network is back", async () => {
    setOnline(false);
    await createEditor([{ type: "youtube", attrs: { src: VIDEO } }], "desktop");

    expect(loadButton()?.disabled).toBe(true);
    expect(loadButton()?.textContent).toBe(REMOTE_MEDIA_COPY.offline);
    loadButton()?.click();
    expect(iframes()).toHaveLength(0);

    setOnline(true);
    window.dispatchEvent(new Event("online"));
    expect(loadButton()?.disabled).toBe(false);
    expect(loadButton()?.textContent).toBe(REMOTE_MEDIA_COPY.load);
  });

  it("draws a remote image as a placeholder naming its host, with no Load", async () => {
    await createEditor(
      [{ type: "image", attrs: { src: PHOTO, alt: "A lake" } }],
      "desktop",
    );

    const [card] = placeholders();
    expect(card?.dataset.remoteMedia).toBe("image");
    expect(card?.getAttribute("role")).toBe("img");
    expect(card?.getAttribute("aria-label")).toBe(
      "Image from picsum.photos: A lake",
    );
    expect(card?.querySelector(".remote-media__title")?.textContent).toBe(
      "Image from picsum.photos",
    );
    expect(loadButton()).toBeNull();
    expect(dom().querySelector("img")).toBeNull();
  });

  it("draws remote video and audio files as placeholders", async () => {
    await createEditor(
      [
        { type: "video", attrs: { src: "https://example.com/clip.mp4" } },
        { type: "audio", attrs: { src: "https://example.com/talk.mp3" } },
      ],
      "desktop",
    );

    expect(
      placeholders().map(
        (card) => card.querySelector(".remote-media__title")?.textContent,
      ),
    ).toEqual(["Video from example.com", "Audio from example.com"]);
    expect(dom().querySelector("video, audio")).toBeNull();
  });

  it("draws an image on the device as before", async () => {
    await createEditor(
      [{ type: "image", attrs: { src: DATA_PNG } }],
      "desktop",
    );

    expect(placeholders()).toHaveLength(0);
    expect(dom().querySelector(`img[src="${DATA_PNG}"]`)).not.toBeNull();
  });

  it("redraws an image on the device as a placeholder when its src turns remote", async () => {
    const ed = await createEditor(
      [{ type: "image", attrs: { src: DATA_PNG } }],
      "desktop",
    );
    ed.commands.command(({ tr }) => {
      tr.setNodeAttribute(0, "src", PHOTO);
      return true;
    });

    expect(placeholders()).toHaveLength(1);
    expect(dom().querySelector("img")).toBeNull();
  });

  it("keeps the placeholders when Tiptap clears the node views on unmount", async () => {
    const ed = await createEditor(
      [
        { type: "youtube", attrs: { src: VIDEO } },
        { type: "image", attrs: { src: PHOTO } },
      ],
      "desktop",
    );

    // What EditorContent's componentWillUnmount does, with the DOM still in
    // the page: without the gate's views, ProseMirror redraws every node
    // from renderHTML.
    ed.view.setProps({ nodeViews: {} });

    expect(placeholders()).toHaveLength(2);
    expect(iframes()).toHaveLength(0);
    expect(dom().querySelector("img")).toBeNull();
  });

  it("web: clears the node views on unmount as before", async () => {
    const ed = await createEditor([{ type: "image", attrs: { src: PHOTO } }]);
    ed.view.setProps({ nodeViews: {} });

    expect(ed.view.props.nodeViews).toEqual({});
  });

  it("hides Download for a remote src in the kit's toolbar", async () => {
    const ed = await createEditor([], "desktop");
    const storage = ed.storage as unknown as Record<
      string,
      { mediaActions: MediaActionsResolver }
    >;
    const resolve = storage.HyperMultimediaKit.mediaActions;
    const download: MediaAction = {
      id: "download",
      label: () => "Download",
      placement: "inline",
      isVisible: () => true,
    };
    const [action] = resolve([download], { nodeType: "image" });
    const ctx = (src: string) =>
      ({ attrs: { src } }) as unknown as MediaActionContext;

    expect(action?.isVisible?.(ctx(PHOTO))).toBe(false);
    expect(action?.isVisible?.(ctx(DATA_PNG))).toBe(true);
  });
});

describe("withoutRemoteDownload", () => {
  it("keeps the resolver's other actions and its own visibility rule", () => {
    const actions: MediaAction[] = [
      { id: "copy", label: () => "Copy", placement: "overflow" },
      {
        id: "download",
        label: () => "Download",
        placement: "inline",
        isVisible: () => false,
      },
    ];
    const resolved = withoutRemoteDownload((defaults) => defaults)(actions, {
      nodeType: "image",
    });
    const ctx = { attrs: { src: DATA_PNG } } as unknown as MediaActionContext;

    expect(resolved[0]).toBe(actions[0]);
    expect(resolved[1]?.isVisible?.(ctx)).toBe(false);
  });
});

describe("resolvedImageBlob", () => {
  const contextFor = (src: string) => {
    const wrapper = document.createElement("div");
    const img = document.createElement("img");
    img.setAttribute("src", src);
    wrapper.append(img);
    return { wrapper } as unknown as MediaActionContext;
  };

  it("never fetches an image off the device", async () => {
    expect(await resolvedImageBlob(contextFor(PHOTO))).toBeNull();
    expect(fetchCalls).toEqual([]);
  });

  it("reads an object URL or an asset on the app's origin", async () => {
    await resolvedImageBlob(contextFor("blob:http://localhost/1234"));
    await resolvedImageBlob(contextFor("/_asset/abc"));
    expect(fetchCalls).toEqual([
      "blob:http://localhost/1234",
      "http://localhost/_asset/abc",
    ]);
  });
});
