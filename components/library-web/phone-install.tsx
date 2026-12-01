"use client";

/**
 * Storage and install on phones (phones and tablets §3.2, §3.3, §7, M23):
 * the iOS first-run choice card, the install steps sheet, the Android
 * install row and `persist()` after `appinstalled`, and the in-app browser
 * banner. The decisions and copy are `phone-storage.ts`; this renders
 * them. Never a modal, an interstitial or an automatic prompt: each
 * suggestion appears in context, once, and stays reachable from the
 * storage card.
 */
import { useEffect, useState, useSyncExternalStore } from "react";

import { LibrarySurface } from "@/components/library/library-surface";
import { Button } from "@/components/ui/button";
import { announce } from "@/lib/announce";
import { CloseIcon, ShareIcon } from "@/lib/icons";
import {
  INSTALL_STEPS,
  iosBrowserName,
  iosFirstRunCopy,
  PERSISTED_AFTER_INSTALL,
  type PhonePlatform,
} from "@/lib/platform/web/library/phone-storage";
import {
  type BrowserEngine,
  requestPersistence,
} from "@/lib/platform/web/library/storage-health";
import {
  getInstallAvailability,
  type InstallAvailability,
  promptInstall,
  subscribeInstall,
} from "@/lib/pwa/install-prompt";

const serverInstall = (): InstallAvailability => "none";

/** Whether Chromium's install prompt is captured (`beforeinstallprompt`). */
export function useInstallPrompt(): boolean {
  return (
    useSyncExternalStore(
      subscribeInstall,
      getInstallAvailability,
      serverInstall,
    ) === "prompt"
  );
}

/** Shows Chromium's install dialog from a tap. */
export function installApp(): void {
  void promptInstall();
}

/**
 * After `appinstalled`, asks `persist()` again (web library §3.3); a yes
 * is said politely and reported, so the card can say so.
 */
export function useAppInstalledPersist(engine: BrowserEngine): boolean {
  const [granted, setGranted] = useState(false);
  useEffect(() => {
    const onInstalled = () => {
      void requestPersistence(navigator.storage, engine, "app_installed").then(
        (answer) => {
          if (answer !== true) return;
          setGranted(true);
          announce(PERSISTED_AFTER_INSTALL);
        },
      );
    };
    window.addEventListener("appinstalled", onInstalled);
    return () => window.removeEventListener("appinstalled", onInstalled);
  }, [engine]);
  return granted;
}

/** The iOS first run: install first, or use this browser for now (§3.2). */
export function IosFirstRunCard({
  platform,
  onHowTo,
  onDismiss,
}: {
  platform: PhonePlatform | null;
  onHowTo: () => void;
  onDismiss: () => void;
}) {
  const copy = iosFirstRunCopy(platform, currentIosBrowser());
  return (
    <section
      className="lwp-choice"
      aria-labelledby="lwp-choice-title"
      data-problem="ios_first_run"
    >
      <h2 id="lwp-choice-title">{copy.title}</h2>
      <p>{copy.lines[0]}</p>
      <div className="lw-actions">
        <Button onClick={onHowTo}>How to add to Home Screen</Button>
        <Button variant="outline" onClick={onDismiss}>
          {copy.dismiss}
        </Button>
      </div>
    </section>
  );
}

/** The three steps, with the browser's Share icon (§3.2, §7). */
export function InstallStepsSheet({
  phone,
  hasDocuments,
  onExportAll,
  onClose,
}: {
  /** A sheet on a phone, a dialog on an iPad. */
  phone: boolean;
  hasDocuments: boolean;
  onExportAll?: () => void;
  onClose: () => void;
}) {
  return (
    <LibrarySurface
      phone={phone}
      keyboard={false}
      title={INSTALL_STEPS.title}
      className="lwp-install"
      onClose={onClose}
    >
      <div className="lwp-sheet-body">
        {hasDocuments ? (
          <div className="lwp-install-first" role="note">
            <p>{INSTALL_STEPS.hasDocuments}</p>
            {onExportAll ? (
              <Button variant="outline" onClick={onExportAll}>
                Export all…
              </Button>
            ) : null}
          </div>
        ) : null}
        <ol className="lwp-steps">
          <li>
            <span>
              Tap Share{" "}
              <ShareIcon aria-label="(the square with an arrow)" role="img" />{" "}
              {browserToolbar(currentIosBrowser())}
            </span>
          </li>
          <li>
            Tap <strong>Add to Home Screen</strong>.
          </li>
          <li>
            Keep <strong>Open as Web App</strong> on, then tap{" "}
            <strong>Add</strong>.
          </li>
        </ol>
        <p>{INSTALL_STEPS.after}</p>
        <div className="lwp-sheet-actions">
          <Button onClick={onClose}>Done</Button>
        </div>
      </div>
    </LibrarySurface>
  );
}

/** The storage card's Install row (Android, a captured prompt, §3.2). */
export function AndroidInstallRow({ copy }: { copy: string }) {
  return (
    <div className="lwp-install-row" data-problem="android_install">
      <p>{copy}</p>
      <Button size="sm" onClick={installApp}>
        Install
      </Button>
    </div>
  );
}

/** This iOS browser by name (copy only): Safari, Chrome, Firefox, Edge. */
export function currentIosBrowser(): string {
  return iosBrowserName(navigator.userAgent);
}

/** "in Safari's toolbar." or "in the browser's toolbar." */
function browserToolbar(browser: string): string {
  return browser === "this browser"
    ? "in the browser’s toolbar."
    : `in ${browser}’s toolbar.`;
}

/**
 * Another app's browser (§3.2): its storage may not stay. Copy link gives
 * the library's address to open in Safari or Chrome. Dismissible for this
 * visit.
 */
export function InAppBanner({ copy }: { copy: string }) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  const copyLink = async () => {
    try {
      // The library's address never carries a document (§5.3).
      await navigator.clipboard.writeText(
        `${location.origin}${location.pathname}`,
      );
      announce("Link copied.");
    } catch {
      announce("Couldn’t copy the link.");
    }
  };
  return (
    // The words are a live status; the buttons stay out of it.
    <div
      className="lw-problem lw-problem-banner lwp-inapp"
      data-problem="in_app_browser"
    >
      <p role="status">{copy}</p>
      <Button size="sm" variant="outline" onClick={() => void copyLink()}>
        Copy link
      </Button>
      <button
        type="button"
        className="lwp-icon"
        aria-label="Dismiss"
        onClick={() => setHidden(true)}
      >
        <CloseIcon aria-hidden="true" />
      </button>
    </div>
  );
}
