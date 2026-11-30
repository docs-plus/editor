/**
 * Help › Report a Problem… (plan P3.4; test and release strategy §4.5; D31).
 * Electron-free, so the unit tests pin every string the user sees and every
 * URL main opens:
 * - a small native dialog with Email (the default) and GitHub;
 * - Email opens the mail app on a `mailto:` to the feedback alias, with a
 *   subject, a short form and the app and OS versions. No account needed;
 * - GitHub opens the `desktop-bug` issue form with the version filled in.
 *
 * Nothing from the user's documents is ever put in either: no text, no
 * titles, no files. The person adds what they choose in their own mail app
 * or browser, before sending.
 *
 * The alias is set at build time (`TINYDOCY_FEEDBACK_EMAIL`, inlined by
 * `desktop/build/build.ts`). Until the owner creates it the value is empty
 * and the dialog offers GitHub only.
 */

import { REPORT_URL } from "../shared/app-identity";

/**
 * A plain address only: no display name, no `?` or `&` that could add
 * `mailto:` headers (cc, bcc, body), no spaces or angle brackets, and no
 * `%`: a mail app decodes `%0D%0A` or `%3F` in the address into a header
 * break or a `?` (#239 review).
 */
const EMAIL =
  /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63})+$/;

/** The validated alias, or null when it is unset or unusable. */
export function feedbackAddress(raw: string | undefined): string | null {
  const value = raw?.trim() ?? "";
  return value.length <= 254 && EMAIL.test(value) ? value : null;
}

/**
 * The alias this build mails, or null. Release builds inline the value at
 * build time; test builds read it at launch, so a spec can set it.
 */
export const FEEDBACK_EMAIL = feedbackAddress(
  process.env.TINYDOCY_FEEDBACK_EMAIL,
);

export type ReportContext = {
  /** `app.getVersion()`. */
  version: string;
  platform: string;
  /** `process.getSystemVersion()`. */
  osVersion: string;
  arch: string;
};

const OS_NAMES: Record<string, string> = {
  darwin: "macOS",
  win32: "Windows",
  linux: "Linux",
};

export function osLine(context: ReportContext): string {
  const name = OS_NAMES[context.platform] ?? context.platform;
  return `${name} ${context.osVersion} (${context.arch})`;
}

export function reportSubject(version: string): string {
  return `TinyDocy ${version} problem`;
}

/** The form the mail opens with; CRLF, as `mailto:` bodies want (RFC 6068). */
export function reportBody(context: ReportContext): string {
  return [
    "What did you do?",
    "",
    "",
    "What did you expect?",
    "",
    "",
    "What happened instead?",
    "",
    "",
    "Is a document missing or wrong? (yes / no)",
    "",
    "",
    "Diagnostics (optional): if your version has Help › Copy Diagnostics, paste them here.",
    "Please don't paste document text unless you want us to read it.",
    "",
    "--",
    `TinyDocy ${context.version}`,
    osLine(context),
  ].join("\r\n");
}

export function reportMailto(to: string, context: ReportContext): string {
  const subject = encodeURIComponent(reportSubject(context.version));
  const body = encodeURIComponent(reportBody(context));
  return `mailto:${to}?subject=${subject}&body=${body}`;
}

/**
 * The `desktop-bug` form's OS dropdown option for this machine. A prefill
 * must match an option's label exactly, so this picks one rather than
 * sending `osLine()`: Windows 11 reports itself as 10.0 with build 22000
 * or later.
 */
export function formOs(context: ReportContext): string {
  if (context.platform === "darwin")
    return context.arch === "arm64" ? "macOS (Apple silicon)" : "macOS (Intel)";
  if (context.platform === "win32") {
    const build = Number(context.osVersion.split(".")[2] ?? 0);
    return build >= 22000 ? "Windows 11" : "Windows 10";
  }
  return "Linux (other)";
}

export function reportIssueUrl(context: ReportContext): string {
  const version = encodeURIComponent(context.version);
  const os = encodeURIComponent(formOs(context));
  return `${REPORT_URL}&version=${version}&os=${os}`;
}

export type ReportChoice = "email" | "github" | "cancel";

export type ReportDialog = {
  message: string;
  detail: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
  /** What each button does, by index. */
  choices: ReportChoice[];
};

const PRIVACY =
  "Nothing from your documents is included. Add a screenshot or text only if you choose to.";

export function reportDialog(hasEmail: boolean): ReportDialog {
  const choices: ReportChoice[] = hasEmail
    ? ["email", "github", "cancel"]
    : ["github", "cancel"];
  const labels: Record<ReportChoice, string> = {
    email: "Email…",
    github: "GitHub…",
    cancel: "Cancel",
  };
  return {
    message: "Report a problem",
    detail: hasEmail
      ? `Email opens your mail app with a short form to fill in. No account needed.\n\nGitHub needs an account, and the report is public.\n\n${PRIVACY}`
      : `GitHub opens a short form in your browser. It needs an account, and the report is public.\n\n${PRIVACY}`,
    buttons: choices.map((choice) => labels[choice]),
    defaultId: 0,
    cancelId: choices.length - 1,
    choices,
  };
}

/** What a dialog answer means; anything unexpected is Cancel. */
export function reportChoice(dialog: ReportDialog, response: number) {
  return dialog.choices[response] ?? "cancel";
}

/** The URL to open for a choice, or null for Cancel. */
export function reportTarget(
  choice: ReportChoice,
  to: string | null,
  context: ReportContext,
): string | null {
  if (choice === "email" && to) return reportMailto(to, context);
  if (choice === "github") return reportIssueUrl(context);
  return null;
}
