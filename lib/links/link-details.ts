/**
 * What the link card shows besides a link's state (search-linking §4.5):
 * the folder path, the Modified date and `docs.snippet`, read locally from
 * the index snapshot the renderer already holds. No network, ever.
 *
 * A host whose snapshot leaves the snippet out (desktop loads snippets
 * lazily, offline revision §3.5) or that can name a closed document's
 * heading passes `peek`, which fills the gaps from local storage.
 */
import { folderPath, indexFolders } from "@/lib/library/folder-rules";
import type { LinkDetails } from "@/lib/links/link-card";
import type { LinkIndexSnapshot, LinkState } from "@/lib/links/resolve";

/** What `peek` may add; both fields optional. */
export interface LinkPeek {
  readonly snippet?: string;
  readonly heading?: string | null;
}

export type PeekLink = (
  docId: string,
  tocId: string | null,
) => Promise<LinkPeek | null>;

/** The details the snapshot holds for a link's target (sync). */
export function snapshotDetails(
  snapshot: LinkIndexSnapshot,
  state: LinkState,
): LinkDetails | null {
  if (state.state !== "resolves" && state.state !== "in_trash") return null;
  const entry =
    snapshot.items.find((doc) => doc.id === state.docId) ??
    snapshot.trashed?.find((doc) => doc.id === state.docId);
  const path =
    state.state === "resolves"
      ? state.path
      : folderPath(
          indexFolders(snapshot.folders ?? []),
          entry?.folderId ?? null,
        ).map((folder) => folder.name);
  return {
    path,
    modifiedAt: entry?.modifiedAt,
    snippet: entry?.snippet,
    heading: null,
  };
}

/** The snapshot's details, completed by `peek` when it has more. */
export async function linkDetails(
  snapshot: LinkIndexSnapshot,
  state: LinkState,
  peek?: PeekLink,
): Promise<LinkDetails | null> {
  const base = snapshotDetails(snapshot, state);
  if (
    !base ||
    !peek ||
    (state.state !== "resolves" && state.state !== "in_trash")
  ) {
    return base;
  }
  const needsSnippet = base.snippet === undefined;
  const needsHeading = state.tocId !== null;
  if (!needsSnippet && !needsHeading) return base;
  const more = await peek(state.docId, state.tocId).catch(() => null);
  if (!more) return base;
  return {
    ...base,
    snippet: base.snippet ?? more.snippet,
    heading: more.heading ?? base.heading,
  };
}
