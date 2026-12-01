import {
  HyperMultimediaKit as BaseHyperMultimediaKit,
  type HyperMultimediaKitOptions as BaseKitOptions,
} from "@docs.plus/extension-hypermultimedia";
import type { Node, NodeViewRenderer } from "@tiptap/core";
import type { Plugin } from "@tiptap/pm/state";

import {
  REMOTE_MEDIA_NODES,
  type RemoteImageAccessGetter,
  RemoteMediaLoad,
  withoutRemoteDownload,
  withRemoteGate,
} from "./remote-media-gate";

export type {
  RemoteImageAccess,
  RemoteImageAccessGetter,
} from "./remote-media-gate";

import { createXLinkCardView } from "./x-link-card";

/**
 * Kit extensions whose plugin view's `destroy` tears the media controls
 * down: `MediaResizeControls` hides the active gripper and toolbar,
 * `MediaResizeGripper` aborts a running resize drag. Both keep their state
 * per editor, outside the view object.
 */
const MEDIA_CONTROL_EXTENSIONS = new Set([
  "MediaResizeControls",
  "MediaResizeGripper",
]);

/**
 * Skips a plugin view's `destroy` when ProseMirror only rebuilds plugin
 * views. Any change to the plugin list (`registerPlugin` from a lazy
 * chunk's `BubbleMenu`, `unregisterPlugin`) destroys every plugin view and
 * creates new ones, and by then the view holds the new state, so a plugin
 * list other than the one the view was made with means a rebuild. The view
 * is destroyed for real when the view itself is (same list) or when this
 * plugin left the list. Only for views that keep nothing on the view
 * object: a skipped one is dropped without cleanup.
 */
export function keepViewOnReconfigure(plugin: Plugin): void {
  const createView = plugin.spec.view;
  if (!createView) return;
  plugin.spec.view = (editorView) => {
    const pluginView = createView(editorView);
    const { plugins } = editorView.state;
    return {
      update: (view, prevState) => pluginView.update?.(view, prevState),
      destroy: () => {
        const next = editorView.state.plugins;
        if (next === plugins || !next.includes(plugin)) pluginView.destroy?.();
      },
    };
  };
}

/**
 * The kit whose media controls survive a plugin view rebuild: a gripper on
 * the hovered image stays up, and a resize drag keeps going.
 *
 * Desktop builds (`NEXT_PUBLIC_APP_TARGET=desktop`) keep the `x` node, so
 * documents with X posts stay valid, but draw it as a static link card: no
 * X script may run in the desktop app. They also draw embeds and remote
 * images, video and audio through `remote-media-gate.ts` (OF2). The literal
 * comparison folds at build time, so the web build keeps the kit's views and
 * drops the card and the gate.
 */
const MediaKit = BaseHyperMultimediaKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((extension) => {
      if (MEDIA_CONTROL_EXTENSIONS.has(extension.name)) {
        return extension.extend({
          addProseMirrorPlugins() {
            const plugins = this.parent?.() ?? [];
            plugins.forEach(keepViewOnReconfigure);
            return plugins;
          },
        });
      }
      if (process.env.NEXT_PUBLIC_APP_TARGET === "desktop") {
        if (extension.name === "x") {
          // Loaded here, not by the card module: a static stylesheet import
          // survives tree shaking and would ship the card's CSS to the web.
          void import("./x-link-card.scss");
          return extension.extend({ addNodeView: () => createXLinkCardView });
        }
        if (REMOTE_MEDIA_NODES.has(extension.name)) {
          void import("./remote-media.scss");
          return (extension as Node).extend({
            addNodeView() {
              return withRemoteGate(this.parent?.() as NodeViewRenderer);
            },
          });
        }
      }
      return extension;
    });
  },
});

/**
 * `HyperMultimediaKit` for the editor. On desktop a document opens without
 * reaching the network: embeds and remote media wait for a Load click (the
 * plugin holds what was loaded), and Download never fetches a remote src.
 * `remoteImages` (desktop documents) lets remote images load once the user
 * agrees. The web build gets `MediaKit` itself.
 */
export const HyperMultimediaKit =
  process.env.NEXT_PUBLIC_APP_TARGET === "desktop"
    ? MediaKit.extend<
        BaseKitOptions & { remoteImages: RemoteImageAccessGetter | null }
      >({
        addOptions() {
          return {
            ...(this.parent?.() as BaseKitOptions),
            remoteImages: null,
          };
        },
        addStorage() {
          const storage = this.parent?.() ?? {};
          storage.mediaActions = withoutRemoteDownload(storage.mediaActions);
          return storage;
        },
        addExtensions() {
          // Read on each use: the getter follows the open document.
          const images: RemoteImageAccessGetter = () =>
            this.options.remoteImages?.() ?? null;
          return [
            ...(this.parent?.() ?? []),
            RemoteMediaLoad.configure({ images }),
          ];
        },
      })
    : MediaKit;
