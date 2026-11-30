/** Paths as Settings shows them (P2.9b). Electron-free. */
import { homedir } from "node:os";
import { sep } from "node:path";

/** A path as people read it: `~` for the home folder. */
export function displayPath(path: string, home = homedir()): string {
  if (path === home) return "~";
  return path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
}
