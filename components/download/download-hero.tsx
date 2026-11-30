"use client";

/**
 * The `/download` hero's buttons (brand design §4.2). The server renders a
 * neutral hero: three equal buttons, one per OS, which work without
 * JavaScript. After mount an effect detects the OS and swaps to one primary
 * button plus "Other platforms and versions". The swap moves no focus and
 * announces nothing. Detection never runs during render (AGENTS: no
 * hydration mismatch).
 */
import { useEffect, useState } from "react";

import type { DesktopRelease, DesktopReleaseFile } from "@/lib/desktop-release";
import { type DetectedDownload, detectDownload } from "@/lib/download-detect";

import { downloadLinkName, primaryFile } from "./download-words";

type UaData = {
  platform?: string;
  getHighEntropyValues?: (
    hints: string[],
  ) => Promise<{ architecture?: string }>;
};

function DownloadButton({
  file,
  label,
  primary,
}: {
  file: DesktopReleaseFile;
  label: string;
  primary: boolean;
}) {
  return (
    <a
      className={primary ? "dl-button dl-button-primary" : "dl-button"}
      href={file.url}
      aria-label={downloadLinkName(file)}
    >
      {label}
    </a>
  );
}

export function DownloadHero({
  release,
  libraryUrl,
}: {
  release: DesktopRelease;
  /** My documents, for phones and tablets. */
  libraryUrl: string;
}) {
  const [detected, setDetected] = useState<DetectedDownload | null>(null);

  useEffect(() => {
    let cancelled = false;
    const data = (navigator as { userAgentData?: UaData }).userAgentData;
    const signals = {
      platform: data?.platform ?? null,
      userAgent: navigator.userAgent,
      maxTouchPoints: navigator.maxTouchPoints ?? 0,
    };
    const first = detectDownload(signals);
    setDetected(first);
    if (first.kind === "mac" && data?.getHighEntropyValues) {
      void data
        .getHighEntropyValues(["architecture"])
        .then(({ architecture }) => {
          if (!cancelled)
            setDetected(detectDownload({ ...signals, architecture }));
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, []);

  const mac = primaryFile(release, "mac", "arm64");
  const intel = release.files.find(
    (file) => file.os === "mac" && file.arch === "x64",
  );
  const windows = primaryFile(release, "windows");
  const linux = primaryFile(release, "linux");

  if (detected?.kind === "phone") {
    return (
      <div className="dl-hero-actions" data-detected="phone">
        <p className="dl-phone-note">
          TinyDocy runs on Mac, Windows and Linux. On this device, use{" "}
          <a href={libraryUrl}>My documents</a> in your browser.
        </p>
        <a className="dl-other" href="#all-downloads">
          All downloads
        </a>
      </div>
    );
  }

  const chosen =
    detected?.kind === "mac"
      ? detected.arch === "x64" && intel
        ? intel
        : mac
      : detected?.kind === "windows"
        ? windows
        : detected?.kind === "linux"
          ? linux
          : null;

  if (chosen) {
    const name =
      chosen.os === "mac"
        ? "Mac"
        : chosen.os === "windows"
          ? "Windows"
          : "Linux";
    return (
      <div className="dl-hero-actions" data-detected={chosen.os}>
        <DownloadButton file={chosen} label={`Download for ${name}`} primary />
        {chosen.os === "mac" && chosen.arch === "arm64" && intel ? (
          <a className="dl-other" href={intel.url}>
            Intel Mac? Download for Intel
          </a>
        ) : null}
        <a className="dl-other" href="#all-downloads">
          Other platforms and versions
        </a>
      </div>
    );
  }

  return (
    <div className="dl-hero-actions" data-detected="none">
      {mac ? <DownloadButton file={mac} label="Mac" primary={false} /> : null}
      {windows ? (
        <DownloadButton file={windows} label="Windows" primary={false} />
      ) : null}
      {linux ? (
        <DownloadButton file={linux} label="Linux" primary={false} />
      ) : null}
      <a className="dl-other" href="#all-downloads">
        Other platforms and versions
      </a>
    </div>
  );
}
