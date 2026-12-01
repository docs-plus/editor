/**
 * Remote media on desktop (offline data-model revision §7.1 OF2; plan §7
 * privacy: opening a document reaches the network only by a user action).
 * Desktop builds only: `hyper-multimedia-kit.ts` wires it in a branch the
 * web build folds away.
 *
 * - **Embeds** (YouTube, Vimeo, Loom, SoundCloud, Spotify) draw a
 *   placeholder card with a Load button. Load allows that URL for the rest
 *   of the editor's life (every copy of it in the document loads), and the
 *   kit's own player replaces the card. Offline, the button reads "Connect
 *   to load" and waits for the network.
 * - **Remote images, video and audio** (an `http(s)` src off the app's
 *   origin) draw a placeholder naming the host: the desktop CSP
 *   (`img-src 'self'`, `media-src 'self'`) refuses them anyway. With a
 *   host's {@link RemoteImageAccess} (desktop documents), an image's
 *   placeholder has a Load button (that image, for the window's session)
 *   and the document's "Load Images" consent loads every image. A loaded
 *   image draws from the app origin (`access.urlOf`), where main fetches it
 *   after checking the same consent; the document keeps the remote src.
 *   Video and audio stay placeholders. `asset:`, `data:`, `blob:` and
 *   same-origin srcs draw as before.
 * - **No action fetches a remote src:** Download is hidden for one
 *   (`withoutRemoteDownload`), since the kit's Download `fetch`es the src.
 *
 * Loading is a meta-only transaction outside history: no step, so no Yjs
 * update, no undo entry and no change to the document or its HTML.
 *
 * The node views stay through Tiptap's unmount (`keepGatedNodeViews`), which
 * would otherwise redraw the page from `renderHTML`, iframes and all.
 */
import type {
  MediaAction,
  MediaActionsResolver,
} from "@docs.plus/extension-hypermultimedia";
import {
  type Editor,
  Extension,
  type NodeViewRenderer,
  type NodeViewRendererProps,
} from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import {
  type EditorState,
  NodeSelection,
  Plugin,
  PluginKey,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

import { announce } from "@/lib/announce";
import { t } from "@/lib/i18n/t-core";

import { applyMediaLayout, element, lucideIcon } from "./stand-in-dom";

/**
 * What a host with remote images gives the gate, per document (desktop:
 * `components/desktop/desktop-remote-images.ts`). Without one, remote
 * images stay placeholders with no Load.
 */
export interface RemoteImageAccess {
  /** Whether `src` may load now: the document's consent, or its Load. */
  allows(src: string): boolean;
  /** The same-origin URL the app serves `src` from once allowed. */
  urlOf(src: string): string;
  /** Load on one image; resolves false when it was refused. */
  allowOne(src: string): Promise<boolean>;
  /** Calls `listener` whenever what `allows` answers may have changed. */
  subscribe(listener: () => void): () => void;
}

/** Reads the open document's access; null where images never load. */
export type RemoteImageAccessGetter = () => RemoteImageAccess | null;

/** Embed nodes, by the name the card shows (getters: read at draw time). */
const EMBEDS: Readonly<Record<string, string>> = {
  get youtube() {
    return t("core.media.youtube", "YouTube video");
  },
  get vimeo() {
    return t("core.media.vimeo", "Vimeo video");
  },
  get loom() {
    return t("core.media.loom", "Loom video");
  },
  get soundcloud() {
    return t("core.media.soundcloud", "SoundCloud audio");
  },
  get spotify() {
    return t("core.media.spotify", "Spotify audio");
  },
};

/** File nodes whose src may be a URL, by the word the placeholder uses. */
const FILES: Readonly<Record<string, string>> = {
  get image() {
    return t("core.media.image", "Image");
  },
  get video() {
    return t("core.media.video", "Video");
  },
  get audio() {
    return t("core.media.audio", "Audio");
  },
};

export const REMOTE_MEDIA_COPY = {
  get load() {
    return t("core.media.load", "Load");
  },
  get offline() {
    return t("core.media.offline", "Connect to load");
  },
  /** The button's accessible name, matching its visible text. */
  loadLabel: (kind: string, host: string, online: boolean) =>
    online
      ? t("core.media.loadFrom", "Load {kind} from {host}", { kind, host })
      : t("core.media.offlineFrom", "Connect to load {kind} from {host}", {
          kind,
          host,
        }),
  /** On the Load button: what loading tells the host. */
  hint: (host: string) =>
    t("core.media.hint", "Loading it tells {host} you opened this document.", {
      host,
    }),
  from: (kind: string, host: string) =>
    t("core.media.from", "{kind} from {host}", { kind, host }),
  loadFailed: (host: string) =>
    t("core.media.loadFailed", "Couldn't load the image from {host}.", {
      host,
    }),
};

/** Node names the gate draws (`hyper-multimedia-kit.ts` wraps these). */
export const REMOTE_MEDIA_NODES: ReadonlySet<string> = new Set([
  ...Object.keys(EMBEDS),
  ...Object.keys(FILES),
]);

/** Schemes that never leave the device. */
const ON_DEVICE = new Set(["data:", "blob:", "asset:"]);

/**
 * Whether drawing `src` would reach another host. Fails closed: anything
 * that is not a `data:`, `blob:` or `asset:` src, or a URL on the app's own
 * origin, counts as remote, an unparsable one included. An empty src is
 * neither (nothing to draw). `isOnDeviceUrl` in `asset-media-actions.ts`
 * is its complement; a unit test keeps the two in step.
 */
export function isRemoteSrc(src: unknown): src is string {
  if (typeof src !== "string" || !src.trim()) return false;
  try {
    const url = new URL(src.trim(), window.location.href);
    if (ON_DEVICE.has(url.protocol)) return false;
    return url.origin !== window.location.origin || isProxiedPath(url.pathname);
  } catch {
    return true;
  }
}

/**
 * Whether a path is main's remote image route (`/_remote/…`). The editor
 * chunk imports nothing from `lib/assets/` (the sandbox carries no image
 * store code), so this mirrors `isRemoteImagePath`; a unit test keeps the
 * two in step.
 */
export function isProxiedPath(pathname: string): boolean {
  return pathname === "/_remote" || pathname.startsWith("/_remote/");
}

/**
 * Whether `src` is a stored copy of main's remote image route on the app's
 * origin. A document src never names it legitimately (a loaded image keeps
 * its remote src; the route's URL is only ever drawn), so a stored one is
 * remote and never loads: it would borrow another document's consent.
 */
function isProxiedSrc(src: string): boolean {
  try {
    const url = new URL(src.trim(), window.location.href);
    return url.origin === window.location.origin && isProxiedPath(url.pathname);
  } catch {
    return false;
  }
}

/** The host a src names, for display. */
function hostOf(src: string): string {
  try {
    return new URL(src).host.replace(/^www\./, "") || src;
  } catch {
    return src;
  }
}

/** Host, path and query, for display. */
function labelOf(src: string): string {
  try {
    const url = new URL(src);
    const path = `${url.pathname}${url.search}`.replace(/\/$/, "");
    return `${url.host.replace(/^www\./, "")}${path}`;
  } catch {
    return src;
  }
}

type LoadState = {
  srcs: ReadonlySet<string>;
  deco: DecorationSet;
  /**
   * Whether the user moved the selection to where it is (a click or an
   * arrow key: a selection-only transaction). False once the document
   * changes, so an embed an insert or paste left selected keeps Enter's
   * editing meaning.
   */
  userSelected: boolean;
};
type LoadSpec = { remoteMediaLoaded: string };
/** Marks remote images whose access changed, so their views redraw. */
type ImagesSpec = { remoteImages: number };

/** Meta: the host's access changed (a Load, the document's consent). */
const IMAGES_CHANGED = "remoteImagesChanged";
let imagesRev = 0;

/**
 * Redecorates every remote image, with an attribute that changes each time:
 * ProseMirror calls a node view's `update` only when its node or its outer
 * decorations' attributes change, and the placeholder then rebuilds as the
 * loaded view (or back).
 */
function redecorateImages(deco: DecorationSet, doc: PMNode): DecorationSet {
  imagesRev += 1;
  const stale = deco.find(
    undefined,
    undefined,
    (spec) => (spec as Partial<ImagesSpec>).remoteImages !== undefined,
  );
  const fresh: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "image" && isRemoteSrc(node.attrs.src)) {
      fresh.push(
        Decoration.node(
          pos,
          pos + node.nodeSize,
          { "data-remote-images": String(imagesRev) },
          { remoteImages: imagesRev } satisfies ImagesSpec,
        ),
      );
    }
  });
  return deco.remove(stale).add(doc, fresh);
}

// Pure: the web build imports this module but drops everything in it.
const loadKey = /* @__PURE__ */ new PluginKey<LoadState>("remoteMediaLoad");

/**
 * Holds the embed srcs the user loaded, and a spec-only node decoration on
 * each embed showing one, so their placeholders get an `update` call and
 * rebuild as the kit's view. Its view keeps the gate's node views on the
 * editor (`keepGatedNodeViews`).
 */
function remoteMediaPlugin(
  editor: Editor,
  images: RemoteImageAccessGetter | null,
): Plugin<LoadState> {
  return new Plugin<LoadState>({
    key: loadKey,
    // Plugin views start with the EditorView, before React can unmount it.
    view: (view) => {
      keepGatedNodeViews(editor, view);
      const stop = images?.()?.subscribe(() => {
        if (!view.isDestroyed)
          view.dispatch(
            view.state.tr
              .setMeta(IMAGES_CHANGED, true)
              .setMeta("addToHistory", false),
          );
      });
      return { destroy: stop };
    },
    state: {
      init: () => ({
        srcs: new Set(),
        deco: DecorationSet.empty,
        userSelected: false,
      }),
      apply: (tr, value) => {
        let deco = value.deco.map(tr.mapping, tr.doc);
        if (tr.getMeta(IMAGES_CHANGED)) deco = redecorateImages(deco, tr.doc);
        const userSelected = tr.docChanged
          ? false
          : tr.selectionSet || value.userSelected;
        const src = tr.getMeta(loadKey) as string | undefined;
        if (src === undefined || value.srcs.has(src)) {
          return deco === value.deco && userSelected === value.userSelected
            ? value
            : { ...value, deco, userSelected };
        }
        const loaded: Decoration[] = [];
        tr.doc.descendants((node, pos) => {
          if (node.attrs.src === src && node.type.name in EMBEDS) {
            loaded.push(
              Decoration.node(pos, pos + node.nodeSize, {}, {
                remoteMediaLoaded: src,
              } satisfies LoadSpec),
            );
          }
        });
        return {
          srcs: new Set([...value.srcs, src]),
          deco: deco.add(tr.doc, loaded),
          userSelected,
        };
      },
    },
    props: {
      decorations: (state) => loadKey.getState(state)?.deco,
      handleKeyDown: (view, event) => loadSelected(editor, view, event),
    },
  });
}

/**
 * The load plugin, ahead of the editing keymaps (priority 1000), so Enter
 * or Space on a selected embed placeholder loads it instead of splitting
 * or replacing it. The desktop kit adds it; pure, so the web build drops it.
 */
export const RemoteMediaLoad = /* @__PURE__ */ Extension.create<{
  /** The open document's remote images (desktop documents), if any. */
  images: RemoteImageAccessGetter | null;
}>({
  name: "remoteMediaLoad",
  priority: 1000,
  addOptions: () => ({ images: null }),
  addProseMirrorPlugins() {
    return [remoteMediaPlugin(this.editor, this.options.images)];
  },
});

/**
 * The host's access for `editor`'s open document, if any. Read from the
 * extension's options, not plugin state: Tiptap draws the first node views
 * before it adds the plugins.
 */
function imageAccess(editor: Editor): RemoteImageAccess | null {
  const extension = editor.extensionManager.extensions.find(
    (candidate) => candidate.name === "remoteMediaLoad",
  );
  const getter = (extension?.options as { images?: RemoteImageAccessGetter })
    ?.images;
  return getter?.() ?? null;
}

/**
 * Enter or Space on a selected embed placeholder, or a remote image's when
 * the host gives access, loads it, as its button does (the button itself is
 * not in the tab order of a contenteditable).
 * Only when the user selected it: an embed just pasted or inserted is left
 * selected too, and Enter there starts the next line. Offline, or with a
 * modifier, the key keeps its editing meaning.
 */
function loadSelected(
  editor: Editor,
  view: EditorView,
  event: KeyboardEvent,
): boolean {
  if (event.key !== "Enter" && event.key !== " ") return false;
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
    return false;
  }
  if (event.isComposing || !isOnline()) return false;
  const { selection } = view.state;
  if (!(selection instanceof NodeSelection)) return false;
  if (!loadKey.getState(view.state)?.userSelected) return false;
  const { node } = selection;
  if (mayDraw(node, view.state, editor)) return false;
  const src = node.attrs.src as string;
  if (node.type.name in EMBEDS) {
    loadRemoteMedia(view, src);
    return true;
  }
  const access =
    node.type.name === "image" && !isProxiedSrc(src)
      ? imageAccess(editor)
      : null;
  if (!access) return false;
  void loadImage(access, src);
  return true;
}

/** Load on one remote image; says so when main refused it. */
async function loadImage(
  access: RemoteImageAccess,
  src: string,
): Promise<void> {
  if (!(await access.allowOne(src).catch(() => false)))
    announce(REMOTE_MEDIA_COPY.loadFailed(hostOf(src)));
}

/** Whether the user loaded the embed `src` in this editor. */
function isLoaded(state: EditorState, src: unknown): boolean {
  return (
    typeof src === "string" && (loadKey.getState(state)?.srcs.has(src) ?? false)
  );
}

/** Allows the embed `src` and redraws every embed showing it. */
function loadRemoteMedia(view: EditorView, src: string): void {
  view.dispatch(
    view.state.tr.setMeta(loadKey, src).setMeta("addToHistory", false),
  );
}

/** Whether `node` may draw its kit view now. */
function mayDraw(node: PMNode, state: EditorState, editor: Editor): boolean {
  const { src } = node.attrs;
  if (!isRemoteSrc(src)) return true;
  if (node.type.name in EMBEDS) return isLoaded(state, src);
  return (
    node.type.name === "image" &&
    !isProxiedSrc(src) &&
    (imageAccess(editor)?.allows(src) ?? false)
  );
}

/** lucide `circle-play`. */
const PLAY_PATHS = [
  "M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20",
  "m10 8 6 4-6 4Z",
];
/** lucide `image-off`. */
const IMAGE_OFF_PATHS = [
  "M2 2l20 20",
  "M10.41 10.41a2 2 0 1 1-2.83-2.83",
  "M13.5 13.5 6 21",
  "M18 12l3 3",
  "M3.59 3.59A1.99 1.99 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.55 0 1.052-.22 1.41-.59",
  "M21 15V5a2 2 0 0 0-2-2H9",
];

const isOnline = () => navigator.onLine !== false;

/** The Load button: disabled with "Connect to load" while offline. */
function loadButton(
  kind: string,
  src: string,
  load: () => void,
): { button: HTMLButtonElement; destroy: () => void } {
  const host = hostOf(src);
  const button = element("button", "remote-media__load");
  button.type = "button";
  button.title = REMOTE_MEDIA_COPY.hint(host);
  const sync = () => {
    const online = isOnline();
    button.disabled = !online;
    button.textContent = online
      ? REMOTE_MEDIA_COPY.load
      : REMOTE_MEDIA_COPY.offline;
    button.setAttribute(
      "aria-label",
      REMOTE_MEDIA_COPY.loadLabel(kind, host, online),
    );
  };
  sync();
  button.addEventListener("click", () => {
    if (!button.disabled) load();
  });
  window.addEventListener("online", sync);
  window.addEventListener("offline", sync);
  return {
    button,
    destroy: () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    },
  };
}

/** The placeholder for a remote src the kit's view would load. */
function placeholderView({ node, view, editor }: NodeViewRendererProps) {
  const src = node.attrs.src as string;
  const embed = EMBEDS[node.type.name];
  const host = hostOf(src);
  const dom = element("div", "remote-media");
  dom.contentEditable = "false";
  dom.dataset.remoteMedia = node.type.name;
  const frame = element("div", "remote-media__frame");
  dom.append(frame);
  const icon = element("span", "remote-media__icon");
  const body = element("div", "remote-media__body");
  frame.append(icon, body);

  let destroy: (() => void) | undefined;
  if (embed) {
    icon.append(lucideIcon(PLAY_PATHS, 18));
    body.append(
      element("span", "remote-media__title", embed),
      element("span", "remote-media__url", labelOf(src)),
    );
    const load = loadButton(embed, src, () => loadRemoteMedia(view, src));
    frame.append(load.button);
    destroy = load.destroy;
  } else {
    const kind = FILES[node.type.name] ?? "";
    const title = REMOTE_MEDIA_COPY.from(kind, host);
    const alt = typeof node.attrs.alt === "string" ? node.attrs.alt : "";
    icon.append(lucideIcon(IMAGE_OFF_PATHS, 18));
    body.append(element("span", "remote-media__title", title));
    if (alt) body.append(element("span", "remote-media__url", alt));
    const access =
      node.type.name === "image" && !isProxiedSrc(src)
        ? imageAccess(editor)
        : null;
    if (access) {
      // A group, not role=img: an image role hides the Load button from
      // screen readers.
      dom.setAttribute("role", "group");
      const load = loadButton(kind.toLowerCase(), src, () => {
        void loadImage(access, src);
      });
      frame.append(load.button);
      destroy = load.destroy;
    } else {
      dom.setAttribute("role", "img");
    }
    dom.setAttribute(
      "aria-label",
      alt ? t("core.media.alt", "{title}: {alt}", { title, alt }) : title,
    );
  }
  let current = node;
  applyMediaLayout(dom, current.attrs, "width");

  return {
    dom,
    update: (next: PMNode) => {
      if (next.type !== current.type || next.attrs.src !== src) return false;
      // The file placeholder shows the alt text: rebuild it to redraw.
      if (!embed && next.attrs.alt !== current.attrs.alt) return false;
      // Loaded: rebuild as the kit's view (the factory now allows it).
      if (mayDraw(next, view.state, editor)) return false;
      applyMediaLayout(dom, next.attrs, "width");
      current = next;
      return true;
    },
    // The Load button's events are the button's; the rest are the editor's
    // (a click selects the node, as on an image).
    stopEvent: (event: Event) =>
      event.target instanceof Element &&
      event.target.closest(".remote-media__load") !== null,
    ignoreMutation: () => true,
    destroy,
  };
}

/**
 * The node view for `stock`'s node: the kit's view when its src stays on
 * the device or the user loaded the embed, else the placeholder. The kit's
 * view rebuilds, rather than updating in place, when its src changes to one
 * it may not draw (Replace URL, a collaborator's edit).
 */
export function withRemoteGate(stock: NodeViewRenderer): NodeViewRenderer {
  return (props) => {
    const { editor } = props;
    if (!mayDraw(props.node, props.view.state, editor))
      return placeholderView(props);
    // Allowed by now, so a remote image here is one the host lets load.
    const { node } = props;
    const access =
      node.type.name === "image" && isRemoteSrc(node.attrs.src)
        ? imageAccess(editor)
        : null;
    if (access) return loadedImageView(stock, props, access);
    const view = stock(props);
    const { update } = view;
    let src = props.node.attrs.src;
    view.update = (next, ...rest) => {
      if (next.attrs.src !== src && !mayDraw(next, props.view.state, editor)) {
        return false;
      }
      if (!update?.call(view, next, ...rest)) return false;
      src = next.attrs.src;
      return true;
    };
    return view;
  };
}

/**
 * A remote image the host allows, drawn by the kit's view from the app
 * origin (`access.urlOf`): the view is fed the node with that URL as its
 * src, on creation and on every update, so a resize or alt edit never
 * rebuilds it. It rebuilds when the src changes or stops being allowed.
 */
function loadedImageView(
  stock: NodeViewRenderer,
  props: NodeViewRendererProps,
  access: RemoteImageAccess,
) {
  const { node } = props;
  const src = node.attrs.src as string;
  const url = access.urlOf(src);
  const withUrl = (next: PMNode) =>
    next.type.create({ ...next.attrs, src: url }, next.content, next.marks);
  const view = stock({
    ...props,
    node: withUrl(node),
    HTMLAttributes: { ...props.HTMLAttributes, src: url },
  });
  const { update } = view;
  view.update = (next, ...rest) =>
    next.type === node.type &&
    next.attrs.src === src &&
    access.allows(src) &&
    (update?.call(view, withUrl(next), ...rest) ?? false);
  return view;
}

/**
 * The kit's media actions without Download for a remote src: the kit's
 * Download `fetch`es the src from the renderer. View original stays (it
 * opens the system browser, the user's explicit choice).
 */
export function withoutRemoteDownload(
  resolver: MediaActionsResolver | undefined,
): MediaActionsResolver {
  return (defaults, context) =>
    (resolver?.(defaults, context) ?? defaults).map(
      (action): MediaAction =>
        action.id === "download"
          ? {
              ...action,
              isVisible: (ctx) =>
                !isRemoteSrc(ctx.attrs.src) &&
                (action.isVisible?.(ctx) ?? true),
            }
          : action,
    );
}

const patched = /* @__PURE__ */ new WeakSet<EditorView>();

/**
 * Keeps the gate's node views whenever the editor's node views are replaced.
 * Tiptap's `EditorContent` clears them all when it unmounts (closing or
 * switching a document, React's dev double mount) while the editor's DOM is
 * still in the page, so ProseMirror would redraw every media node from
 * `renderHTML`: a live iframe for each embed and an `<img>` for each remote
 * image. Other node views are cleared as before. Once per view.
 */
function keepGatedNodeViews(editor: Editor, view: EditorView): void {
  if (patched.has(view)) return;
  patched.add(view);
  const setProps = view.setProps.bind(view);
  view.setProps = (props) => {
    if (!props.nodeViews) return setProps(props);
    const gated = Object.entries(editor.extensionManager.nodeViews).filter(
      ([name]) => REMOTE_MEDIA_NODES.has(name),
    );
    setProps({
      ...props,
      nodeViews: { ...Object.fromEntries(gated), ...props.nodeViews },
    });
  };
}
