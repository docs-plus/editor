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
import { Indent } from "@docs.plus/extension-indent";
import { type AnyExtension, Editor, type JSONContent } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import { StarterKit } from "@tiptap/starter-kit";

import {
  isOnDeviceUrl,
  resolvedImageBlob,
} from "@/extensions/hyper-multimedia/asset-media-actions";
import {
  isProxiedPath,
  isRemoteSrc,
  REMOTE_MEDIA_COPY,
  withoutRemoteDownload,
} from "@/extensions/hyper-multimedia/remote-media-gate";
import { isRemoteImagePath } from "@/lib/assets/remote-image";
import { importFresh, resetModules } from "@/tests/helpers/import-fresh";

type KitModule =
  typeof import("@/extensions/hyper-multimedia/hyper-multimedia-kit");
type AssetKitModule = typeof import("@/extensions/hyper-multimedia/asset-kit");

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
  extra: AnyExtension[] = [],
  kit?: AnyExtension,
): Promise<Editor> {
  if (target) process.env.NEXT_PUBLIC_APP_TARGET = target;
  const media =
    kit ??
    (
      await importFresh<KitModule>(
        "@/extensions/hyper-multimedia/hyper-multimedia-kit",
      )
    ).HyperMultimediaKit;
  const element = document.createElement("div");
  document.body.append(element);
  editor = new Editor({
    element,
    extensions: [StarterKit, media, ...extra],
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
    "http://[broken",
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

describe("isOnDeviceUrl", () => {
  // The asset chunk's own copy of the rule: the two must never disagree on
  // a src, or Copy could fetch what the gate would not draw.
  it.each([
    VIDEO,
    PHOTO,
    "//example.com/a.png",
    "javascript:alert(1)",
    "http://[broken",
    DATA_PNG,
    "blob:http://localhost/1234",
    "asset:sha256-abc",
    "/_asset/abc",
    "http://localhost/_asset/abc",
    " /_asset/padded ",
  ])("is the complement of isRemoteSrc for %p", (src) => {
    expect(isOnDeviceUrl(src)).toBe(!isRemoteSrc(src));
  });

  it("treats an empty src as neither", () => {
    for (const src of ["", "   "]) {
      expect(isOnDeviceUrl(src)).toBe(false);
      expect(isRemoteSrc(src)).toBe(false);
    }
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

  it("names the button as it reads, online and offline", async () => {
    setOnline(false);
    await createEditor([{ type: "youtube", attrs: { src: VIDEO } }], "desktop");
    expect(loadButton()?.getAttribute("aria-label")).toBe(
      "Connect to load YouTube video from youtube.com",
    );

    setOnline(true);
    window.dispatchEvent(new Event("online"));
    expect(loadButton()?.getAttribute("aria-label")).toBe(
      "Load YouTube video from youtube.com",
    );
  });

  describe("keyboard", () => {
    const press = (key: string, init: KeyboardEventInit = {}) =>
      dom().dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
          ...init,
        }),
      );

    /** An embed with Indent's keymap in the editor, selected as a node. */
    async function selectedEmbed(): Promise<Editor> {
      const ed = await createEditor(
        [{ type: "youtube", attrs: { src: VIDEO } }],
        "desktop",
        [Indent],
      );
      ed.commands.setNodeSelection(0);
      return ed;
    }

    it.each([
      ["Enter", "Enter"],
      ["Space", " "],
    ])(
      "%s on a selected placeholder loads it, leaving the document alone",
      async (_name, key) => {
        const ed = await selectedEmbed();
        const doc = ed.state.doc;

        press(key);

        expect(iframes()).toHaveLength(1);
        expect(placeholders()).toHaveLength(0);
        expect(ed.state.doc).toBe(doc);
        expect(ed.can().undo()).toBe(false);
      },
    );

    it("keeps the key's editing meaning offline or with a modifier", async () => {
      setOnline(false);
      await selectedEmbed();
      press("Enter");
      expect(iframes()).toHaveLength(0);

      setOnline(true);
      editor?.commands.setNodeSelection(0);
      press("Enter", { shiftKey: true });
      expect(iframes()).toHaveLength(0);
    });

    it("leaves Enter its meaning on an embed an insert left selected", async () => {
      const ed = await createEditor([paragraph("before")], "desktop", [Indent]);
      // One transaction inserts the embed and selects it, as a paste does.
      const { state } = ed;
      const at = state.doc.content.size;
      const tr = state.tr.insert(
        at,
        state.schema.nodes.youtube.create({ src: VIDEO }),
      );
      ed.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc, at)));
      expect(ed.state.selection).toBeInstanceOf(NodeSelection);

      press("Enter");

      expect(iframes()).toHaveLength(0);
      expect(placeholders()).toHaveLength(1);
    });

    it("leaves Enter alone when no embed is selected", async () => {
      const ed = await selectedEmbed();
      ed.commands.setTextSelection(ed.state.doc.content.size - 1);
      press("Enter");

      expect(iframes()).toHaveLength(0);
    });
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

  it("keeps a loaded embed through a full-document replace, as y-sync makes", async () => {
    const ed = await createEditor(
      [{ type: "youtube", attrs: { src: VIDEO } }],
      "desktop",
    );
    loadButton()?.click();
    // A remote change or a Yjs undo replaces the whole document with an
    // equal one, which drops the plugin's decorations.
    ed.view.dispatch(
      ed.state.tr.replaceWith(
        0,
        ed.state.doc.content.size,
        ed.state.doc.content,
      ),
    );

    expect(iframes()).toHaveLength(1);
    expect(placeholders()).toHaveLength(0);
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

  it("redraws a remote image's placeholder when its alt text changes", async () => {
    const ed = await createEditor(
      [{ type: "image", attrs: { src: PHOTO, alt: "A lake" } }],
      "desktop",
    );
    ed.commands.command(({ tr }) => {
      tr.setNodeAttribute(0, "alt", "The lake at dawn");
      return true;
    });

    const [card] = placeholders();
    expect(card?.getAttribute("aria-label")).toBe(
      "Image from picsum.photos: The lake at dawn",
    );
    expect(card?.querySelector(".remote-media__url")?.textContent).toBe(
      "The lake at dawn",
    );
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

describe("desktop build, library kit (AssetHyperMultimediaKit)", () => {
  async function assetEditor(content: JSONContent[]) {
    process.env.NEXT_PUBLIC_APP_TARGET = "desktop";
    const assetKit = await importFresh<AssetKitModule>(
      "@/extensions/hyper-multimedia/asset-kit",
    );
    // The lazy chunk's toolbar actions wrap Download too.
    await assetKit.loadAssetImages();
    const kit = assetKit.AssetHyperMultimediaKit.configure({
      assets: () => null,
    });
    return createEditor(content, "desktop", [], kit);
  }

  it("draws a remote image as the placeholder", async () => {
    await assetEditor([
      { type: "image", attrs: { src: PHOTO, alt: "A lake" } },
    ]);

    expect(placeholders().map((card) => card.dataset.remoteMedia)).toEqual([
      "image",
    ]);
    expect(dom().querySelector("img")).toBeNull();
  });

  it("hides Download for a remote src through the asset actions", async () => {
    const ed = await assetEditor([]);
    const storage = ed.storage as unknown as Record<
      string,
      { mediaActions: MediaActionsResolver }
    >;
    const download: MediaAction = {
      id: "download",
      label: () => "Download",
      placement: "inline",
      isVisible: () => true,
    };
    const replace: MediaAction = {
      id: "replace",
      label: () => "Replace URL",
      placement: "overflow",
    };
    const actions = storage.HyperMultimediaKit.mediaActions(
      [download, replace],
      {
        nodeType: "image",
      },
    );
    const wrapped = actions.find((action) => action.id === "download");
    const ctx = (src: string) =>
      ({ attrs: { src } }) as unknown as MediaActionContext;

    expect(actions.map((action) => action.id)).toContain("alt-text");
    expect(wrapped?.isVisible?.(ctx(PHOTO))).toBe(false);
    expect(wrapped?.isVisible?.(ctx("asset:sha256-abc"))).toBe(true);
  });
});

describe("desktop build, remote images with the host's access", () => {
  const SECOND = "https://images.example.com/b.png";

  function fakeAccess(consent = false) {
    const loaded = new Set<string>();
    const listeners = new Set<() => void>();
    const access = {
      consent,
      refuse: false,
      asked: [] as string[],
      allows: (src: string) => access.consent || loaded.has(src),
      urlOf: (src: string) => `/_remote/doc/${encodeURIComponent(src)}`,
      allowOne: async (src: string) => {
        access.asked.push(src);
        if (access.refuse) return false;
        loaded.add(src);
        for (const listener of listeners) listener();
        return true;
      },
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      grantAll: () => {
        access.consent = true;
        for (const listener of listeners) listener();
      },
      listeners,
    };
    return access;
  }

  async function imageEditor(
    content: JSONContent[],
    access: ReturnType<typeof fakeAccess>,
  ) {
    process.env.NEXT_PUBLIC_APP_TARGET = "desktop";
    const assetKit = await importFresh<AssetKitModule>(
      "@/extensions/hyper-multimedia/asset-kit",
    );
    const kit = assetKit.AssetHyperMultimediaKit.configure({
      assets: () => null,
      remoteImages: () => access,
    });
    return createEditor(content, "desktop", [Indent], kit);
  }

  const images = () => [...dom().querySelectorAll("img")];
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("draws a placeholder with Load, named for screen readers, and fetches nothing", async () => {
    const access = fakeAccess();
    await imageEditor(
      [{ type: "image", attrs: { src: PHOTO, alt: "A lake" } }],
      access,
    );

    const [card] = placeholders();
    expect(card?.getAttribute("role")).toBe("group");
    expect(card?.getAttribute("aria-label")).toBe(
      "Image from picsum.photos: A lake",
    );
    expect(loadButton()?.textContent).toBe(REMOTE_MEDIA_COPY.load);
    expect(loadButton()?.getAttribute("aria-label")).toBe(
      "Load image from picsum.photos",
    );
    expect(loadButton()?.title).toBe(REMOTE_MEDIA_COPY.hint("picsum.photos"));
    expect(images()).toHaveLength(0);
    expect(fetchCalls).toEqual([]);
  });

  it("Load draws that image from the app origin, leaving the document and undo alone", async () => {
    const access = fakeAccess();
    const ed = await imageEditor(
      [
        { type: "image", attrs: { src: PHOTO } },
        { type: "image", attrs: { src: SECOND } },
      ],
      access,
    );
    const doc = ed.state.doc;

    loadButton(0)?.click();
    await settle();

    expect(access.asked).toEqual([PHOTO]);
    expect(images().map((img) => img.getAttribute("src"))).toEqual([
      access.urlOf(PHOTO),
    ]);
    expect(placeholders().map((card) => card.dataset.remoteMedia)).toEqual([
      "image",
    ]);
    expect(ed.state.doc).toBe(doc);
    expect(ed.getJSON().content?.[0]?.attrs?.src).toBe(PHOTO);
    expect(ed.can().undo()).toBe(false);
    expect(fetchCalls).toEqual([]);
  });

  it("the document's consent loads every remote image", async () => {
    const access = fakeAccess();
    await imageEditor(
      [
        { type: "image", attrs: { src: PHOTO } },
        { type: "image", attrs: { src: SECOND } },
        { type: "image", attrs: { src: PHOTO } },
      ],
      access,
    );
    loadButton(1)?.click();
    await settle();
    expect(images()).toHaveLength(1);

    access.grantAll();

    expect(placeholders()).toHaveLength(0);
    expect(images().map((img) => img.getAttribute("src"))).toEqual([
      access.urlOf(PHOTO),
      access.urlOf(SECOND),
      access.urlOf(PHOTO),
    ]);
  });

  it("draws allowed images at once when the document opens with consent", async () => {
    const access = fakeAccess(true);
    await imageEditor([{ type: "image", attrs: { src: PHOTO } }], access);

    expect(placeholders()).toHaveLength(0);
    expect(images()[0]?.getAttribute("src")).toBe(access.urlOf(PHOTO));
  });

  it("keeps the app-origin URL through an attribute change, and the placeholder for a new src", async () => {
    const access = fakeAccess(true);
    const ed = await imageEditor(
      [{ type: "image", attrs: { src: PHOTO, alt: "" } }],
      access,
    );
    ed.commands.command(({ tr }) => {
      tr.setNodeAttribute(0, "alt", "A lake");
      return true;
    });
    expect(images()[0]?.getAttribute("src")).toBe(access.urlOf(PHOTO));

    access.consent = false;
    ed.commands.command(({ tr }) => {
      tr.setNodeAttribute(0, "src", SECOND);
      return true;
    });
    expect(images()).toHaveLength(0);
    expect(placeholders()).toHaveLength(1);
  });

  it("a refused Load keeps the placeholder", async () => {
    const access = fakeAccess();
    access.refuse = true;
    await imageEditor([{ type: "image", attrs: { src: PHOTO } }], access);

    loadButton()?.click();
    await settle();

    expect(access.asked).toEqual([PHOTO]);
    expect(placeholders()).toHaveLength(1);
    expect(images()).toHaveLength(0);
  });

  it("Enter on a selected image placeholder loads it", async () => {
    const access = fakeAccess();
    const ed = await imageEditor(
      [{ type: "image", attrs: { src: PHOTO } }],
      access,
    );
    ed.view.dispatch(
      ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, 0)),
    );
    const doc = ed.state.doc;

    dom().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();

    expect(access.asked).toEqual([PHOTO]);
    expect(images()).toHaveLength(1);
    expect(ed.state.doc).toBe(doc);
  });

  it("isProxiedPath agrees with the shared route check", () => {
    for (const path of [
      "/_remote",
      "/_remote/",
      "/_remote/a/b",
      "/_remoteX",
      "/_asset/a",
      "/",
      "",
    ])
      expect(isProxiedPath(path)).toBe(isRemoteImagePath(path));
  });

  it("a stored copy of the route's URL is remote and never loads, even with consent", async () => {
    const access = fakeAccess(true);
    const stored = `${window.location.origin}/_remote/${"a".repeat(32)}/aGk`;
    await imageEditor(
      [
        { type: "image", attrs: { src: stored } },
        { type: "image", attrs: { src: "/_remote/x/y" } },
      ],
      access,
    );
    expect(isRemoteSrc(stored)).toBe(true);
    expect(isOnDeviceUrl(stored)).toBe(false);
    expect(placeholders()).toHaveLength(2);
    expect(loadButton(0)).toBeNull();
    expect(images()).toHaveLength(0);
    expect(fetchCalls).toEqual([]);
  });

  it("video and audio stay placeholders with no Load", async () => {
    const access = fakeAccess(true);
    await imageEditor(
      [{ type: "video", attrs: { src: "https://example.com/a.mp4" } }],
      access,
    );
    expect(placeholders()).toHaveLength(1);
    expect(loadButton()).toBeNull();
  });

  it("stops listening when the editor is destroyed", async () => {
    const access = fakeAccess();
    const ed = await imageEditor(
      [{ type: "image", attrs: { src: PHOTO } }],
      access,
    );
    expect(access.listeners.size).toBe(1);
    ed.destroy();
    editor = undefined;
    expect(access.listeners.size).toBe(0);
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
