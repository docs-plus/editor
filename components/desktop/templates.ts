/**
 * Templates on desktop (onboarding design §3, TM1): New from Template and
 * Save as Template. A lazy desktop module; the editor chunk carries none of
 * it. Templates are library rows with `kind = 'template'`; making a
 * document from one builds a new Y.Doc from its content (never shares
 * one), with the heading ids removed and `{{date}}`, `{{date:iso}}` and
 * `{{time}}` filled, then copies its tags.
 */
import type { JSONContent } from "@tiptap/core";

import { announce } from "@/lib/announce";
import { yDocToJSON } from "@/lib/headless/headless-schema";
import { HINT_COPY, showHintOnce } from "@/lib/hints";
import type { DocSession } from "@/lib/platform/doc-session";
import type {
  DocumentEntry,
  LibraryIndex,
} from "@/lib/platform/document-index";
import { rememberTemplateUse, starterKey } from "@/lib/templates/recent";

export { readRecentTemplates } from "@/lib/templates/recent";

import { starterById } from "@/lib/templates/starters";
import { instantiateTemplate, titleOf } from "@/lib/templates/variables";

import { loadThrough } from "./desktop-shell";
import { writeInto } from "./playground";

/** A template to make a document from: a starter, or one of yours. */
export type TemplateSource =
  | { kind: "starter"; id: string }
  | { kind: "template"; id: string };

export type TemplateDeps = {
  session: DocSession;
  index: LibraryIndex;
  /** Resolves once the index's accepted writes reached storage. */
  written(): Promise<void>;
};

/** A document's (or template's) content, read through the session. */
export async function readContent(
  session: DocSession,
  id: string,
): Promise<JSONContent | null> {
  const opened = await loadThrough(session, id);
  if (!opened.ok) return null;
  try {
    return yDocToJSON(opened.handle.doc);
  } catch {
    return null;
  } finally {
    opened.handle.release();
  }
}

/** The source's content as it is stored (variables not filled yet). */
export async function templateContent(
  deps: TemplateDeps,
  source: TemplateSource,
): Promise<JSONContent | null> {
  if (source.kind === "starter") return starterById(source.id)?.build() ?? null;
  return readContent(deps.session, source.id);
}

/** Writes `json` into a just-listed, empty document and saves it. */
async function fill(
  deps: TemplateDeps,
  id: string,
  json: JSONContent,
): Promise<boolean> {
  await deps.written().catch(() => undefined);
  const opened = await loadThrough(deps.session, id);
  if (!opened.ok) return false;
  try {
    writeInto(opened.handle.doc, json);
    await opened.handle.flush();
    return true;
  } catch {
    return false;
  } finally {
    opened.handle.release();
  }
}

function copyTags(
  index: LibraryIndex,
  from: DocumentEntry | undefined,
  to: string,
) {
  for (const tagId of from?.tagIds ?? []) index.addTag(to, tagId);
}

/**
 * New from Template (§3.5): a new document in `folderId` (the focused
 * folder, else the root), filled for `now`. Resolves with its id, or null
 * (the pill has said why).
 */
export async function createFromTemplate(
  deps: TemplateDeps,
  source: TemplateSource,
  folderId: string | null,
  now = new Date(),
): Promise<string | null> {
  const stored = await templateContent(deps, source);
  if (!stored) {
    announce("Couldn't read that template.");
    return null;
  }
  const json = instantiateTemplate(stored, now);
  const entry = deps.index.create({ title: titleOf(json), folderId });
  if (!entry || !(await fill(deps, entry.id, json))) {
    announce("Couldn't create a document from that template.");
    return null;
  }
  if (source.kind === "template")
    copyTags(
      deps.index,
      deps.index.snapshot().templates?.find((t) => t.id === source.id),
      entry.id,
    );
  rememberTemplateUse(
    source.kind === "starter" ? starterKey(source.id) : source.id,
  );
  return entry.id;
}

/** `json` with its title heading's text replaced by `title`. */
export function withTitle(json: JSONContent, title: string): JSONContent {
  const [first, ...rest] = json.content ?? [];
  const titled: JSONContent = {
    type: "heading",
    attrs: { ...(first?.attrs ?? {}), level: 1 },
    content: title ? [{ type: "text", text: title }] : [],
  };
  return { ...json, content: [titled, ...(first ? rest : [])] };
}

/**
 * Save as Template (§3.6): a template named `name` from this computer's
 * current copy of `docId`, with its tags. Comments aren't copied (they
 * live outside the document's content). Resolves with the template's id.
 */
export async function saveAsTemplate(
  deps: TemplateDeps,
  docId: string,
  name: string,
  show: (id: string) => void,
): Promise<string | null> {
  const json = await readContent(deps.session, docId);
  const entry = json && deps.index.createTemplate?.({ title: name });
  if (!json || !entry || !(await fill(deps, entry.id, withTitle(json, name)))) {
    announce("Couldn't save that document as a template.");
    return null;
  }
  copyTags(
    deps.index,
    deps.index.snapshot().items.find((doc) => doc.id === docId),
    entry.id,
  );
  announce(`Saved “${name}” as a template.`, {
    done: true,
    action: { label: "Show", run: () => show(entry.id) },
  });
  // The tip waits for the next quiet moment (one pill at a time).
  setTimeout(
    () => showHintOnce("template-vars", HINT_COPY["template-vars"]),
    6_000,
  );
  return entry.id;
}

/** Edit a Copy (§3.4): a template of yours from a starter, to edit. */
export async function copyStarter(
  deps: TemplateDeps,
  starterId: string,
): Promise<string | null> {
  const starter = starterById(starterId);
  if (!starter) return null;
  const name = `${starter.name} (my copy)`;
  const entry = deps.index.createTemplate?.({ title: name });
  if (
    !entry ||
    !(await fill(deps, entry.id, withTitle(starter.build(), name)))
  ) {
    announce("Couldn't copy that template.");
    return null;
  }
  return entry.id;
}
