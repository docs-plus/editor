"use client";

/**
 * One import, start to finish (IM1; onboarding design §5.1): scan and
 * preflight, the preflight or refusal sheet, the progress pill with
 * Cancel, then a pill or the report sheet, and "Move Them to Trash" after
 * a cancel. Host-neutral: desktop and the web library pass the engine's
 * source and target and the few library actions it needs.
 */
import { useEffect, useRef, useState } from "react";

import { announce } from "@/lib/announce";
import {
  type DocumentConverter,
  type ImportSource,
  type ImportTarget,
  isStopping,
  type Preflight,
  preflightImport,
  runImport,
  showsPreflight,
  skippedKinds,
} from "@/lib/import/engine";
import type { ImportLimits } from "@/lib/import/manifest";
import {
  alreadyImportedLines,
  donePill,
  emptyReport,
  type ImportRefusal,
  type ImportReport,
  needsReport,
  refusalLines,
  trashedPill,
} from "@/lib/import/report";
import { htmlToBlocks } from "@/lib/import/sanitize-html";

import {
  AlreadyImportedSheet,
  CancelledSheet,
  NoticeSheet,
  PreflightSheet,
  ProgressPill,
  ReportSheet,
} from "./import-sheets";

export type Trashed = { count: number; undo: () => void };

export type ImportLibraryActions = {
  /** Opens a document in this window. */
  openDocument(id: string): void;
  /** Shows a folder's list. */
  showFolder(id: string): void;
  /**
   * Moves the import's folder (holding `ids`) to the Trash; resolves with
   * the documents moved and an undo, or null.
   */
  trashFolder(id: string, ids: readonly string[]): Promise<Trashed | null>;
  /** Moves documents to the Trash, as `trashFolder`. */
  trashDocuments(ids: readonly string[]): Promise<Trashed | null>;
};

export type ImportRunProps = {
  /** What was chosen; a zip has to be read and opened first. */
  loadSource: () => Promise<ImportSource>;
  /** Its name for the Scanning pill and refusals ("Vault", "Export.zip"). */
  name: string;
  /** A refusal for a source that couldn't be opened (a zip the reader refused). */
  sourceRefusal?: (error: unknown) => ImportRefusal | null;
  target: ImportTarget;
  /** A converter for this import; disposed when it ends. */
  createConverter: () => DocumentConverter & { dispose(): void };
  folderId: string | null;
  limits: ImportLimits;
  docx: boolean;
  prepareImage: (bytes: Uint8Array, path: string) => Promise<string>;
  library: ImportLibraryActions;
  /** The import ended and its sheets are closed. */
  onFinished: (report: ImportReport | null) => void;
};

type Stage =
  | { kind: "scanning"; done: number; total: number }
  | { kind: "refused"; title: string; message: string }
  | { kind: "preflight"; preflight: Preflight }
  | { kind: "already"; preflight: Preflight }
  | { kind: "running"; done: number; total: number }
  | { kind: "report"; report: ImportReport }
  | { kind: "cancelled"; report: ImportReport; reason?: string };

const quoted = (name: string) => `“${name}”`;

function stopReason(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "disk_full") return "Import stopped: your disk is full.";
  if (code === "quota_exceeded")
    return "Import stopped: this browser is almost out of space for TinyDocy.";
  return "You can't import right now.";
}

export function ImportRun(props: ImportRunProps) {
  const propsRef = useRef(props);
  propsRef.current = props;
  const finish = useRef((report: ImportReport | null) =>
    propsRef.current.onFinished(report),
  ).current;
  const [stage, setStage] = useState<Stage>({
    kind: "scanning",
    done: 0,
    total: 0,
  });
  const controller = useRef(new AbortController());
  const sourceRef = useRef<ImportSource | null>(null);
  const displayName = props.name;

  const start = async (preflight: Preflight, reimport: boolean) => {
    const p = propsRef.current;
    const source = sourceRef.current;
    if (!source) return;
    setStage({ kind: "running", done: 0, total: preflight.documents.length });
    const converter = p.createConverter();
    let report: ImportReport;
    try {
      report = await runImport({
        source,
        target: p.target,
        converter,
        preflight,
        folderId: p.folderId,
        reimport,
        signal: controller.current.signal,
        onProgress: (done, total) =>
          setStage((current) =>
            current.kind === "running"
              ? { kind: "running", done, total }
              : current,
          ),
        htmlToBlocks,
        prepareImage: p.prepareImage,
      });
    } catch (error) {
      const partial = (error as { report?: ImportReport }).report;
      if (isStopping(error) && partial) {
        setStage({
          kind: "cancelled",
          report: partial,
          reason: stopReason(error),
        });
        return;
      }
      announce("Couldn't import those files.");
      finish(null);
      return;
    } finally {
      converter.dispose();
    }
    if (report.cancelled) {
      setStage({ kind: "cancelled", report });
    } else if (needsReport(report)) {
      setStage({ kind: "report", report });
    } else {
      const message = donePill(report);
      const folder = report.folderId;
      if (message)
        announce(message, {
          done: true,
          ...(folder
            ? {
                action: {
                  label: "Show",
                  run: () => propsRef.current.library.showFolder(folder),
                },
              }
            : {}),
        });
      finish(report);
    }
  };

  const startRef = useRef(start);
  startRef.current = start;

  // Scan and preflight once, when the import starts (everything it reads
  // comes through refs).
  useEffect(() => {
    const p = propsRef.current;
    let live = true;
    // One controller per mount: unmounting (the window or the host going
    // away) stops the import, and a remount (React's dev double effect)
    // starts with a fresh one.
    const run = new AbortController();
    controller.current = run;
    void (async () => {
      let source: ImportSource;
      try {
        source = await p.loadSource();
      } catch (error) {
        if (!live) return;
        const refusal = p.sourceRefusal?.(error) ?? null;
        if (refusal)
          setStage({ kind: "refused", ...refusalLines(p.name, refusal) });
        else {
          announce("Couldn't import those files.");
          finish(null);
        }
        return;
      }
      sourceRef.current = source;
      const label = source.label;
      let preflight: Preflight;
      try {
        preflight = await preflightImport(source, p.target, {
          limits: p.limits,
          docx: p.docx,
          signal: controller.current.signal,
          onScan: (done, total) => {
            if (live) setStage({ kind: "scanning", done, total });
          },
        });
      } catch {
        if (live) {
          announce("Couldn't import those files.");
          finish(null);
        }
        return;
      }
      if (!live) return;
      if (controller.current.signal.aborted) {
        finish(null);
        return;
      }
      if (preflight.refused) {
        const formats = p.docx
          ? "Markdown, Word, text and TinyDocy files"
          : "Markdown, text and TinyDocy files";
        if (preflight.refused.reason === "nothing" && !label) {
          // Loose files that can't be imported: the report says why each.
          const report = emptyReport(null, preflight.total);
          report.skipped.push(...preflight.skipped);
          setStage({ kind: "report", report });
          return;
        }
        setStage({
          kind: "refused",
          ...refusalLines(p.name, preflight.refused, formats),
        });
        return;
      }
      const single = preflight.documents.length === 1 && !label;
      if (single && preflight.documents[0].before) {
        setStage({ kind: "already", preflight });
        return;
      }
      if (showsPreflight(preflight)) {
        setStage({ kind: "preflight", preflight });
        return;
      }
      await startRef.current(preflight, false);
    })();
    return () => {
      live = false;
      run.abort();
    };
  }, [finish]);

  const cancel = () => controller.current.abort();

  const moveToTrash = async (report: ImportReport) => {
    const { library } = propsRef.current;
    const ids = report.imported.map((doc) => doc.id);
    const trashed = report.folderId
      ? await library.trashFolder(report.folderId, ids)
      : await library.trashDocuments(ids);
    if (trashed)
      announce(trashedPill(report, trashed.count), {
        done: true,
        action: { label: "Undo", run: trashed.undo },
      });
    finish(report);
  };

  switch (stage.kind) {
    case "scanning":
      return (
        <ProgressPill
          text={`Looking through ${quoted(displayName)}…`}
          done={null}
          total={0}
          onCancel={cancel}
        />
      );
    case "running":
      return (
        <ProgressPill
          text={`Importing ${Math.min(stage.done + 1, stage.total).toLocaleString("en-US")} of ${stage.total.toLocaleString("en-US")}…`}
          done={stage.done}
          total={stage.total}
          onCancel={cancel}
        />
      );
    case "refused":
      return (
        <NoticeSheet
          testId="import-refused"
          title={stage.title}
          message={stage.message}
          onClose={() => finish(null)}
        />
      );
    case "preflight": {
      const { preflight } = stage;
      return (
        <PreflightSheet
          counts={{
            label: preflight.label,
            files: preflight.total,
            documents: preflight.documents.length,
            images: preflight.imagesUsed,
            skipped: preflight.skipped.length,
            skippedKinds: skippedKinds(preflight),
            duplicates: preflight.duplicates,
          }}
          onCancel={() => finish(null)}
          onImport={(reimport) => void start(preflight, reimport)}
        />
      );
    }
    case "already": {
      const doc = stage.preflight.documents[0];
      const before = doc.before;
      const lines = alreadyImportedLines(
        doc.entry.path.split("/").pop() ?? "",
        before?.title ?? "",
        before?.importedAt ?? null,
      );
      return (
        <AlreadyImportedSheet
          {...lines}
          onOpen={() => {
            if (before) propsRef.current.library.openDocument(before.docId);
            finish(null);
          }}
          onImportAgain={() => void start(stage.preflight, true)}
          onClose={() => finish(null)}
        />
      );
    }
    case "report": {
      const { report } = stage;
      const folder = report.folderId;
      return (
        <ReportSheet
          report={report}
          onShowFolder={
            folder
              ? () => {
                  propsRef.current.library.showFolder(folder);
                  finish(report);
                }
              : undefined
          }
          onClose={() => finish(report)}
        />
      );
    }
    case "cancelled":
      return (
        <CancelledSheet
          report={stage.report}
          reason={stage.reason}
          onTrash={() => void moveToTrash(stage.report)}
          onKeep={() => finish(stage.report)}
        />
      );
  }
}
