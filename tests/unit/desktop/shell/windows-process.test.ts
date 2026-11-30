/**
 * The release smoke reads `Get-Process` on Windows to wait for a visible
 * window before its graceful close, and to tell a missed close from a hung
 * main thread when the app doesn't exit.
 */
import { expect, test } from "bun:test";

import { parseProcessState } from "@/desktop/build/windows-process";

test("parses PowerShell's handle|responding|threads line", () => {
  expect(parseProcessState("1704280|True|41\r\n")).toEqual({
    mainWindowHandle: 1704280,
    responding: true,
    threads: 41,
  });
  expect(parseProcessState("0|False|12")).toEqual({
    mainWindowHandle: 0,
    responding: false,
    threads: 12,
  });
});

test("a gone process or unexpected output reads as null", () => {
  expect(parseProcessState("")).toBeNull();
  expect(parseProcessState("Get-Process : Cannot find a process")).toBeNull();
  expect(parseProcessState("12|Maybe|3")).toBeNull();
});
