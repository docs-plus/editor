/**
 * Help › Report a Problem… (P3.4; test and release strategy §4.5): the
 * dialog's choices and the two URLs main opens. Neither ever carries
 * document content; the mail goes only to a plain, validated address.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { parse } from "yaml";

import {
  feedbackAddress,
  formOs,
  osLine,
  type ReportContext,
  reportBody,
  reportChoice,
  reportDialog,
  reportIssueUrl,
  reportMailto,
  reportTarget,
} from "@/desktop/main/report-problem";
import { REPORT_URL } from "@/desktop/shared/app-identity";

const context: ReportContext = {
  version: "0.2.0-beta.1",
  platform: "darwin",
  osVersion: "15.2",
  arch: "arm64",
};

describe("the feedback address", () => {
  test("is a plain address or nothing", () => {
    expect(feedbackAddress("feedback@docs.plus")).toBe("feedback@docs.plus");
    expect(feedbackAddress("  beta+desktop@docs.plus ")).toBe(
      "beta+desktop@docs.plus",
    );
    for (const raw of [
      undefined,
      "",
      "not-an-address",
      "a@b",
      "a@docs.plus?bcc=x@evil.example",
      "a@docs.plus&body=hi",
      "Name <a@docs.plus>",
      "a b@docs.plus",
      "a@docs.plus,b@docs.plus",
      "a@docs.plus\r\nbcc: x@evil.example",
      // Percent-encoded: a mail app decodes them into a header break or a `?`.
      "x%0D%0ABcc%3Aevil@example.com",
      "a%3Fbcc%3Devil@example.com",
    ])
      expect(feedbackAddress(raw)).toBeNull();
  });
});

describe("the dialog", () => {
  test("Email is the default when the alias exists", () => {
    const dialog = reportDialog(true);
    expect(dialog.buttons).toEqual(["Email…", "GitHub…", "Cancel"]);
    expect(dialog.defaultId).toBe(0);
    expect(dialog.cancelId).toBe(2);
    expect(dialog.detail).toContain("No account needed.");
    expect(dialog.detail).toContain("Nothing from your documents is included");
    expect(reportChoice(dialog, 0)).toBe("email");
    expect(reportChoice(dialog, 1)).toBe("github");
    expect(reportChoice(dialog, 2)).toBe("cancel");
    expect(reportChoice(dialog, 7)).toBe("cancel");
  });

  test("without an alias it offers GitHub only", () => {
    const dialog = reportDialog(false);
    expect(dialog.buttons).toEqual(["GitHub…", "Cancel"]);
    expect(dialog.cancelId).toBe(1);
    expect(dialog.detail).toContain("Nothing from your documents is included");
    expect(reportChoice(dialog, 0)).toBe("github");
    expect(reportChoice(dialog, -1)).toBe("cancel");
  });
});

describe("the mail", () => {
  test("has the subject, the form and the versions, nothing else", () => {
    const url = new URL(reportMailto("feedback@docs.plus", context));
    expect(url.protocol).toBe("mailto:");
    expect(url.pathname).toBe("feedback@docs.plus");
    expect([...url.searchParams.keys()]).toEqual(["subject", "body"]);
    expect(url.searchParams.get("subject")).toBe(
      "TinyDocy 0.2.0-beta.1 problem",
    );
    const body = url.searchParams.get("body") ?? "";
    expect(body).toBe(reportBody(context));
    for (const line of [
      "What did you do?",
      "What did you expect?",
      "What happened instead?",
      "Is a document missing or wrong? (yes / no)",
      "Please don't paste document text unless you want us to read it.",
      "TinyDocy 0.2.0-beta.1",
      "macOS 15.2 (arm64)",
    ])
      expect(body).toContain(line);
    expect(body).toContain("\r\n");
  });

  test("names each OS", () => {
    expect(
      osLine({
        ...context,
        platform: "win32",
        osVersion: "10.0.26100",
        arch: "x64",
      }),
    ).toBe("Windows 10.0.26100 (x64)");
    expect(osLine({ ...context, platform: "linux", osVersion: "6.8.0" })).toBe(
      "Linux 6.8.0 (arm64)",
    );
  });
});

describe("the issue form", () => {
  test("opens desktop-bug with the version filled in", () => {
    const url = new URL(reportIssueUrl(context));
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://github.com/docs-plus/editor/issues/new",
    );
    expect(url.searchParams.get("template")).toBe("desktop-bug.yml");
    expect(url.searchParams.get("version")).toBe("0.2.0-beta.1");
    expect(url.searchParams.get("os")).toBe("macOS (Apple silicon)");
    expect(REPORT_URL).toContain("template=desktop-bug.yml");
  });

  test("a choice maps to one URL, or none", () => {
    expect(reportTarget("email", "feedback@docs.plus", context)).toStartWith(
      "mailto:feedback@docs.plus?",
    );
    expect(reportTarget("email", null, context)).toBeNull();
    expect(reportTarget("github", null, context)).toBe(reportIssueUrl(context));
    expect(reportTarget("cancel", "feedback@docs.plus", context)).toBeNull();
  });
});

describe("the form's OS field", () => {
  const form = parse(
    readFileSync(
      join(
        import.meta.dir,
        "../../../../.github/ISSUE_TEMPLATE/desktop-bug.yml",
      ),
      "utf8",
    ),
  ) as { body: { id?: string; attributes: { options?: string[] } }[] };
  const options =
    form.body.find((field) => field.id === "os")?.attributes.options ?? [];

  test("is prefilled with one of the dropdown's own labels", () => {
    const cases: [ReportContext, string][] = [
      [context, "macOS (Apple silicon)"],
      [{ ...context, arch: "x64" }, "macOS (Intel)"],
      [
        { ...context, platform: "win32", osVersion: "10.0.26100", arch: "x64" },
        "Windows 11",
      ],
      [
        { ...context, platform: "win32", osVersion: "10.0.19045", arch: "x64" },
        "Windows 10",
      ],
      [{ ...context, platform: "linux", osVersion: "6.8.0" }, "Linux (other)"],
    ];
    for (const [machine, label] of cases) {
      expect(formOs(machine)).toBe(label);
      expect(options).toContain(label);
    }
  });
});
