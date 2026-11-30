/**
 * The release smoke's view of the app's process on Windows (PowerShell
 * `Get-Process`): whether it has a visible main window, which `taskkill`
 * without `/F` needs to post its WM_CLOSE to, and whether its main thread
 * answers window messages.
 */

/** Windows: what PowerShell's Get-Process says about the app's process. */
export type WindowsProcessState = {
  mainWindowHandle: number;
  responding: boolean;
  threads: number;
};

/** Parses `<handle>|<True|False>|<threads>`, or null when the process is gone. */
export function parseProcessState(line: string): WindowsProcessState | null {
  const match = /^(\d+)\|(True|False)\|(\d+)$/.exec(line.trim());
  if (!match) return null;
  return {
    mainWindowHandle: Number(match[1]),
    responding: match[2] === "True",
    threads: Number(match[3]),
  };
}

export function windowsProcessState(pid: number): WindowsProcessState | null {
  const script = `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { "$([int64]$p.MainWindowHandle)|$($p.Responding)|$($p.Threads.Count)" }`;
  const result = Bun.spawnSync(
    ["powershell", "-NoProfile", "-NonInteractive", "-Command", script],
    { stdout: "pipe", stderr: "pipe" },
  );
  return parseProcessState(result.stdout.toString());
}
