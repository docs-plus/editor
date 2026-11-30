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
 *   origin) draw a placeholder naming the host, with no Load: the desktop
 *   CSP (`img-src 'self'`, `media-src 'self'`) refuses them anyway. The
 *   per-document "Load images" consent and how it is served are P2.9b's.
 *   `asset:`, `data:`, `blob:` and same-origin srcs draw as before.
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

import { t } from "@/lib/i18n/t-core";

import { applyMediaLayout, element, lucideIcon } from "./stand-in-dom";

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
    return (
      !ON_DEVICE.has(url.protocol) && url.origin !== window.location.origin
    );
  } catch {
    return true;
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

// Pure: the web build imports this module but drops everything in it.
const loadKey = /* @__PURE__ */ new PluginKey<LoadState>("remoteMediaLoad");

/**
 * Holds the embed srcs the user loaded, and a spec-only node decoration on
 * each embed showing one, so their placeholders get an `update` call and
 * rebuild as the kit's view. Its view keeps the gate's node views on the
 * editor (`keepGatedNodeViews`).
 */
function remoteMediaPlugin(editor: Editor): Plugin<LoadState> {
  return new Plugin<LoadState>({
    key: loadKey,
    // Plugin views start with the EditorView, before React can unmount it.
    view: (view) => {
      keepGatedNodeViews(editor, view);
      return {};
    },
    state: {
      init: () => ({
        srcs: new Set(),
        deco: DecorationSet.empty,
        userSelected: false,
      }),
      apply: (tr, value) => {
        const deco = value.deco.map(tr.mapping, tr.doc);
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
      handleKeyDown: (view, event) => loadSelectedEmbed(view, event),
    },
  });
}

/**
 * The load plugin, ahead of the editing keymaps (priority 1000), so Enter
 * or Space on a selected embed placeholder loads it instead of splitting
 * or replacing it. The desktop kit adds it; pure, so the web build drops it.
 */
export const RemoteMediaLoad = /* @__PURE__ */ Extension.create({
  name: "remoteMediaLoad",
  priority: 1000,
  addProseMirrorPlugins() {
    return [remoteMediaPlugin(this.editor)];
  },
});

/**
 * Enter or Space on a selected embed placeholder loads it, as its button
 * does (the button itself is not in the tab order of a contenteditable).
 * Only when the user selected it: an embed just pasted or inserted is left
 * selected too, and Enter there starts the next line. Offline, or with a
 * modifier, the key keeps its editing meaning.
 */
function loadSelectedEmbed(view: EditorView, event: KeyboardEvent): boolean {
  if (event.key !== "Enter" && event.key !== " ") return false;
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
    return false;
  }
  if (event.isComposing || !isOnline()) return false;
  const { selection } = view.state;
  if (!(selection instanceof NodeSelection)) return false;
  if (!loadKey.getState(view.state)?.userSelected) return false;
  const { node } = selection;
  if (!(node.type.name in EMBEDS) || mayDraw(node, view.state)) return false;
  loadRemoteMedia(view, node.attrs.src as string);
  return true;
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
function mayDraw(node: PMNode, state: EditorState): boolean {
  const { src } = node.attrs;
  return (
    !isRemoteSrc(src) || (node.type.name in EMBEDS && isLoaded(state, src))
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
  view: EditorView,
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
    if (!button.disabled) loadRemoteMedia(view, src);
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
function placeholderView({ node, view }: NodeViewRendererProps) {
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
    const load = loadButton(embed, src, view);
    frame.append(load.button);
    destroy = load.destroy;
  } else {
    const title = REMOTE_MEDIA_COPY.from(FILES[node.type.name] ?? "", host);
    const alt = typeof node.attrs.alt === "string" ? node.attrs.alt : "";
    icon.append(lucideIcon(IMAGE_OFF_PATHS, 18));
    body.append(element("span", "remote-media__title", title));
    if (alt) body.append(element("span", "remote-media__url", alt));
    dom.setAttribute("role", "img");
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
      if (mayDraw(next, view.state)) return false;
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
    if (!mayDraw(props.node, props.view.state)) return placeholderView(props);
    const view = stock(props);
    const { update } = view;
    let src = props.node.attrs.src;
    view.update = (next, ...rest) => {
      if (next.attrs.src !== src && !mayDraw(next, props.view.state)) {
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
