"use client";

/**
 * The library's blocking and library-wide states (web library §9, W4):
 * storage unavailable, updated in another tab, an upgrade blocked, a
 * library saved by a newer version, and a document not in this browser.
 * Errors that stop saving use `role="alert"`; the rest `role="status"`.
 */
import { Button, buttonVariants } from "@/components/ui/button";
import { SANDBOX_HREF } from "@/lib/library/surface";

export type ProblemKind =
  | "library_unavailable"
  | "library_reload"
  | "library_upgrade_blocked"
  | "library_too_new"
  | "not_in_browser"
  | "doc_unreadable"
  | "editor_unavailable";

/** §9's copy for each state. */
export const PROBLEM_COPY: Record<ProblemKind, string> = {
  library_unavailable:
    "This browser isn’t letting TinyDocy store documents. Check that site data is allowed for this site, or use another browser. The public sandbox still works.",
  library_reload:
    "TinyDocy was updated in another tab. Reload to keep editing. Your changes are saved.",
  library_upgrade_blocked:
    "TinyDocy was updated. Close other TinyDocy tabs to continue.",
  library_too_new:
    "These documents were saved by a newer version of TinyDocy. Reload to update.",
  not_in_browser:
    "This document isn’t in this browser. Documents in My documents are stored only in the browser that created them.",
  editor_unavailable:
    "TinyDocy couldn’t load the editor. Check your connection, then reload; your documents are still stored in this browser.",
  doc_unreadable:
    "This document can’t be opened from this browser’s storage right now. Reload to try again; your other documents are unaffected.",
};

const reload = () => location.reload();

export function LibraryProblem({
  kind,
  onAction,
}: {
  kind: ProblemKind;
  /** "Go to My documents" for `not_in_browser`. */
  onAction?: () => void;
}) {
  const banner =
    kind !== "library_unavailable" &&
    kind !== "not_in_browser" &&
    kind !== "doc_unreadable" &&
    kind !== "editor_unavailable";
  const alert = kind === "library_reload";
  return (
    <div
      className={banner ? "lw-problem lw-problem-banner" : "lw-problem"}
      role={alert ? "alert" : "status"}
      data-problem={kind}
    >
      <p>{PROBLEM_COPY[kind]}</p>
      {kind === "library_reload" ||
      kind === "library_too_new" ||
      kind === "doc_unreadable" ||
      kind === "editor_unavailable" ? (
        <Button size="sm" variant="outline" onClick={reload}>
          Reload
        </Button>
      ) : null}
      {kind === "library_unavailable" ? (
        <a
          href={SANDBOX_HREF}
          className={buttonVariants({ size: "sm", variant: "outline" })}
        >
          Open the public sandbox
        </a>
      ) : null}
      {kind === "not_in_browser" && onAction ? (
        <Button size="sm" variant="outline" onClick={onAction}>
          Go to My documents
        </Button>
      ) : null}
    </div>
  );
}
