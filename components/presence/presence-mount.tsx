"use client";

/**
 * The sandbox's presence slot (P4.7), at the end of the tab bar. Presence
 * lands dark: `editor-app.tsx` renders this only with
 * `NEXT_PUBLIC_PRESENCE=1`, or in development, where it loads only when a
 * test set `window.__TINYDOCY_PRESENCE` (as the e2e hooks `__HOCUS_URL`
 * do). It lives outside the editor chunk and imports nothing from it; the
 * presence chunk loads after mount.
 */
import { type ComponentType, useEffect, useState } from "react";

export function PresenceMount() {
  const [Presence, setPresence] = useState<ComponentType | null>(null);
  useEffect(() => {
    const asked =
      process.env.NEXT_PUBLIC_PRESENCE === "1" ||
      (window as { __TINYDOCY_PRESENCE?: boolean }).__TINYDOCY_PRESENCE ===
        true;
    if (!asked) return;
    let cancelled = false;
    void import("./sandbox-presence").then((module) => {
      if (!cancelled) setPresence(() => module.SandboxPresence);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return Presence ? <Presence /> : null;
}
