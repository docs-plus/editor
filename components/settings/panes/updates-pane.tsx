"use client";

/**
 * Settings › Updates (P3.3; UX §5.7 and §7, preferences design rows 22–23
 * and the Updates sketch). The two preferences are main's
 * (`prefs.updates`): "Download and install updates automatically" and the
 * channel, whose default is computed from the running version and never
 * stored. The status line and its one button follow main's updater
 * (`update.status`, then `update.changed`). Never an automatic restart.
 */
import { useEffect, useId, useState } from "react";

import { dayLabel } from "@/components/desktop/file-words";
import { Button } from "@/components/ui/button";
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import type { DesktopPrefs } from "@/desktop/shared/prefs-contract";
import type {
  UpdateChannel,
  UpdateStatus,
} from "@/desktop/shared/update-contract";
import { announce } from "@/lib/announce";

import { SettingRadios, SettingRow, SettingSwitch } from "../controls";

export const CHANNEL_OPTIONS = [
  ["stable", "Stable"],
  ["beta", "Beta"],
] as const satisfies readonly (readonly [UpdateChannel, string])[];

export const PRIVACY_LINE =
  "Checking for updates sends only the app version and your operating system. TinyDocy sends no usage data.";

/** "today at 09:14", "yesterday at 18:02", "Mon 3 Nov at 08:00". */
export function checkedLabel(at: number, now = new Date()): string {
  const date = new Date(at);
  const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const day = dayLabel(iso, now);
  const when = /^(Today|Yesterday)$/.test(day) ? day.toLowerCase() : day;
  const time = date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${when} at ${time}`;
}

export type UpdateAction =
  | "check"
  | "download"
  | "openDownloadPage"
  | "restart"
  | null;

export const CLOCK_HINT =
  "If this keeps happening, check that your computer's date and time are right.";

/**
 * The status line and its one action (UX §5.7). A failure also offers the
 * website's download (`fallback`), so a feed that keeps failing for this
 * install (an expired signature, a wrong clock, a build that can't verify)
 * never leaves the person stuck; a `clock` refusal adds {@link CLOCK_HINT}.
 */
export function statusLine(
  status: UpdateStatus,
  now = new Date(),
): {
  text: string;
  action: UpdateAction;
  fallback?: boolean;
  hint?: string;
} {
  const name = `TinyDocy ${status.available ?? status.version}`;
  if (status.mode === "off")
    return {
      text: `TinyDocy ${status.version}. This copy doesn't check for updates.`,
      action: null,
    };
  switch (status.phase) {
    case "checking":
      return { text: "Checking for updates…", action: null };
    case "available":
      return status.mode === "manual"
        ? {
            text: `${name} is available. Download it from the website to update.`,
            action: "openDownloadPage",
          }
        : { text: `${name} is available.`, action: "download" };
    case "downloading":
      return {
        text: `Downloading ${name}… ${status.percent ?? 0}%`,
        action: null,
      };
    case "downloaded":
      return {
        text: `${name} is ready. It installs when you restart.`,
        action: "restart",
      };
    case "error":
      return status.failed === "download"
        ? {
            text: "Couldn't download the update. TinyDocy will try again later, or you can download it from the website.",
            action: "download",
            fallback: true,
          }
        : {
            text: "Couldn't check for updates. TinyDocy will try again later, or you can download the latest version from the website.",
            action: "check",
            fallback: true,
            ...(status.refusal === "clock" ? { hint: CLOCK_HINT } : {}),
          };
    case "up-to-date": {
      const checked =
        status.checkedAt === null
          ? ""
          : ` Checked ${checkedLabel(status.checkedAt, now)}.`;
      return {
        text: `TinyDocy ${status.version} is up to date.${checked}`,
        action: "check",
      };
    }
    default:
      return { text: `TinyDocy ${status.version}.`, action: "check" };
  }
}

/** The x64 build on an Arm computer (Rosetta, Windows on Arm). */
export function archLine(
  status: UpdateStatus,
): { text: string; download: boolean } | null {
  if (status.archNote === "rosetta")
    // electron-updater takes the Apple silicon zip under Rosetta.
    return status.mode === "in-app"
      ? {
          text: "This is the Intel version of TinyDocy. The next update switches to the Apple silicon version, which is faster and uses less battery.",
          download: false,
        }
      : {
          text: "This is the Intel version of TinyDocy. The Apple silicon version is faster on this Mac and uses less battery.",
          download: true,
        };
  if (status.archNote === "windows-arm")
    return {
      text: "This is the x64 version of TinyDocy. The Arm version is faster on this computer and uses less battery.",
      download: true,
    };
  return null;
}

const ACTION_LABELS: Record<Exclude<UpdateAction, null>, string> = {
  check: "Check Now",
  download: "Download and Install",
  openDownloadPage: "Download",
  restart: "Restart Now",
};

export function UpdatesPane({
  bridge,
  prefs,
}: {
  bridge: TinydocyBridge;
  prefs: DesktopPrefs;
}) {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const lineId = useId();

  useEffect(() => {
    let cancelled = false;
    const off = bridge.on("update.changed", (next) => setStatus(next));
    void bridge.invoke("update.status", {}).then((result) => {
      if (!cancelled && result.ok) setStatus(result.value);
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [bridge]);

  const run = async (action: Exclude<UpdateAction, null>) => {
    if (action === "check" || action === "download") {
      const result = await bridge.invoke(
        action === "check" ? "update.check" : "update.download",
        {},
      );
      if (result.ok) setStatus(result.value);
      else announce("Try again in a minute.");
      return;
    }
    if (action === "restart") {
      const result = await bridge.invoke("update.restart", {});
      if (!result.ok || !result.value.restarting)
        announce("There's no update to install yet.");
      return;
    }
    const result = await bridge.invoke("update.openDownloadPage", {});
    if (!result.ok || !result.value.opened)
      announce("The download page couldn't be opened.");
  };

  const line = status ? statusLine(status) : null;
  const arch = status ? archLine(status) : null;
  const manual = status?.mode === "manual";
  const channel = status?.channel ?? prefs.updates.channel ?? "stable";

  return (
    <>
      <SettingRow
        label="Download and install updates automatically"
        inline
        hint={
          manual
            ? "This copy of TinyDocy can't install updates itself: it tells you when one is out."
            : "Updates install when you quit TinyDocy."
        }
      >
        {({ labelId, hintId }) => (
          <SettingSwitch
            labelId={labelId}
            hintId={hintId}
            checked={prefs.updates.auto}
            disabled={manual}
            onChange={(auto) =>
              void bridge.invoke("prefs.set", { updates: { auto } })
            }
          />
        )}
      </SettingRow>

      <SettingRow
        label="Channel"
        hint="Beta gets new features first and may have more bugs."
      >
        {({ labelId, hintId }) => (
          <SettingRadios<UpdateChannel>
            labelId={labelId}
            hintId={hintId}
            value={channel}
            options={CHANNEL_OPTIONS}
            onChange={(next) =>
              void bridge.invoke("prefs.set", { updates: { channel: next } })
            }
          />
        )}
      </SettingRow>

      <SettingRow label="Status" hint={PRIVACY_LINE}>
        {({ hintId }) => (
          <>
            <p className="st-status" id={lineId}>
              {line?.text ?? "…"}
            </p>
            {status?.phase === "downloading" ? (
              <progress
                className="st-progress"
                max={100}
                value={status.percent ?? 0}
                aria-labelledby={lineId}
              />
            ) : null}
            {line?.action ? (
              <div className="st-buttons">
                <Button
                  variant="outline"
                  size="sm"
                  aria-describedby={`${lineId} ${hintId ?? ""}`.trim()}
                  onClick={() => {
                    if (line.action) void run(line.action);
                  }}
                >
                  {ACTION_LABELS[line.action]}
                </Button>
                {line.fallback ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void run("openDownloadPage")}
                  >
                    Download from Website
                  </Button>
                ) : null}
              </div>
            ) : null}
            {line?.hint ? <p className="st-hint">{line.hint}</p> : null}
            {arch ? (
              <div className="st-arch">
                <p className="st-hint st-arch-text">{arch.text}</p>
                {arch.download ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void run("openDownloadPage")}
                  >
                    Download
                  </Button>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </SettingRow>
    </>
  );
}
