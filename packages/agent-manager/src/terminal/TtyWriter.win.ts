/**
 * Windows TTY Writer
 *
 * Sends keyboard input to Windows Terminal or VS Code terminal using
 * WScript.Shell.SendKeys after focusing the window via SetForegroundWindow.
 * Called only when process.platform === 'win32'.
 */

import { execPS } from '../utils/platform';
import type { TerminalLocation } from './TerminalTypes';

/**
 * Escape characters that WScript.Shell.SendKeys treats as special:
 * + (Shift), ^ (Ctrl), % (Alt), ~ (Enter), ( ) { } [ ]
 */
export function escapeWshSendKeys(text: string): string {
    return text.replace(/[+^%~(){}[\]]/g, char => `{${char}}`);
}

/**
 * Send text to the terminal identified by location using WScript.Shell.SendKeys.
 * Focuses the window first, waits for focus to settle, then sends keys + Enter.
 * Retries once if the first attempt returns empty output (timing issue).
 *
 * @throws Error with name 'TerminalWriteError' on failure
 */
export async function sendWin(location: TerminalLocation, message: string): Promise<void> {
    const pid = location.identifier;
    // Validate pid is numeric before interpolating into PowerShell
    if (!/^\d+$/.test(pid)) {
        const error = new Error(`TerminalWriteError: Invalid PID format: ${pid}`);
        error.name = 'TerminalWriteError';
        throw error;
    }

    const escaped = escapeWshSendKeys(message);
    // Also escape double quotes for PowerShell double-quoted string context
    const psEscaped = escaped.replace(/"/g, '`"');

    const script = `
$proc = Get-Process -Id ${pid} -ErrorAction SilentlyContinue
if ($null -eq $proc) { Write-Output 'notfound'; exit }
$handle = $proc.MainWindowHandle
if ($handle -eq 0) { Write-Output 'notfound'; exit }
Add-Type -TypeDefinition @"
  using System;
  using System.Runtime.InteropServices;
  public class Win32SendKeys {
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmd);
  }
"@ -ErrorAction SilentlyContinue
[Win32SendKeys]::ShowWindow([IntPtr][long]$handle, 9) | Out-Null
[Win32SendKeys]::SetForegroundWindow([IntPtr][long]$handle) | Out-Null
Start-Sleep -Milliseconds 100
$wsh = New-Object -ComObject WScript.Shell
$wsh.SendKeys("${psEscaped}")
Start-Sleep -Milliseconds 150
$wsh.SendKeys("{ENTER}")
Write-Output 'ok'
`.trim();

    let result: string;
    try {
        result = await execPS(script);
    } catch (err) {
        const error = new Error(`TerminalWriteError: PowerShell failed for PID ${pid}: ${(err as Error).message}`);
        error.name = 'TerminalWriteError';
        throw error;
    }

    // Retry once on empty output (window focus timing)
    if (result.trim() === '') {
        try {
            result = await execPS(script);
        } catch (err) {
            const error = new Error(`TerminalWriteError: PowerShell failed on retry for PID ${pid}: ${(err as Error).message}`);
            error.name = 'TerminalWriteError';
            throw error;
        }
    }

    if (result.trim() === 'notfound') {
        const error = new Error(`TerminalWriteError: Terminal process ${pid} not found or has no window handle`);
        error.name = 'TerminalWriteError';
        throw error;
    }

    if (result.trim() !== 'ok') {
        const error = new Error(`TerminalWriteError: Unexpected result from SendKeys for PID ${pid}: ${result.trim()}`);
        error.name = 'TerminalWriteError';
        throw error;
    }
}
