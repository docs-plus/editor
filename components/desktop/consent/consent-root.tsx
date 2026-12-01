"use client";

/**
 * The consent window (P4.4a; plan §5.4 "Sharing", details spec §8.2): what
 * going live means, said before anything leaves the computer. Main owns
 * the window and waits for this page's answer; Share sends
 * `consent.answer`, Cancel or Esc (or closing the window) publishes
 * nothing.
 *
 * - If no name is set yet, it asks for one (the F2 rules, re-checked by
 *   main): it is what collaborators see beside your cursor.
 * - The size line counts the document and its images against the
 *   server's cap; over it, Share is disabled with the reason.
 * - On Linux without a keyring, it says the link is stored unencrypted.
 * - The image pre-check (P4.4d; image store spec §5.1, §7): how many images
 *   go and their size; images over the server's limits stop the share
 *   with the reason; images not on this computer go without ("Share
 *   anyway").
 */
import "./consent.css";

import { useEffect, useId, useRef, useState } from "react";

import { installAppearanceSync } from "@/components/desktop/appearance-sync";
import { DEFAULT_SHARE_HOST } from "@/desktop/shared/app-identity";
import type {
  ConsentDetails,
  ConsentImages,
  TinydocyBridge,
} from "@/desktop/shared/ipc-contract";
import { precheckRefusal } from "@/desktop/shared/share-precheck";
import { normalizeName } from "@/lib/identity-rules";

/** The terms the window links to (opened in the browser by main). */
export const TERMS_URL = `https://${DEFAULT_SHARE_HOST}/privacy`;

/** `1.2 MB`: decimal megabytes, one decimal, as plan §5.5 writes sizes. */
export function megabytes(bytes: number): string {
  const mb = bytes / 1_000_000;
  return `${mb < 0.1 ? "0.1" : Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
}

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/**
 * The pre-check's lines: what goes, what stops it (`blocked`), and what
 * stays behind (`missing`). Spec §7 copy.
 */
export function imageLines(images: ConsentImages | null): {
  summary: string | null;
  blocked: string | null;
  missing: string | null;
} {
  if (!images || images.count === 0)
    return { summary: null, blocked: null, missing: null };
  const shared = images.count - images.missing;
  const refusal = precheckRefusal(images);
  const blocked =
    refusal === "assets_off"
      ? "The server isn't taking images right now. Remove the images to share this document live, or send a copy."
      : refusal === "over_image"
        ? `${plural(images.overLimit, "image is", "images are")} larger than the server's ${megabytes(images.maxAssetBytes)} limit for one image. Make ${images.overLimit === 1 ? "it" : "them"} smaller, then share again.`
        : refusal === "over_count"
          ? `This document has ${shared} images, over the limit of ${images.maxShareAssets} for live documents. Remove some images, then share again.`
          : refusal === "over_bytes"
            ? `This document's images (${megabytes(images.bytes)}) are over the ${megabytes(images.maxShareAssetBytes)} limit for live documents. Remove some images, then share again.`
            : null;
  return {
    summary:
      shared > 0
        ? `${plural(shared, "image", "images")}, ${megabytes(images.bytes)}, upload before the link appears.`
        : null,
    blocked,
    missing:
      images.missing > 0
        ? `${plural(images.missing, "image isn't", "images aren't")} on this computer. Share without ${images.missing === 1 ? "it" : "them"}? Collaborators will see a placeholder.`
        : null,
  };
}

/** Comments go live with the document (comments §6.4, §11.10). */
export function consentCommentsLine(count: number): string {
  return `Everyone with the link will see this document and its ${count} ${count === 1 ? "comment" : "comments"}.`;
}

const NAME_ERRORS = {
  empty: "Enter a name.",
  too_long: "Use 32 characters or fewer.",
} as const;

export function ConsentRoot() {
  const [bridge] = useState<TinydocyBridge | null>(
    () => window.tinydocy ?? null,
  );
  const [details, setDetails] = useState<ConsentDetails | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nameId = useId();
  const errorId = useId();
  const share = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!bridge) return;
    // Paint main's theme only: this window may not write preferences.
    const offAppearance = installAppearanceSync(bridge, { follow: true });
    void bridge.invoke("consent.info", {}).then((result) => {
      if (!result.ok) return;
      setDetails(result.value);
      setName(result.value.name);
    });
    return offAppearance;
  }, [bridge]);

  useEffect(() => {
    if (!bridge) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape")
        void bridge.invoke("consent.answer", { accept: false });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [bridge]);

  if (!bridge || !details) return null;

  const total = details.docBytes + details.imageBytes;
  const tooLarge = details.docBytes > details.maxDocBytes;
  const images = imageLines(details.images);
  const blocked = tooLarge || images.blocked !== null;

  const answer = async (accept: boolean) => {
    if (busy) return;
    if (accept && details.needsName) {
      const checked = normalizeName(name);
      if (!checked.ok) {
        setError(NAME_ERRORS[checked.error]);
        return;
      }
    }
    setBusy(true);
    const result = await bridge.invoke("consent.answer", {
      accept,
      ...(accept && details.needsName ? { name } : {}),
    });
    setBusy(false);
    if (!result.ok)
      setError(
        result.error.code === "invalid_argument"
          ? NAME_ERRORS.empty
          : result.error.code === "document_too_large"
            ? "This document is larger than the server allows."
            : result.error.code === "too_large"
              ? "This document's images are over the server's limits."
              : "Couldn't share. Try again.",
      );
  };

  return (
    <main className="cs-window">
      <h1 className="cs-title">Share “{details.title || "Untitled"}” live?</h1>
      <ul className="cs-points">
        <li>
          <strong>Anyone with the link can edit.</strong> There is no sign-in,
          so treat the link like a password.
        </li>
        <li>
          A copy goes to the server, and its operator can read it. The server
          deletes it after 30 days without edits.
        </li>
        {details.comments > 0 ? (
          <li>{consentCommentsLine(details.comments)}</li>
        ) : null}
        <li>Your copy stays here.</li>
        {details.protection === "plain_text" ? (
          <li className="cs-warn">
            This computer has no keyring, so the link is stored unencrypted in
            your library and its backups.
          </li>
        ) : null}
      </ul>

      <p className={tooLarge ? "cs-size cs-error" : "cs-size"}>
        {tooLarge
          ? `This document is larger than the server allows (${megabytes(details.docBytes)} of ${megabytes(details.maxDocBytes)}). You can still send a copy.`
          : `Uploads ${megabytes(total)}${details.imageBytes > 0 ? ", with its images" : ""}.`}
      </p>
      {images.summary || images.blocked || images.missing ? (
        <div className="cs-images" role="group" aria-label="Images">
          {images.summary && !images.blocked ? (
            <p className="cs-size">{images.summary}</p>
          ) : null}
          {images.blocked ? (
            <p className="cs-size cs-error">{images.blocked}</p>
          ) : null}
          {images.missing && !images.blocked ? (
            <p className="cs-size cs-warn">{images.missing}</p>
          ) : null}
        </div>
      ) : null}

      {details.needsName ? (
        <div className="cs-field">
          <label htmlFor={nameId}>Your name</label>
          <input
            id={nameId}
            className="cs-input"
            value={name}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !blocked) void answer(true);
            }}
          />
          <p className="cs-hint">
            Shown next to your cursor. Names aren’t verified.
          </p>
        </div>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="cs-error">
          {error}
        </p>
      ) : null}

      <p className="cs-terms">
        The{" "}
        <a
          href={TERMS_URL}
          onClick={(event) => {
            event.preventDefault();
            void bridge.invoke("shell.openLink", { url: TERMS_URL });
          }}
        >
          terms of use
        </a>{" "}
        apply.
      </p>

      <div className="cs-buttons">
        <button
          type="button"
          className="cs-button"
          onClick={() => void answer(false)}
        >
          Cancel
        </button>
        <button
          ref={share}
          type="button"
          className="cs-button cs-primary"
          disabled={blocked || busy}
          onClick={() => void answer(true)}
        >
          {images.missing ? "Share anyway" : "Share live"}
        </button>
      </div>
    </main>
  );
}
