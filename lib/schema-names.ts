/** y-prosemirror stores overlapping marks under `<name>--<8-char hash>`. */
export const HASHED_MARK_SUFFIX = /--[a-zA-Z0-9+/=]{8}$/;

/** Mark name of a stored Yjs text attribute key, without the hash suffix. */
export function markNameFromKey(key: string): string {
  return key.replace(HASHED_MARK_SUFFIX, "");
}

/** Marks stored by earlier releases; the renamer still migrates them on load. */
export const LEGACY_MARK_NAMES = ["link", "code"] as const;

/** Every node the editor schema can write. Keep in sync with `schema-snapshot.json`. */
export const SCHEMA_NODE_NAMES: ReadonlySet<string> = new Set([
  "audio",
  "blockquote",
  "bulletList",
  "codeBlock",
  "doc",
  "hardBreak",
  "heading",
  "horizontalRule",
  "image",
  "imageUpload",
  "listItem",
  "loom",
  "orderedList",
  "paragraph",
  "soundcloud",
  "spotify",
  "table",
  "tableCell",
  "tableHeader",
  "tableRow",
  "taskItem",
  "taskList",
  "text",
  "vimeo",
  "video",
  "x",
  "youtube",
]);

/**
 * Nodes only library documents hold: the smart chip (search-linking §4.2a),
 * from the library host's schema (`tests/fixtures/schema-snapshot-host.json`).
 * Local imports accept them (`import-guard.ts`); the sandbox's Hocus never
 * does, so a hostile update can't freeze `playground` with one. Shares get
 * them through the share schema floor (P4.2).
 */
export const LIBRARY_NODE_NAMES: ReadonlySet<string> = new Set(["docChip"]);

/**
 * Every mark the editor schema can write, plus legacy marks. New marks are
 * added with the server half of the release that ships them, deployed
 * before its clients: allowing a name earlier lets anyone freeze documents
 * for every client that does not know it. `textColor` and `fontSize` shipped
 * with the server half of release N+1 (spec §3.1), together with
 * `SCHEMA_FLOOR = 2`, so no client that drops them can connect.
 */
export const SCHEMA_MARK_NAMES: ReadonlySet<string> = new Set([
  "bold",
  "fontSize",
  "highlight",
  "hyperlink",
  "inlineCode",
  "italic",
  "strike",
  "subscript",
  "superscript",
  "textColor",
  "underline",
  ...LEGACY_MARK_NAMES,
]);

/**
 * The client schema (`CLIENT_SCHEMA`) that first knows each node or mark
 * name; a name not listed is known since 1. A live share keeps to the
 * names its schema floor knows (plan §6 "Schema floor for shares", P4.6),
 * so a collaborator on an older build never meets one it can't read and
 * never freezes. A new name is listed here with the `CLIENT_SCHEMA` bump
 * that ships it.
 */
export const SCHEMA_NAME_SINCE: Readonly<Record<string, number>> = {
  // The smart toolbar's marks (release N+1, spec §3.1).
  fontSize: 2,
  textColor: 2,
};

/** Whether a client at `schema` knows the node or mark `name`. */
export function isKnownAt(name: string, schema: number): boolean {
  return (SCHEMA_NAME_SINCE[name] ?? 1) <= schema;
}

/**
 * Whether a `Y.XmlElement` may carry the node name `name`. `text` never may:
 * y-prosemirror stores text as `Y.XmlText`, and a window's schema repair
 * deletes a `text` element, so allowing one lets Hocus's table fill and the
 * repaired document disagree (#450 review).
 *
 * `floor`: a share's schema floor; names the floor doesn't know are
 * refused too. Without it, every element name the schema knows is allowed.
 */
export function isAllowedNodeName(
  name: string,
  floor = Number.POSITIVE_INFINITY,
): boolean {
  return (
    name !== "text" && SCHEMA_NODE_NAMES.has(name) && isKnownAt(name, floor)
  );
}

export function isAllowedMarkKey(
  key: string,
  floor = Number.POSITIVE_INFINITY,
): boolean {
  const name = markNameFromKey(key);
  return SCHEMA_MARK_NAMES.has(name) && isKnownAt(name, floor);
}
