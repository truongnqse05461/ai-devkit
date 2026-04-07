/**
 * Windows Terminal Focus Manager
 *
 * Detects and focuses Windows Terminal or VS Code by walking the agent process's
 * parent PID chain. Uses Win32 SetForegroundWindow via inline PowerShell P/Invoke.
 * Called only when process.platform === 'win32'.
 */

import { execPS } from '../utils/platform';
import { TerminalType, type TerminalLocation } from './TerminalFocusManager';

interface WmiProcessEntry {
    ProcessId: number;
    ParentProcessId: number;
    Name: string;
}

const TERMINAL_HOSTS = new Map<string, TerminalType>([
    ['windowsterminal.exe', TerminalType.WINDOWS_TERMINAL],
    ['code.exe', TerminalType.VSCODE],
]);

const MAX_WALK_DEPTH = 10;

/**
 * Find the terminal hosting a given process by walking its parent PID chain.
 */
export async function findTerminalWin(pid: number): Promise<TerminalLocation | null> {
    try {
        const output = await execPS(
            `Get-WmiObject Win32_Process | Select-Object ProcessId, ParentProcessId, Name | ConvertTo-Json -Depth 2 -AsArray`,
        );
        if (!output || output === 'null') return null;

        const raw: WmiProcessEntry | WmiProcessEntry[] = JSON.parse(output);
        const entries: WmiProcessEntry[] = Array.isArray(raw) ? raw : [raw];

        const processMap = new Map<number, WmiProcessEntry>();
        for (const entry of entries) {
            processMap.set(entry.ProcessId, entry);
        }

        return walkToTerminalHost(pid, processMap);
    } catch {
        return null;
    }
}

function walkToTerminalHost(
    pid: number,
    processMap: Map<number, WmiProcessEntry>,
): TerminalLocation | null {
    let current = processMap.get(pid);
    let depth = 0;

    while (current && depth < MAX_WALK_DEPTH) {
        const nameLower = current.Name.toLowerCase();
        const terminalType = TERMINAL_HOSTS.get(nameLower);
        if (terminalType) {
            return {
                type: terminalType,
                identifier: String(current.ProcessId),
                tty: '',
            };
        }
        current = processMap.get(current.ParentProcessId);
        depth++;
    }

    return null;
}

/**
 * Bring the terminal window to the foreground using Win32 SetForegroundWindow.
 * The PID of the terminal process is stored in location.identifier.
 */
export async function focusTerminalWin(location: TerminalLocation): Promise<boolean> {
    const pid = location.identifier;

    // Validate it's a valid numeric PID before interpolating
    if (!/^\d+$/.test(pid)) return false;

    const script = `
$proc = Get-Process -Id ${pid} -ErrorAction SilentlyContinue
if ($null -eq $proc) { Write-Output 'notfound'; exit }
$handle = $proc.MainWindowHandle
if ($handle -eq 0) { Write-Output 'notfound'; exit }
Add-Type -TypeDefinition @"
  using System;
  using System.Runtime.InteropServices;
  public class Win32Focus {
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmd);
  }
"@ -ErrorAction SilentlyContinue
[Win32Focus]::ShowWindow([IntPtr][long]$handle, 9) | Out-Null
[Win32Focus]::SetForegroundWindow([IntPtr][long]$handle) | Out-Null
Write-Output 'ok'
`.trim();

    try {
        const result = await execPS(script);
        return result.trim() === 'ok';
    } catch {
        return false;
    }
}
