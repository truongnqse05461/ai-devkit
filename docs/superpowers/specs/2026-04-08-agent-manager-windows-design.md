# Agent-Manager Windows Support — Design Spec

**Date:** 2026-04-08  
**Status:** Proposed  
**Scope:** Full parity with Mac/Linux — process detection + terminal focus + keystroke injection  
**Target platforms:** Windows 10 / Windows 11  
**Target terminals:** Windows Terminal, VS Code integrated terminal  

---

## Background

`@ai-devkit/agent-manager` detects running AI agents (Claude Code, Gemini CLI, Codex, etc.),
reads their session state, and can focus the correct terminal window and send keystrokes to
them. It currently supports macOS and Linux only, due to three layers of Unix coupling:

1. **Process detection** — `ps aux`, `lsof`, `pwdx` (Unix-only shell tools)
2. **Session timestamps** — `stat` with platform-specific flags
3. **Terminal control** — AppleScript (`osascript`) for iTerm2 / Terminal.app focus and input

This spec describes how to extend the package to full Windows parity using the Platform
Abstraction Layer approach.

---

## Approach: Platform Abstraction Layer (Option A)

Add `*.win.ts` companion files for each platform-specific module. Each original file gains
a single `if (isWindows)` dispatch at the top — all existing Unix code is untouched.

### Why this approach

- Follows the existing pattern in `session.ts` (already branches on `darwin` vs `linux`)
- Unix code is zero-touch — no regression risk
- Windows code is fully isolated and independently testable
- Minimal surface area: 5 new files, 4 targeted changes to existing files

---

## File Changes

### New files

| File | Purpose |
|------|---------|
| `src/utils/platform.ts` | `isWindows` constant + shared `execPS()` helper |
| `src/utils/process.win.ts` | PowerShell-based process detection |
| `src/utils/session.win.ts` | PowerShell-based file birthtime query |
| `src/terminal/TerminalFocusManager.win.ts` | Windows Terminal + VS Code focus |
| `src/terminal/TtyWriter.win.ts` | Keystroke injection via SendKeys |

### Modified files (dispatch only)

| File | Change |
|------|--------|
| `src/utils/process.ts` | Import `process.win.ts`; add `if (isWindows)` dispatch at top of each exported function |
| `src/utils/session.ts` | Import `session.win.ts`; replace `darwin`/`linux` branch with `isWindows` branch |
| `src/terminal/TerminalFocusManager.ts` | Import `TerminalFocusManager.win.ts`; add Windows dispatch |
| `src/terminal/TtyWriter.ts` | Import `TtyWriter.win.ts`; add Windows dispatch |

### Unchanged

All adapter files (`ClaudeCodeAdapter.ts`, `CodexAdapter.ts`), `AgentManager.ts`,
`utils/matching.ts`, session JSONL parsing, and all existing tests — zero changes.

---

## Detailed Design

### `src/utils/platform.ts`

Single source of truth for platform detection and PowerShell invocation.

```ts
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const isWindows = process.platform === 'win32';

export async function execPS(script: string): Promise<string> {
  const { stdout } = await execFileAsync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    script,
  ]);
  return stdout.trim();
}
```

All `*.win.ts` files import `execPS` from here. PowerShell is never invoked directly anywhere
else — centralises the invocation contract.

---

### `src/utils/process.win.ts` — Process Detection

**Replaces:** `ps aux | grep`, `lsof`, `pwdx`

#### Process list

```powershell
Get-WmiObject Win32_Process |
  Select-Object ProcessId, Name, ExecutablePath, CommandLine, ParentProcessId |
  ConvertTo-Json -Depth 2
```

Returns JSON array; parsed in TypeScript to match the `ProcessInfo` interface.

#### Working directory

```powershell
[System.Diagnostics.Process]::GetProcessById($pid).MainModule.FileName
```

For same-user processes this reliably returns the executable path. CWD is not directly
exposed by Win32 without `NtQueryInformationProcess` (requires native addon). Instead we
fall back to the **session file birthtime matching heuristic** (already exists in
`utils/matching.ts`) — same path used when `lsof` fails on Linux.

#### Console window handle

Each process exposes `MainWindowHandle` — used to identify which terminal host owns the
agent process. Stored alongside PID in the returned `ProcessInfo`.

#### Dispatch pattern (same in all 4 files)

```ts
// process.ts
import { isWindows } from './platform';
import * as win from './process.win';

export async function getRunningProcesses(): Promise<ProcessInfo[]> {
  if (isWindows) return win.getRunningProcesses();
  // ... existing Unix implementation unchanged
}
```

---

### `src/utils/session.win.ts` — File Birthtime

**Replaces:** `stat -f '%B %N'` (macOS) and `stat --format='%W %n'` (Linux)

```powershell
(Get-Item 'C:\path\to\session.json').CreationTime.ToFileTimeUtc()
```

Returns a Windows FILETIME (100-nanosecond intervals since 1601-01-01). Converted to Unix
timestamp in TypeScript:

```ts
const unixMs = (Number(filetimeUtc) - 116444736000000000n) / 10000n;
```

---

### `src/terminal/TerminalFocusManager.win.ts` — Terminal Focus

**Replaces:** `pgrep -x iTerm2` + AppleScript focus

#### Windows Terminal detection

1. Walk the agent's parent PID chain using `Win32_Process.ParentProcessId`
2. Identify a `WindowsTerminal.exe` ancestor
3. Retrieve its `MainWindowHandle`

#### VS Code detection

1. Walk parent PID chain to find `Code.exe` ancestor
2. Retrieve `MainWindowHandle`

#### Focus operation

Use an inline PowerShell P/Invoke to call `SetForegroundWindow`:

```powershell
Add-Type -TypeDefinition @"
  using System;
  using System.Runtime.InteropServices;
  public class Win32 {
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmd);
  }
"@
[Win32]::ShowWindow([IntPtr]$handle, 9)   # SW_RESTORE if minimised
[Win32]::SetForegroundWindow([IntPtr]$handle)
```

This is the Windows equivalent of AppleScript's `activate` command.

---

### `src/terminal/TtyWriter.win.ts` — Keystroke Injection

**Replaces:** AppleScript `keystroke` for iTerm2 / Terminal.app

#### Strategy

Use `WScript.Shell.SendKeys` after activating the target window:

```powershell
$wsh = New-Object -ComObject WScript.Shell
$wsh.AppActivate($windowTitle)
Start-Sleep -Milliseconds 100   # allow focus to settle
$wsh.SendKeys($escapedText + '{ENTER}')
```

`SendKeys` special characters (`+`, `^`, `%`, `~`, `{`, `}`, `[`, `]`) are escaped before
sending.

#### Windows Terminal

1. Focus the WT window via `TerminalFocusManager.win.ts`
2. `SendKeys` to the active pane (WT forwards input to the focused pane)

#### VS Code integrated terminal

1. Focus VS Code window
2. `SendKeys` — VS Code routes input to the active terminal panel

#### Escape helper

```ts
function escapeWshSendKeys(text: string): string {
  return text.replace(/[+^%~(){}[\]]/g, char => `{${char}}`);
}
```

Equivalent to the existing `escapeAppleScript()` in `TtyWriter.ts`.

#### Known limitation: multi-pane targeting

`SendKeys` sends to the **focused pane** of the active window. If Windows Terminal has
multiple tabs/panes, the correct pane must already be focused. Pane-level targeting via
the Windows Terminal COM `IWindowsTerminal` interface is deferred to a follow-up — the
current implementation documents this as a known limitation.

---

## Error Handling

| Scenario | Behaviour |
|----------|-----------|
| PowerShell not available | `UnsupportedPlatformError` thrown at `AgentManager` init — clear message, non-silent |
| Process query access denied (system process) | Entry skipped; empty array returned (same as Unix) |
| Working directory unavailable | `cwd: undefined` — existing matching heuristic handles this |
| Terminal focus fails | Returns `false`, logs warning — non-fatal |
| SendKeys fails | Throws `TerminalWriteError` — same error type as Unix path |

---

## Testing Strategy

| File | Approach |
|------|---------|
| `process.win.ts` | Mock `execPS`; test JSON parsing of `Get-WmiObject` output shapes |
| `session.win.ts` | Mock `execPS`; test FILETIME → Unix timestamp conversion |
| `TerminalFocusManager.win.ts` | Mock `execPS`; test parent PID chain walking |
| `TtyWriter.win.ts` | Mock `execPS`; test SendKeys escaping and invocation |
| Integration | Manual on Windows 11: Windows Terminal + VS Code |

Existing Unix tests: **zero changes**.

---

## Known Limitations

| Limitation | Mitigation |
|-----------|-----------|
| No pane-level targeting in Windows Terminal | Documents as known; `SetForegroundWindow` targets active pane |
| `SendKeys` can misfire if focus shifts during send | 100ms settle delay + retry once on failure |
| No WSL process detection (agents running inside WSL) | Out of scope; WSL agents show up as `wsl.exe`, not the agent binary |
| Working directory via CWD API requires same-user | Fallback to birthtime heuristic (existing) |

---

## Out of Scope

- ConEmu, cmder, Hyper, or other third-party terminals
- WSL-native agent processes
- Windows Terminal pane-level targeting (follow-up)
- Windows Server support

---

## Implementation Order

1. `platform.ts` — foundation, no dependencies
2. `process.win.ts` + `session.win.ts` — process detection layer
3. Dispatch changes in `process.ts` + `session.ts`
4. `TerminalFocusManager.win.ts` — focus layer
5. `TtyWriter.win.ts` — keystroke layer
6. Dispatch changes in `TerminalFocusManager.ts` + `TtyWriter.ts`
7. Tests for all `*.win.ts` files
8. Manual integration testing on Windows 11
