/**
 * Windows Process Detection Utilities
 *
 * PowerShell-based replacements for Unix ps/lsof/pwdx commands.
 * Called only when process.platform === 'win32'.
 */

import type { ProcessInfo } from '../adapters/AgentAdapter';
import { spawnPSSync } from './platform';

interface WmiProcess {
    ProcessId: number;
    Name: string;
    ExecutablePath: string | null;
    CommandLine: string | null;
    ParentProcessId: number;
}

interface PsProcessEntry {
    Id: number;
    StartTime: string | null;  // PowerShell JSON date: "/Date(milliseconds)/"
}

/**
 * List running processes matching an agent executable name.
 * Uses Get-WmiObject Win32_Process filtered by Name == '<pattern>.exe'.
 * Returns partial ProcessInfo — cwd and tty are empty (populated separately).
 */
export function listAgentProcesses(namePattern: string): ProcessInfo[] {
    if (!namePattern || !/^[a-zA-Z0-9_-]+$/.test(namePattern)) {
        return [];
    }

    try {
        const exeName = `${namePattern}.exe`;
        const script = `
$procs = Get-WmiObject Win32_Process | Where-Object { $_.Name -eq '${exeName}' } | Select-Object ProcessId, Name, ExecutablePath, CommandLine, ParentProcessId
if ($null -eq $procs) { Write-Output 'null'; exit }
$procs | ConvertTo-Json -Depth 2 -AsArray
`.trim();

        const output = spawnPSSync(script);
        if (!output || output === 'null') return [];

        const raw: WmiProcess | WmiProcess[] = JSON.parse(output);
        // ConvertTo-Json returns an object (not array) when there is exactly one result
        const entries: WmiProcess[] = Array.isArray(raw) ? raw : [raw];

        return entries.map(p => ({
            pid: p.ProcessId,
            command: p.CommandLine || p.ExecutablePath || p.Name || '',
            cwd: '',
            tty: '',
        }));
    } catch {
        return [];
    }
}

/**
 * CWD is not directly accessible on Windows without a native addon.
 * Returns empty map — callers fall back to the session birthtime matching heuristic.
 */
export function batchGetProcessCwds(_pids: number[]): Map<number, string> {
    return new Map();
}

/**
 * Batch-get process start times via Get-Process -Id @(pids) | Select-Object Id,StartTime.
 */
export function batchGetProcessStartTimes(pids: number[]): Map<number, Date> {
    const result = new Map<number, Date>();
    if (pids.length === 0) return result;

    try {
        const pidList = pids.filter(p => Number.isInteger(p) && p > 0).join(',');
        if (!pidList) return result;
        const script = `
Get-Process -Id @(${pidList}) -ErrorAction SilentlyContinue |
  Select-Object Id, StartTime |
  ConvertTo-Json -Depth 2 -AsArray
`.trim();

        const output = spawnPSSync(script);
        if (!output || output === 'null') return result;

        const raw: PsProcessEntry | PsProcessEntry[] = JSON.parse(output);
        const entries: PsProcessEntry[] = Array.isArray(raw) ? raw : [raw];

        for (const entry of entries) {
            if (!entry.StartTime) continue;
            // PowerShell serialises DateTime as "/Date(milliseconds)/"
            const match = entry.StartTime.match(/\/Date\((\d+)\)\//);
            if (!match) continue;
            const ms = parseInt(match[1], 10);
            if (Number.isFinite(ms)) {
                result.set(entry.Id, new Date(ms));
            }
        }
    } catch {
        // Return partial results
    }

    return result;
}

/**
 * Enrich ProcessInfo array with startTime.
 * cwd is left empty on Windows (no direct API without native addon).
 */
export function enrichProcesses(processes: ProcessInfo[]): ProcessInfo[] {
    if (processes.length === 0) return processes;

    const pids = processes.map(p => p.pid);
    const startTimeMap = batchGetProcessStartTimes(pids);

    for (const proc of processes) {
        proc.startTime = startTimeMap.get(proc.pid);
    }

    return processes;
}

/**
 * Windows has no TTY concept. Returns empty string.
 * TerminalFocusManager.win.ts uses parent PID chain instead.
 */
export function getProcessTty(_pid: number): string {
    return '';
}
