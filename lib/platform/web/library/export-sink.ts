/**
 * Where Export all's zip goes (web library §6.1):
 * - Chromium: `showSaveFilePicker()`, streaming each chunk to the file;
 *   the browser writes a swap file and replaces the target on `close()`,
 *   so a cancelled or failed export leaves no half-written zip.
 * - Elsewhere: the chunks are collected and handed to the browser as a
 *   `Blob` through `<a download>` (iOS saves it to Files).
 */
import type { ZipSink } from "@/lib/archive/zip";

type SaveFilePicker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileSystemFileHandle>;

/** The page APIs a sink uses; tests pass fakes. */
export type SinkHost = {
  showSaveFilePicker?: SaveFilePicker;
  document?: Pick<Document, "createElement" | "body">;
  url?: Pick<typeof URL, "createObjectURL" | "revokeObjectURL">;
  setTimeout?: (fn: () => void, ms: number) => unknown;
};

/** An object URL lives this long after its download starts. */
export const DOWNLOAD_URL_TTL_MS = 60_000;

function browserHost(): SinkHost {
  const page = globalThis as typeof globalThis & {
    showSaveFilePicker?: SaveFilePicker;
  };
  return {
    showSaveFilePicker: page.showSaveFilePicker?.bind(page),
    document: page.document,
    url: URL,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
  };
}

/**
 * A sink that collects the zip and downloads it as `name` on close. It
 * holds the whole zip in memory, and briefly twice over while the `Blob`
 * is built from the chunks: about 2× the archive at the peak. Browsers
 * with a save picker stream instead (`pickedFileSink`).
 */
export function downloadSink(name: string, host = browserHost()): ZipSink {
  let chunks: Uint8Array[] = [];
  return {
    write(chunk) {
      chunks.push(chunk);
    },
    close() {
      const { document, url } = host;
      if (!document || !url) throw new Error("no page to download from");
      const blob = new Blob(chunks as Uint8Array<ArrayBuffer>[], {
        type: "application/zip",
      });
      chunks = [];
      const href = url.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = href;
      link.download = name;
      link.rel = "noopener";
      document.body.append(link);
      link.click();
      link.remove();
      // The download has its own copy once it started; free ours later.
      (host.setTimeout ?? setTimeout)(
        () => url.revokeObjectURL(href),
        DOWNLOAD_URL_TTL_MS,
      );
    },
    abort() {
      chunks = [];
    },
  };
}

/**
 * A sink that streams to a file the person picks, or null when the
 * browser has no save picker. Rejects with `AbortError` when they cancel
 * the picker.
 */
export async function pickedFileSink(
  name: string,
  host = browserHost(),
): Promise<ZipSink | null> {
  if (!host.showSaveFilePicker) return null;
  const handle = await host.showSaveFilePicker({
    suggestedName: name,
    types: [
      { description: "Zip archive", accept: { "application/zip": [".zip"] } },
    ],
  });
  const file = await handle.createWritable();
  return {
    write: (chunk) => file.write(chunk as Uint8Array<ArrayBuffer>),
    close: () => file.close(),
    abort: (reason) => file.abort(reason),
  };
}

/** The picked file where the browser can, else a download. */
export async function openExportSink(
  name: string,
  host = browserHost(),
): Promise<ZipSink> {
  return (await pickedFileSink(name, host)) ?? downloadSink(name, host);
}
