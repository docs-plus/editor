/**
 * Install identifiers and the app origin (desktop architecture D-A11; plan
 * D33). Everything that names the app on disk or to the OS reads from here,
 * so a rename after the trademark search touches one module. The first
 * signed Gate 3 build freezes these values.
 */

/** The privileged scheme the renderer is served from. */
export const APP_SCHEME = "app";
export const APP_HOST = "tinydocy";
/**
 * `app://tinydocy`. Compare with `${url.protocol}//${url.host}`, never
 * `url.origin`: Node reports `"null"` for a non-special scheme (spike S1).
 */
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

/**
 * Deep links: `tinydocy://`, `tinydocy://local/<uuid>` and
 * `tinydocy://open?server=<host>&id=<share_id>#…` (`lib/sharing/deep-link.ts`).
 */
export const DEEP_LINK_SCHEME = "tinydocy";

/**
 * The share server a v1 build joins from a deep link (seam S5b). A link
 * naming any other `server=` is refused with "TinyDocy can't open links from
 * other servers yet" until self-hosted servers (T3).
 */
export const DEFAULT_SHARE_HOST = "tiny.docs.plus";

/** File types the shell accepts from `argv` and `open-file` (import is P2.8). */
export const OPENABLE_EXTENSIONS = {
  ".md": "md",
  ".html": "html",
  ".tinydoc": "tinydoc",
} as const;

export type OpenableKind =
  (typeof OPENABLE_EXTENSIONS)[keyof typeof OPENABLE_EXTENSIONS];

/**
 * The Referer main sets on YouTube player frames, which arrive with none or
 * an `app:` one: YouTube refuses an embed without a web Referer (Error 153,
 * spike S1). The website's origin, the same value the web app sends.
 */
export const EMBED_REFERER = "https://tiny.docs.plus/";

/**
 * Help › TinyDocy Help and Report a Problem… (UX §2.4). Fixed `https` pages
 * main opens in the system browser; the bundled Help pages (P2.9b) replace
 * the first. Report a Problem offers email first (`report-problem.ts`).
 */
export const HELP_URL = "https://github.com/docs-plus/editor#readme";
/** The `desktop-bug` issue form (Report a Problem's GitHub choice, P3.4). */
export const REPORT_URL =
  "https://github.com/docs-plus/editor/issues/new?template=desktop-bug.yml";

/**
 * The desktop update feed (P3.3, plan §8.3): a generic electron-updater
 * feed on the owner's host, never GitHub (K8). A build may name another
 * with `TINYDOCY_UPDATE_FEED_URL` (`desktop/build/build.ts`); the
 * electron-builder `publish` block names the same default. Provisioning
 * its DNS and TLS is an owner action (docs/operations/desktop-update-feed.md).
 */
export const DEFAULT_UPDATE_FEED_URL =
  "https://updates.tiny.docs.plus/desktop/";

/**
 * Where "Download update" sends a person when this install can't update
 * itself (a `.deb`, an unverified Linux manifest, the x64 build on an Arm
 * computer). The download page itself is Q16 (`/download`).
 */
export const DOWNLOAD_PAGE_URL = "https://tiny.docs.plus/download";
