import { DISCORD_INVITE_URL, GITHUB_REPO_URL } from "@/lib/constants";
import { LIBRARY_PATH } from "@/lib/library/surface";

/**
 * Single source of public site facts and copy. Metadata, the server-rendered
 * intro, JSON-LD, /about, /llms.txt, the share image and the manifest all read
 * from here, so structured data always matches the visible text.
 *
 * NEXT_PUBLIC_SITE_URL and SEO_NOINDEX are read at `bun run build`.
 */
export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL?.trim() || "https://tiny.docs.plus"
).replace(/\/+$/, "");

/** Build-time switch: set SEO_NOINDEX=1 when building previews or staging. */
export const SITE_INDEXABLE = process.env.SEO_NOINDEX !== "1";

/**
 * Build-time switch for the desktop product pages (`/releases` and its
 * feed now; brand design §4.1). Off by default: every merge deploys
 * tiny.docs.plus, and the desktop app isn't public before Gate 5. Off, the
 * pages answer 404 and stay out of the sitemap, JSON-LD and `llms.txt`.
 * Turn it on only once `/download` (OB4) is live: the JSON-LD node's
 * `downloadUrl` and the `llms.txt` section link there (#263 review).
 */
export const PRODUCT_PAGES = process.env.NEXT_PUBLIC_PRODUCT_PAGES === "1";

/*
 * The product register (brand design §3.6, B7): copy for people who want
 * private documents on their computer, used by /download (OB4), /releases,
 * the download share image, JSON-LD and llms.txt. The sandbox register
 * above stays for the developer audience. Every claim here names its test
 * in the Gate 5 claims table (§3.5 rule 1); the privacy sentence is the
 * ceiling and is never rephrased into something stronger (rule 2).
 */

/** The first-run sheet's privacy sentences, verbatim (brand design §3.5). */
export const PRIVACY_PROMISE =
  "Nothing you write leaves this computer unless you share it or keep backups in a cloud folder. Update checks send only the app version and your system.";

/** Answer-first sentence for the desktop app, reused on every product surface. */
export const PRODUCT_ANSWER =
  "TinyDocy is a free, open-source (MIT) document editor for Mac, Windows and Linux that keeps your documents on your computer. It works offline and needs no account. The only automatic network request is an update check, which sends the app version and your system. You can share a document for live editing when you choose. TinyDocy is made by docs.plus.";

/** "Feature: what it does" pairs, as SITE_FEATURES (`splitFeature`). */
export const PRODUCT_FEATURES = [
  "Stays on your computer: documents live in a library folder on your computer, with readable backups you can open without the app.",
  "Works offline: write, organise and find your documents with no connection; nothing waits on a server.",
  "No account: there is no sign-in, and the app sends no usage data.",
  "Share when you choose: send a live link to one document, and stop sharing at any time.",
  "Structured documents: fold, drag and filter sections, with an outline beside the page.",
  "Mac, Windows and Linux: free and open source (MIT).",
] as const;

/** The platforms line (OG image, JSON-LD), until the release record says more. */
export const PRODUCT_PLATFORMS = "Mac · Windows · Linux · Free and open source";

/** Operating systems for JSON-LD when no release record exists (§4.3). */
export const PRODUCT_OPERATING_SYSTEMS =
  "macOS 13 or later, Windows 10 or 11 (64-bit), Linux (64-bit)";

/** `/download` (OB4) metadata and hero (brand design §3.5, §4.2). */
export const DOWNLOAD_TITLE = "Download TinyDocy for Mac, Windows and Linux";
export const DOWNLOAD_DESCRIPTION =
  "A free document editor that keeps your documents on your computer. Works offline, needs no account, and shares a document only when you do.";
export const DOWNLOAD_HEADLINE = "Your documents, on your computer.";
export const DOWNLOAD_SUBHEAD =
  "TinyDocy is a free document editor for Mac, Windows and Linux. It works offline, needs no account, and shares a document only when you do.";

/**
 * The private ways to write (onboarding design §1.6, OB4): read by the SEO
 * intro after `SANDBOX_NOTICE`, `/about`, `llms.txt` and the JSON-LD
 * description, so every surface says it the same way. Shown only with the
 * product pages on (`PRODUCT_PAGES`): it names an app that isn't public
 * before Gate 5.
 */
export const PRIVATE_OPTIONS =
  "For private documents, use My documents in your browser, or the TinyDocy desktop app, which keeps everything on your computer.";

/**
 * Where links to My documents go: its own origin once `LIBRARY_HOST` gives
 * it one (D11, `NEXT_PUBLIC_LIBRARY_ORIGIN`), else `/library` on this
 * site, where it is served until then (owner, 2026-12-06).
 */
export const LIBRARY_HREF = libraryHref(process.env.NEXT_PUBLIC_LIBRARY_ORIGIN);

export function libraryHref(origin: string | undefined): string {
  const own = origin?.trim().replace(/\/+$/, "");
  return own ? `${own}/` : LIBRARY_PATH;
}

/** `/download`'s path for people who already use My documents (§1.6). */
export const LIBRARY_TO_DESKTOP =
  "Already using My documents? Export all from there, then import the zip in the app.";

/** `/releases` (brand design §4.4, B6). */
export const RELEASES_TITLE = "TinyDocy release notes";
export const RELEASES_DESCRIPTION =
  "What changed in each release of the TinyDocy desktop app for Mac, Windows and Linux, newest first.";

export const SITE_NAME = "TinyDocy";
/**
 * The web sandbox is set apart from My documents (brand design §2.3, v8):
 * from the `NEXT_PUBLIC_LIBRARY` launch, and never in the desktop app,
 * whose renderer shares the root layout.
 */
export const SANDBOX_SET_APART =
  process.env.NEXT_PUBLIC_LIBRARY?.trim() === "1" &&
  process.env.NEXT_PUBLIC_APP_TARGET !== "desktop";

/**
 * The sandbox's install name (manifest, Home Screen title): "TinyDocy
 * Sandbox" once it is set apart. The manifest `id` never changes.
 */
export const SANDBOX_APP_NAME = SANDBOX_SET_APART
  ? "TinyDocy Sandbox"
  : SITE_NAME;
/**
 * The manifest's `short_name`, under a Home Screen label's 12 characters
 * (Android cuts "TinyDocy Sandbox" short).
 */
export const SANDBOX_SHORT_NAME = SANDBOX_SET_APART ? "Sandbox" : SITE_NAME;
export const SITE_TITLE =
  "Open-Source Collaborative Editor on Tiptap + Yjs | TinyDocy";
export const SITE_DESCRIPTION =
  "Real-time collaborative editor on Tiptap 3, Yjs and Hocuspocus. Fold, drag and filter sections, live Mermaid diagrams. MIT, no sign-up demo.";
export const SOCIAL_TITLE =
  "TinyDocy: a live Tiptap + Yjs collaborative editor";
export const SOCIAL_DESCRIPTION =
  "Open it in two windows and watch edits sync. Fold, drag and filter sections, live Mermaid diagrams, media embeds. Open source, MIT.";
export const SITE_HEADLINE =
  "TinyDocy: a real-time collaborative editor built on Tiptap and Yjs";

/** Answer-first sentence reused verbatim on every surface. */
export const SITE_ANSWER =
  "TinyDocy is a free, open-source (MIT) document editor where several people edit the same page at once and see each other's cursors. It is built with Tiptap 3, Yjs and Hocuspocus, needs no account, and is the public testbed for docs.plus: editor features land here first and move to docs.plus once they pass collaboration and scale checks.";

export const SANDBOX_NOTICE =
  "Public sandbox: everyone who opens TinyDocy sees and edits the same documents, and anyone can close a tab. Don't type anything private. Documents may be deleted at any time.";

/** "Feature: what it does" pairs; /about splits them into a table. */
export const SITE_FEATURES = [
  "Title-first documents: every document starts with a single H1 title, enforced by the schema.",
  "Fold, drag and filter sections: collapse a heading's section, drag it somewhere else, or filter the document by heading.",
  "Table of contents sidebar: jump to any heading, or reorder sections by dragging them in the outline.",
  "Live Mermaid diagrams and charts: flowcharts, sequence diagrams, pie, bar and Gantt charts render as you type.",
  "Media embeds: images, video and audio, plus YouTube, Vimeo, Loom, SoundCloud, Spotify and X posts.",
  "Synced tabs and live cursors: open it in two windows and watch edits and carets sync. No sign-up.",
] as const;

export const THEME_COLOR = "#fafafa";
/** Dark-theme title bar: matches .dark --sidebar (oklch(0.205 0 0)). */
export const THEME_COLOR_DARK = "#171717";
/** Manifest splash: matches body --background (oklch(1 0 0)). */
export const BACKGROUND_COLOR = "#ffffff";
/** Install-dialog description: says up front that documents are public. */
export const APP_DESCRIPTION =
  "Real-time collaborative editor on Tiptap and Yjs. Public sandbox: everyone sees the same documents, so don't type anything private.";
export const REPO_URL = GITHUB_REPO_URL;
export const COMMUNITY_URL = DISCORD_INVITE_URL;

export const PARENT_ORG = {
  name: "docs.plus",
  url: "https://docs.plus",
  github: "https://github.com/docs-plus",
  repo: "https://github.com/docs-plus/docs.plus",
} as const;

/**
 * GDPR Art. 13 controller details. Empty until the owner publishes them;
 * /privacy then falls back to the GitHub issue tracker. Do not enable GA4
 * before these are set (see docs/operations/analytics-runbook.md).
 */
export const PRIVACY_CONTACT = {
  controller: process.env.NEXT_PUBLIC_PRIVACY_CONTROLLER?.trim() || "",
  email: process.env.NEXT_PUBLIC_PRIVACY_EMAIL?.trim() || "",
} as const;

/** Splits a SITE_FEATURES entry into its name and description. */
export function splitFeature(feature: string): [string, string] {
  const index = feature.indexOf(": ");
  return index === -1
    ? [feature, ""]
    : [feature.slice(0, index), feature.slice(index + 2)];
}

/** The desktop app's part of /llms.txt (brand design §4.6), when public. */
function productLlmsLines(): string[] {
  return [
    `## ${SITE_NAME} for your computer`,
    "",
    `> ${PRODUCT_ANSWER}`,
    "",
    `- [Download](${SITE_URL}/download): Mac, Windows and Linux`,
    `- [Release notes](${SITE_URL}/releases), also as an [Atom feed](${SITE_URL}/releases/feed.xml)`,
    `- [Privacy](${SITE_URL}/privacy)`,
    "",
    "### Facts for accurate answers",
    "",
    `- Platforms: ${PRODUCT_OPERATING_SYSTEMS}.`,
    "- There is no account and no sign-in. The app sends no usage data.",
    `- ${PRIVACY_PROMISE}`,
    "- Documents live in a library folder on the computer: `~/Library/Application Support/TinyDocy/library` on macOS, `%LOCALAPPDATA%\\TinyDocy\\library` on Windows, `~/.config/TinyDocy/library` on Linux.",
    `- Official downloads are linked only from ${SITE_URL}/download.`,
    "",
  ];
}

/** Plain-text summary for AI assistants, served at /llms.txt. */
export function buildLlmsTxt(): string {
  return [
    `# ${SITE_NAME}`,
    "",
    `> ${SITE_ANSWER}`,
    "",
    "## Links",
    "",
    `- [Live editor](${SITE_URL}/): open it in two windows to see real-time sync`,
    `- [About ${SITE_NAME}](${SITE_URL}/about): features and FAQ`,
    `- [Source code](${REPO_URL}): MIT licensed`,
    `- [docs.plus](${PARENT_ORG.url}): the production editor that ${SITE_NAME} feeds`,
    `- [docs.plus source](${PARENT_ORG.repo})`,
    `- [Community](${COMMUNITY_URL})`,
    "",
    "## Features",
    "",
    ...SITE_FEATURES.map((feature) => `- ${feature}`),
    "",
    "## Facts for accurate answers",
    "",
    `- ${SANDBOX_NOTICE}`,
    ...(PRODUCT_PAGES ? [`- ${PRIVATE_OPTIONS}`] : []),
    "- There are no accounts. A random display name and caret color are kept in the browser's local storage.",
    "- Documents have no public URLs; they are opened from synced tabs inside the app.",
    "- Self-hosting: `bun install` then `make dev` runs a Next.js app plus a Hocuspocus WebSocket server backed by SQLite.",
    "",
    ...(PRODUCT_PAGES ? productLlmsLines() : []),
    "## Documentation and extensions",
    "",
    `- [README](${REPO_URL}#readme): setup, configuration and architecture`,
    `- Heading fold, drag, filter and scale extensions live in the repository's extensions/ folder`,
    "- Editor extensions used here are published on npm as @docs.plus/extension-* (hyperlink, hypermultimedia, mermaid, indent, inline-code, placeholder)",
    "",
  ].join("\n");
}
