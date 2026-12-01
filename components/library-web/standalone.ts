/** Installed (Home Screen, Dock): Safari's 7-day cap doesn't apply there. */
export function isStandalone(): boolean {
  return (
    window.matchMedia?.("(display-mode: standalone)").matches === true ||
    window.matchMedia?.("(display-mode: window-controls-overlay)").matches ===
      true
  );
}
