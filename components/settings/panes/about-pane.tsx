"use client";

/**
 * Settings › About (UX §7; preferences design §4.1): versions, Copy Version
 * Info, Release notes (the bundled What's New window, `app.whatsNew`, so it
 * works offline: test and release strategy §5.4), and links that open in
 * the system browser (`shell.openLink`).
 */
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import type { AboutInfo, TinydocyBridge } from "@/desktop/shared/ipc-contract";
import { announce } from "@/lib/announce";
import { TinyDocyMark } from "@/lib/icons";

const REPO = "https://github.com/docs-plus/editor";

export const ABOUT_LINKS = [
  ["Licence (MIT)", `${REPO}/blob/main/LICENSE`],
  ["Source code", REPO],
  // The bundled fonts' OFL texts; the app also ships them in its
  // `licenses` folder (`desktop/build/licenses.ts`).
  ["Third-party notices", "https://tiny.docs.plus/licenses"],
  ["Privacy policy", "https://tiny.docs.plus/privacy"],
  // Every release on the website (brand design §4.4, B6), once the
  // product pages are public; Release notes above is the bundled copy.
  ...(process.env.NEXT_PUBLIC_PRODUCT_PAGES === "1"
    ? ([["All releases", "https://tiny.docs.plus/releases"]] as const)
    : []),
] as const;

/** The two lines the pane shows, also what Copy Version Info copies. */
export function versionLines(about: AboutInfo): [string, string] {
  const format =
    about.formatVersion === null
      ? null
      : `Library format ${about.formatVersion}`;
  return [
    `TinyDocy ${about.version}`,
    [
      format,
      `Electron ${about.electron}`,
      `Chrome ${about.chrome}`,
      `Node ${about.node}`,
    ]
      .filter(Boolean)
      .join(" · "),
  ];
}

export function AboutPane({ bridge }: { bridge: TinydocyBridge }) {
  const [about, setAbout] = useState<AboutInfo | null>(null);

  useEffect(() => {
    void bridge.invoke("app.about", {}).then((result) => {
      if (result.ok) setAbout(result.value);
    });
  }, [bridge]);

  const copy = async () => {
    if (!about) return;
    try {
      await navigator.clipboard.writeText(versionLines(about).join("\n"));
      announce("Version info copied.", { done: true });
    } catch {
      announce("The version info couldn't be copied.");
    }
  };

  const lines = about ? versionLines(about) : null;
  return (
    <>
      <div className="st-row">
        <TinyDocyMark className="st-mark" />
        <p className="st-version">{lines?.[0] ?? "TinyDocy"}</p>
        <p className="st-hint">{lines?.[1] ?? "…"}</p>
        <div className="st-buttons">
          <Button
            variant="outline"
            size="sm"
            disabled={!about}
            onClick={() => void copy()}
          >
            Copy Version Info
          </Button>
        </div>
      </div>
      <nav className="st-row st-links" aria-label="About TinyDocy">
        <Button
          variant="link"
          size="sm"
          onClick={() => void bridge.invoke("app.whatsNew", {})}
        >
          Release notes
        </Button>
        {ABOUT_LINKS.map(([label, url]) => (
          <Button
            key={url}
            variant="link"
            size="sm"
            onClick={() => void bridge.invoke("shell.openLink", { url })}
          >
            {label}
          </Button>
        ))}
      </nav>
    </>
  );
}
