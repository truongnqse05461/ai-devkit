# Agent-Manager Windows Support — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend `@ai-devkit/agent-manager` to detect AI agents and control their terminals on Windows 10/11, achieving full parity with the existing macOS/Linux implementation.

**Architecture:** Platform Abstraction Layer — add `*.win.ts` companion files for process detection, session timestamps, terminal focus, and keystroke injection. Each original file gets a single `if (isWindows)` dispatch at the top; all existing Unix code is untouched. Windows detection uses PowerShell (`spawnSync` for sync ops, `execFile` for async terminal ops). Terminal focus uses Win32 `SetForegroundWindow` P/Invoke. Keystroke injection uses `WScript.Shell.SendKeys`.

**Tech Stack:** TypeScript 5, Jest 29, PowerShell (built into Windows 10/11), Win32 user32.dll P/Invoke via inline PowerShell `Add-Type`, WScript.Shell COM automation.

---

## Task 1: Create `platform.ts` — shared Windows helpers

**Files:**
- Create: `packages/agent-manager/src/utils/platform.ts`
- Create: `packages/agent-manager/src/__tests__/utils/platform.test.ts`

### Step 1.1: Write the failing tests

Create `packages/agent-manager/src/__tests__/utils/platform.test.ts`:

```typescript
import { describe, it, expect, jest, afterEach } from '@jest/globals';

describe('platform', () => {
    afterEach(() => {
        jest.resetModules();
    });

    describe('isWindows', () => {
        it('is true when process.platform is win32', async () => {
            const originalPlatform = process.platform;
            Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
            const { isWindows } = await import('../../utils/platform');
            expect(isWindows).toBe(true);
            Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
        });

        it('is false on non-Windows platforms', async () => {
            const originalPlatform = process.platform;
            Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
            const { isWindows } = await import('../../utils/platform');
            expect(isWindows).toBe(false);
            Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true });
        });
    });

    describe('spawnPSSync', () => {
        it('calls powershell.exe with -NoProfile -NonInteractive -Command -', async () => {
            jest.mock('child_process', () => ({
                spawnSync: jest.fn().mockReturnValue({ stdout: 'result\n', stderr: '', status: 0, error: null }),
                execFile: jest.fn(),
            }));
            const { spawnPSSync } = await import('../../utils/platform');
            const { spawnSync } = await import('child_process');
            const result = spawnPSSync('Get-Date');
            expect(spawnSync).toHaveBeenCalledWith(
                'powershell.exe',
                ['-NoProfile', '-NonInteractive', '-Command', '-'],
                expect.objectContaining({ input: 'Get-Date', encoding: 'utf-8' }),
            );
            expect(result).toBe('result');
        });

        it('throws when powershell exits non-zero', async () => {
            jest.mock('child_process', () => ({
                spawnSync: jest.fn().mockReturnValue({ stdout: '', stderr: 'error msg', status: 1, error: null }),
                execFile: jest.fn(),
            }));
            const { spawnPSSync } = await import('../../utils/platform');
            expect(() => spawnPSSync('bad script')).toThrow('error msg');
        });
    });
});
```

- [ ] **Step 1.2: Run tests to verify they fail**

```bash
cd packages/agent-manager && npm test -- --testPathPattern="platform" --no-coverage
```

Expected: FAIL — "Cannot find module '../../utils/platform'"

- [ ] **Step 1.3: Implement `platform.ts`**

Create `packages/agent-manager/src/utils/platform.ts`:

```typescript
import { spawnSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const isWindows = process.platform === 'win32';

/**
 * Run a PowerShell script synchronously (for use in sync utils like process.ts, session.ts).
 * Passes the script via stdin to avoid command-line length/escaping issues.
 */
export function spawnPSSync(script: string): string {
    const result = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', '-'],
        { input: script, encoding: 'utf-8' },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error((result.stderr as string) || `PowerShell exited with code ${result.status}`);
    return (result.stdout as string).trim();
}

/**
 * Run a PowerShell script asynchronously (for use in async terminal operations).
 * Passes the script via execFile args to avoid stdin buffering issues in terminal contexts.
 */
export async function execPS(script: string): Promise<string> {
    const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
    );
    return stdout.trim();
}
```

- [ ] **Step 1.4: Run tests to verify they pass**

```bash
cd packages/agent-manager && npm test -- --testPathPattern="platform" --no-coverage
```

Expected: PASS

- [ ] **Step 1.5: Commit**

```bash
git add packages/agent-manager/src/utils/platform.ts packages/agent-manager/src/__tests__/utils/platform.test.ts
git commit -m "feat(agent-manager): add platform.ts — isWindows + PowerShell helpers"
```

---

## Task 2: Create `process.win.ts` — Windows process detection

**Files:**
- Create: `packages/agent-manager/src/utils/process.win.ts`
- Create: `packages/agent-manager/src/__tests__/utils/process.win.test.ts`

- [ ] **Step 2.1: Write the failing tests**

Create `packages/agent-manager/src/__tests__/utils/process.win.test.ts`:

```typescript
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

jest.mock('../../utils/platform', () => ({
    isWindows: true,
    spawnPSSync: jest.fn(),
    execPS: jest.fn(),
}));

import { spawnPSSync } from '../../utils/platform';
import {
    listAgentProcesses,
    batchGetProcessCwds,
    batchGetProcessStartTimes,
    enrichProcesses,
    getProcessTty,
} from '../../utils/process.win';

const mockedSpawnPSSync = spawnPSSync as jest.MockedFunction<typeof spawnPSSync>;

describe('listAgentProcesses (Windows)', () => {
    beforeEach(() => mockedSpawnPSSync.mockReset());

    it('parses Get-WmiObject output into ProcessInfo array', () => {
        mockedSpawnPSSync.mockReturnValue(JSON.stringify([
            { ProcessId: 1234, Name: 'claude.exe', ExecutablePath: 'C:\\claude.exe', CommandLine: 'claude.exe --flag', ParentProcessId: 100 },
            { ProcessId: 5678, Name: 'claude.exe', ExecutablePath: 'C:\\claude.exe', CommandLine: 'claude.exe', ParentProcessId: 200 },
        ]));

        const result = listAgentProcesses('claude');
        expect(result).toHaveLength(2);
        expect(result[0].pid).toBe(1234);
        expect(result[0].command).toBe('claude.exe --flag');
        expect(result[0].tty).toBe('');
        expect(result[0].cwd).toBe('');
        expect(result[1].pid).toBe(5678);
    });

    it('returns empty array when no processes found (null output)', () => {
        mockedSpawnPSSync.mockReturnValue('null');
        expect(listAgentProcesses('claude')).toEqual([]);
    });

    it('returns empty array when PowerShell throws', () => {
        mockedSpawnPSSync.mockImplementation(() => { throw new Error('fail'); });
        expect(listAgentProcesses('claude')).toEqual([]);
    });

    it('rejects empty pattern without calling PowerShell', () => {
        expect(listAgentProcesses('')).toEqual([]);
        expect(mockedSpawnPSSync).not.toHaveBeenCalled();
    });

    it('rejects patterns with shell injection characters', () => {
        expect(listAgentProcesses("claude'; rm")).toEqual([]);
        expect(mockedSpawnPSSync).not.toHaveBeenCalled();
    });

    it('handles single-process result (object not array)', () => {
        mockedSpawnPSSync.mockReturnValue(JSON.stringify(
            { ProcessId: 999, Name: 'claude.exe', ExecutablePath: 'C:\\claude.exe', CommandLine: 'claude.exe', ParentProcessId: 50 },
        ));
        const result = listAgentProcesses('claude');
        expect(result).toHaveLength(1);
        expect(result[0].pid).toBe(999);
    });
});

describe('batchGetProcessCwds (Windows)', () => {
    it('returns empty map (CWD not directly available on Windows)', () => {
        const result = batchGetProcessCwds([1234, 5678]);
        expect(result).toEqual(new Map());
        expect(mockedSpawnPSSync).not.toHaveBeenCalled();
    });

    it('returns empty map for empty pids', () => {
        expect(batchGetProcessCwds([])).toEqual(new Map());
    });
});

describe('batchGetProcessStartTimes (Windows)', () => {
    beforeEach(() => mockedSpawnPSSync.mockReset());

    it('parses Get-Process StartTime output', () => {
        mockedSpawnPSSync.mockReturnValue(JSON.stringify([
            { Id: 1234, StartTime: '/Date(1744070400000)/' },
            { Id: 5678, StartTime: '/Date(1744156800000)/' },
        ]));

        const result = batchGetProcessStartTimes([1234, 5678]);
        expect(result.size).toBe(2);
        expect(result.get(1234)).toBeInstanceOf(Date);
        expect(result.get(1234)!.getTime()).toBe(1744070400000);
    });

    it('returns empty map for empty pids', () => {
        expect(batchGetProcessStartTimes([])).toEqual(new Map());
        expect(mockedSpawnPSSync).not.toHaveBeenCalled();
    });

    it('returns empty map on PowerShell failure', () => {
        mockedSpawnPSSync.mockImplementation(() => { throw new Error('fail'); });
        expect(batchGetProcessStartTimes([1234])).toEqual(new Map());
    });

    it('skips entries with null StartTime', () => {
        mockedSpawnPSSync.mockReturnValue(JSON.stringify([
            { Id: 1234, StartTime: null },
            { Id: 5678, StartTime: '/Date(1744156800000)/' },
        ]));
        const result = batchGetProcessStartTimes([1234, 5678]);
        expect(result.size).toBe(1);
        expect(result.has(5678)).toBe(true);
    });
});

describe('enrichProcesses (Windows)', () => {
    beforeEach(() => mockedSpawnPSSync.mockReset());

    it('populates startTime but leaves cwd empty (Windows limitation)', () => {
        mockedSpawnPSSync.mockReturnValue(JSON.stringify([
            { Id: 100, StartTime: '/Date(1744070400000)/' },
        ]));

        const processes = [{ pid: 100, command: 'claude.exe', cwd: '', tty: '' }];
        const enriched = enrichProcesses(processes);
        expect(enriched[0].cwd).toBe('');
        expect(enriched[0].startTime).toBeInstanceOf(Date);
    });

    it('returns empty array for empty input', () => {
        expect(enrichProcesses([])).toEqual([]);
        expect(mockedSpawnPSSync).not.toHaveBeenCalled();
    });
});

describe('getProcessTty (Windows)', () => {
    it('always returns empty string (no TTY on Windows)', () => {
        expect(getProcessTty(1234)).toBe('');
    });
});
```

- [ ] **Step 2.2: Run tests to verify they fail**

```bash
cd packages/agent-manager && npm test -- --testPathPattern="process.win" --no-coverage
```

Expected: FAIL — "Cannot find module '../../utils/process.win'"

- [ ] **Step 2.3: Implement `process.win.ts`**

Create `packages/agent-manager/src/utils/process.win.ts`:

```typescript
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
    StartTime: string | null;  // PowerShell JSON date: "/Date(1234567890000)/"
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
        const pidList = pids.join(',');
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
```

- [ ] **Step 2.4: Run tests to verify they pass**

```bash
cd packages/agent-manager && npm test -- --testPathPattern="process.win" --no-coverage
```

Expected: PASS

- [ ] **Step 2.5: Commit**

```bash
git add packages/agent-manager/src/utils/process.win.ts packages/agent-manager/src/__tests__/utils/process.win.test.ts
git commit -m "feat(agent-manager): add process.win.ts — PowerShell-based process detection"
```

---

## Task 3: Add Windows dispatch to `process.ts`

**Files:**
- Modify: `packages/agent-manager/src/utils/process.ts`

The existing `process.test.ts` mocks `child_process` directly. After this task the existing tests must still pass — no changes to them.

- [ ] **Step 3.1: Add dispatch imports at the top of `process.ts`**

Add after the existing imports in `packages/agent-manager/src/utils/process.ts`:

```typescript
import { isWindows } from './platform';
import * as winProcess from './process.win';
```

- [ ] **Step 3.2: Add `if (isWindows)` dispatch to each exported function**

Edit the five exported functions in `packages/agent-manager/src/utils/process.ts` to add Windows dispatch as the first thing in each function body:

`listAgentProcesses`:
```typescript
export function listAgentProcesses(namePattern: string): ProcessInfo[] {
    if (isWindows) return winProcess.listAgentProcesses(namePattern);
    // ... existing Unix implementation unchanged
```

`batchGetProcessCwds`:
```typescript
export function batchGetProcessCwds(pids: number[]): Map<number, string> {
    if (isWindows) return winProcess.batchGetProcessCwds(pids);
    // ... existing Unix implementation unchanged
```

`batchGetProcessStartTimes`:
```typescript
export function batchGetProcessStartTimes(pids: number[]): Map<number, Date> {
    if (isWindows) return winProcess.batchGetProcessStartTimes(pids);
    // ... existing Unix implementation unchanged
```

`enrichProcesses`:
```typescript
export function enrichProcesses(processes: ProcessInfo[]): ProcessInfo[] {
    if (isWindows) return winProcess.enrichProcesses(processes);
    // ... existing Unix implementation unchanged
```

`getProcessTty`:
```typescript
export function getProcessTty(pid: number): string {
    if (isWindows) return winProcess.getProcessTty(pid);
    // ... existing Unix implementation unchanged
```

- [ ] **Step 3.3: Run all process tests to verify no regressions**

```bash
cd packages/agent-manager && npm test -- --testPathPattern="utils/process" --no-coverage
```

Expected: PASS (both `process.test.ts` and `process.win.test.ts`)

- [ ] **Step 3.4: Commit**

```bash
git add packages/agent-manager/src/utils/process.ts
git commit -m "feat(agent-manager): add Windows dispatch to process.ts"
```

---

## Task 4: Create `session.win.ts` — Windows file birthtime

**Files:**
- Create: `packages/agent-manager/src/utils/session.win.ts`
- Create: `packages/agent-manager/src/__tests__/utils/session.win.test.ts`

- [ ] **Step 4.1: Write the failing tests**

Create `packages/agent-manager/src/__tests__/utils/session.win.test.ts`:

```typescript
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

jest.mock('../../utils/platform', () => ({
    isWindows: true,
    spawnPSSync: jest.fn(),
    execPS: jest.fn(),
}));

import { spawnPSSync } from '../../utils/platform';
import { batchGetSessionFileBirthtimes } from '../../utils/session.win';

const mockedSpawnPSSync = spawnPSSync as jest.MockedFunction<typeof spawnPSSync>;

describe('batchGetSessionFileBirthtimes (Windows)', () => {
    beforeEach(() => mockedSpawnPSSync.mockReset());

    it('parses Get-ChildItem CreationTime output into SessionFile entries', () => {
        // FILETIME for 2026-04-08T00:00:00Z:
        // Unix ms: 1744070400000
        // FILETIME: 1744070400000 * 10000 + 116444736000000000 = 133876704000000000
        mockedSpawnPSSync.mockReturnValue(JSON.stringify([
            { FullName: 'C:\\Users\\user\\.claude\\projects\\my-app\\abc123.jsonl', BirthTime: '133876704000000000' },
            { FullName: 'C:\\Users\\user\\.claude\\projects\\my-app\\def456.jsonl', BirthTime: '133876704010000000' },
        ]));

        const results = batchGetSessionFileBirthtimes(['C:\\Users\\user\\.claude\\projects\\my-app']);
        expect(results).toHaveLength(2);
        expect(results[0].sessionId).toBe('abc123');
        expect(results[0].birthtimeMs).toBe(1744070400000);
        expect(results[0].filePath).toBe('C:\\Users\\user\\.claude\\projects\\my-app\\abc123.jsonl');
        expect(results[0].projectDir).toBe('C:\\Users\\user\\.claude\\projects\\my-app');
        expect(results[0].resolvedCwd).toBe('');
        expect(results[1].sessionId).toBe('def456');
    });

    it('returns empty array for empty dirs', () => {
        expect(batchGetSessionFileBirthtimes([])).toEqual([]);
        expect(mockedSpawnPSSync).not.toHaveBeenCalled();
    });

    it('returns empty array on PowerShell failure', () => {
        mockedSpawnPSSync.mockImplementation(() => { throw new Error('fail'); });
        expect(batchGetSessionFileBirthtimes(['C:\\some\\dir'])).toEqual([]);
    });

    it('skips non-jsonl files', () => {
        mockedSpawnPSSync.mockReturnValue(JSON.stringify([
            { FullName: 'C:\\dir\\sessions.json', BirthTime: '133876704000000000' },
            { FullName: 'C:\\dir\\abc123.jsonl', BirthTime: '133876704000000000' },
        ]));
        const results = batchGetSessionFileBirthtimes(['C:\\dir']);
        expect(results).toHaveLength(1);
        expect(results[0].sessionId).toBe('abc123');
    });

    it('handles single-file result (object not array)', () => {
        mockedSpawnPSSync.mockReturnValue(JSON.stringify(
            { FullName: 'C:\\dir\\abc123.jsonl', BirthTime: '133876704000000000' },
        ));
        const results = batchGetSessionFileBirthtimes(['C:\\dir']);
        expect(results).toHaveLength(1);
        expect(results[0].sessionId).toBe('abc123');
    });

    it('handles empty output', () => {
        mockedSpawnPSSync.mockReturnValue('');
        expect(batchGetSessionFileBirthtimes(['C:\\dir'])).toEqual([]);
    });

    it('combines multiple directories into a single PowerShell call', () => {
        mockedSpawnPSSync.mockReturnValue(JSON.stringify([]));
        batchGetSessionFileBirthtimes(['C:\\dir-a', 'C:\\dir-b']);
        expect(mockedSpawnPSSync).toHaveBeenCalledTimes(1);
    });
});
```

- [ ] **Step 4.2: Run tests to verify they fail**

```bash
cd packages/agent-manager && npm test -- --testPathPattern="session.win" --no-coverage
```

Expected: FAIL — "Cannot find module '../../utils/session.win'"

- [ ] **Step 4.3: Implement `session.win.ts`**

Create `packages/agent-manager/src/utils/session.win.ts`:

```typescript
/**
 * Windows Session File Utilities
 *
 * PowerShell-based replacement for Unix stat command.
 * Called only when process.platform === 'win32'.
 */

import * as path from 'path';
import { spawnPSSync } from './platform';
import type { SessionFile } from './session';

interface PsFileEntry {
    FullName: string;
    BirthTime: string;  // Windows FILETIME as string (avoids JS integer overflow)
}

// Difference in 100-nanosecond intervals between Windows FILETIME epoch (1601-01-01)
// and Unix epoch (1970-01-01): 116444736000000000
const FILETIME_EPOCH_DIFF = BigInt('116444736000000000');

function filetimeToUnixMs(filetimeStr: string): number {
    const filetime = BigInt(filetimeStr);
    const unixMs = (filetime - FILETIME_EPOCH_DIFF) / BigInt(10000);
    return Number(unixMs);
}

/**
 * Get birth times for .jsonl session files across multiple directories.
 * Uses Get-ChildItem with CreationTime, combining all dirs into one PS call.
 */
export function batchGetSessionFileBirthtimes(dirs: string[]): SessionFile[] {
    if (dirs.length === 0) return [];

    try {
        // Build array of quoted paths for PowerShell
        const pathList = dirs.map(d => `'${d}'`).join(',');
        const script = `
$dirs = @(${pathList})
$files = $dirs | ForEach-Object { Get-ChildItem -Path $_ -Filter '*.jsonl' -ErrorAction SilentlyContinue }
if ($null -eq $files) { Write-Output '[]'; exit }
$files | Select-Object FullName, @{N='BirthTime';E={$_.CreationTime.ToFileTimeUtc().ToString()}} | ConvertTo-Json -Depth 2 -AsArray
`.trim();

        const output = spawnPSSync(script);
        if (!output || output === '[]' || output === 'null') return [];

        const raw: PsFileEntry | PsFileEntry[] = JSON.parse(output);
        const entries: PsFileEntry[] = Array.isArray(raw) ? raw : [raw];

        const results: SessionFile[] = [];
        for (const entry of entries) {
            const fileName = path.basename(entry.FullName);
            if (!fileName.endsWith('.jsonl')) continue;

            const birthtimeMs = filetimeToUnixMs(entry.BirthTime);
            if (!Number.isFinite(birthtimeMs) || birthtimeMs <= 0) continue;

            results.push({
                sessionId: fileName.replace(/\.jsonl$/, ''),
                filePath: entry.FullName,
                projectDir: path.dirname(entry.FullName),
                birthtimeMs,
                resolvedCwd: '',
            });
        }
        return results;
    } catch {
        return [];
    }
}
```

- [ ] **Step 4.4: Run tests to verify they pass**

```bash
cd packages/agent-manager && npm test -- --testPathPattern="session.win" --no-coverage
```

Expected: PASS

- [ ] **Step 4.5: Commit**

```bash
git add packages/agent-manager/src/utils/session.win.ts packages/agent-manager/src/__tests__/utils/session.win.test.ts
git commit -m "feat(agent-manager): add session.win.ts — PowerShell-based file birthtime"
```

---

## Task 5: Add Windows dispatch to `session.ts`

**Files:**
- Modify: `packages/agent-manager/src/utils/session.ts`

- [ ] **Step 5.1: Add dispatch import and conditional at top of `batchGetSessionFileBirthtimes`**

Add after the existing imports in `packages/agent-manager/src/utils/session.ts`:

```typescript
import { isWindows } from './platform';
import { batchGetSessionFileBirthtimes as batchGetSessionFileBirthtimesWin } from './session.win';
```

Add as the first line inside `batchGetSessionFileBirthtimes`:

```typescript
export function batchGetSessionFileBirthtimes(dirs: string[]): SessionFile[] {
    if (isWindows) return batchGetSessionFileBirthtimesWin(dirs);
    if (dirs.length === 0) return [];
    // ... existing Unix implementation unchanged
```

- [ ] **Step 5.2: Run all session tests to verify no regressions**

```bash
cd packages/agent-manager && npm test -- --testPathPattern="utils/session" --no-coverage
```

Expected: PASS (both `session.test.ts` and `session.win.test.ts`)

- [ ] **Step 5.3: Commit**

```bash
git add packages/agent-manager/src/utils/session.ts
git commit -m "feat(agent-manager): add Windows dispatch to session.ts"
```

---

## Task 6: Add Windows terminal types to `TerminalType` enum

**Files:**
- Modify: `packages/agent-manager/src/terminal/TerminalFocusManager.ts`

The existing enum must gain two new values. Existing Unix tests must still pass.

- [ ] **Step 6.1: Add `WINDOWS_TERMINAL` and `VSCODE` to the enum**

In `packages/agent-manager/src/terminal/TerminalFocusManager.ts`, edit the `TerminalType` enum:

```typescript
export enum TerminalType {
    TMUX = 'tmux',
    ITERM2 = 'iterm2',
    TERMINAL_APP = 'terminal-app',
    WINDOWS_TERMINAL = 'windows-terminal',
    VSCODE = 'vscode',
    UNKNOWN = 'unknown',
}
```

- [ ] **Step 6.2: Run existing terminal tests to verify no regressions**

```bash
cd packages/agent-manager && npm test -- --testPathPattern="TtyWriter" --no-coverage
```

Expected: PASS (enum additions are non-breaking)

- [ ] **Step 6.3: Commit**

```bash
git add packages/agent-manager/src/terminal/TerminalFocusManager.ts
git commit -m "feat(agent-manager): add WINDOWS_TERMINAL and VSCODE to TerminalType enum"
```

---

## Task 7: Create `TerminalFocusManager.win.ts` — Windows terminal focus

**Files:**
- Create: `packages/agent-manager/src/terminal/TerminalFocusManager.win.ts`
- Create: `packages/agent-manager/src/__tests__/terminal/TerminalFocusManager.win.test.ts`

- [ ] **Step 7.1: Write the failing tests**

Create `packages/agent-manager/src/__tests__/terminal/TerminalFocusManager.win.test.ts`:

```typescript
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

jest.mock('../../utils/platform', () => ({
    isWindows: true,
    spawnPSSync: jest.fn(),
    execPS: jest.fn(),
}));

import { execPS } from '../../utils/platform';
import { TerminalType } from '../../terminal/TerminalFocusManager';
import { findTerminalWin, focusTerminalWin } from '../../terminal/TerminalFocusManager.win';

const mockedExecPS = execPS as jest.MockedFunction<typeof execPS>;

describe('findTerminalWin', () => {
    beforeEach(() => mockedExecPS.mockReset());

    it('returns WINDOWS_TERMINAL location when WindowsTerminal.exe is ancestor', async () => {
        // Process chain: 1234 (claude.exe) -> 500 (conhost.exe) -> 200 (WindowsTerminal.exe)
        mockedExecPS.mockResolvedValue(JSON.stringify([
            { ProcessId: 1234, ParentProcessId: 500, Name: 'claude.exe' },
            { ProcessId: 500, ParentProcessId: 200, Name: 'conhost.exe' },
            { ProcessId: 200, ParentProcessId: 1, Name: 'WindowsTerminal.exe' },
        ]));

        const result = await findTerminalWin(1234);
        expect(result).not.toBeNull();
        expect(result!.type).toBe(TerminalType.WINDOWS_TERMINAL);
        expect(result!.identifier).toBe('200');
        expect(result!.tty).toBe('');
    });

    it('returns VSCODE location when Code.exe is ancestor', async () => {
        mockedExecPS.mockResolvedValue(JSON.stringify([
            { ProcessId: 1234, ParentProcessId: 300, Name: 'claude.exe' },
            { ProcessId: 300, ParentProcessId: 100, Name: 'node.exe' },
            { ProcessId: 100, ParentProcessId: 1, Name: 'Code.exe' },
        ]));

        const result = await findTerminalWin(1234);
        expect(result!.type).toBe(TerminalType.VSCODE);
        expect(result!.identifier).toBe('100');
    });

    it('returns null when no known terminal ancestor found', async () => {
        mockedExecPS.mockResolvedValue(JSON.stringify([
            { ProcessId: 1234, ParentProcessId: 1, Name: 'claude.exe' },
        ]));

        const result = await findTerminalWin(1234);
        expect(result).toBeNull();
    });

    it('returns null when PowerShell fails', async () => {
        mockedExecPS.mockRejectedValue(new Error('fail'));
        const result = await findTerminalWin(1234);
        expect(result).toBeNull();
    });
});

describe('focusTerminalWin', () => {
    beforeEach(() => mockedExecPS.mockReset());

    it('returns true when PowerShell reports ok', async () => {
        mockedExecPS.mockResolvedValue('ok');
        const result = await focusTerminalWin({
            type: TerminalType.WINDOWS_TERMINAL,
            identifier: '200',
            tty: '',
        });
        expect(result).toBe(true);
        expect(mockedExecPS).toHaveBeenCalledWith(expect.stringContaining('200'));
    });

    it('returns false when process not found', async () => {
        mockedExecPS.mockResolvedValue('notfound');
        const result = await focusTerminalWin({
            type: TerminalType.VSCODE,
            identifier: '100',
            tty: '',
        });
        expect(result).toBe(false);
    });

    it('returns false when PowerShell throws', async () => {
        mockedExecPS.mockRejectedValue(new Error('fail'));
        const result = await focusTerminalWin({
            type: TerminalType.WINDOWS_TERMINAL,
            identifier: '200',
            tty: '',
        });
        expect(result).toBe(false);
    });
});
```

- [ ] **Step 7.2: Run tests to verify they fail**

```bash
cd packages/agent-manager && npm test -- --testPathPattern="TerminalFocusManager.win" --no-coverage
```

Expected: FAIL — "Cannot find module '../../terminal/TerminalFocusManager.win'"

- [ ] **Step 7.3: Implement `TerminalFocusManager.win.ts`**

Create `packages/agent-manager/src/terminal/TerminalFocusManager.win.ts`:

```typescript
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
```

- [ ] **Step 7.4: Run tests to verify they pass**

```bash
cd packages/agent-manager && npm test -- --testPathPattern="TerminalFocusManager.win" --no-coverage
```

Expected: PASS

- [ ] **Step 7.5: Commit**

```bash
git add packages/agent-manager/src/terminal/TerminalFocusManager.win.ts packages/agent-manager/src/__tests__/terminal/TerminalFocusManager.win.test.ts
git commit -m "feat(agent-manager): add TerminalFocusManager.win.ts — Windows terminal focus"
```

---

## Task 8: Add Windows dispatch to `TerminalFocusManager.ts`

**Files:**
- Modify: `packages/agent-manager/src/terminal/TerminalFocusManager.ts`

- [ ] **Step 8.1: Add dispatch imports**

Add after the existing imports in `packages/agent-manager/src/terminal/TerminalFocusManager.ts`:

```typescript
import { isWindows } from '../utils/platform';
import { findTerminalWin, focusTerminalWin } from './TerminalFocusManager.win';
```

- [ ] **Step 8.2: Add Windows dispatch to `findTerminal`**

Add as the first statement in the `findTerminal` method body:

```typescript
async findTerminal(pid: number): Promise<TerminalLocation | null> {
    if (isWindows) return findTerminalWin(pid);
    // ... existing Unix implementation unchanged
```

- [ ] **Step 8.3: Add Windows dispatch to `focusTerminal`**

Add as the first statement in the `focusTerminal` method body:

```typescript
async focusTerminal(location: TerminalLocation): Promise<boolean> {
    if (isWindows) return focusTerminalWin(location);
    // ... existing Unix implementation unchanged
```

- [ ] **Step 8.4: Run all terminal focus tests to verify no regressions**

```bash
cd packages/agent-manager && npm test -- --testPathPattern="TerminalFocusManager" --no-coverage
```

Expected: PASS

- [ ] **Step 8.5: Commit**

```bash
git add packages/agent-manager/src/terminal/TerminalFocusManager.ts
git commit -m "feat(agent-manager): add Windows dispatch to TerminalFocusManager.ts"
```

---

## Task 9: Create `TtyWriter.win.ts` — Windows keystroke injection

**Files:**
- Create: `packages/agent-manager/src/terminal/TtyWriter.win.ts`
- Create: `packages/agent-manager/src/__tests__/terminal/TtyWriter.win.test.ts`

- [ ] **Step 9.1: Write the failing tests**

Create `packages/agent-manager/src/__tests__/terminal/TtyWriter.win.test.ts`:

```typescript
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

jest.mock('../../utils/platform', () => ({
    isWindows: true,
    spawnPSSync: jest.fn(),
    execPS: jest.fn(),
}));

import { execPS } from '../../utils/platform';
import { TerminalType } from '../../terminal/TerminalFocusManager';
import type { TerminalLocation } from '../../terminal/TerminalFocusManager';
import { sendWin, escapeWshSendKeys } from '../../terminal/TtyWriter.win';

const mockedExecPS = execPS as jest.MockedFunction<typeof execPS>;

describe('escapeWshSendKeys', () => {
    it('escapes WScript.Shell SendKeys special characters', () => {
        expect(escapeWshSendKeys('hello')).toBe('hello');
        expect(escapeWshSendKeys('a+b')).toBe('a{+}b');
        expect(escapeWshSendKeys('a^b')).toBe('a{^}b');
        expect(escapeWshSendKeys('a%b')).toBe('a{%}b');
        expect(escapeWshSendKeys('a~b')).toBe('a{~}b');
        expect(escapeWshSendKeys('(test)')).toBe('{(}test{)}');
        expect(escapeWshSendKeys('{}')).toBe('{{}{}}');
        expect(escapeWshSendKeys('[]')).toBe('{[}{]}');
    });
});

describe('sendWin', () => {
    beforeEach(() => mockedExecPS.mockReset());

    const wtLocation: TerminalLocation = {
        type: TerminalType.WINDOWS_TERMINAL,
        identifier: '200',
        tty: '',
    };

    const vsLocation: TerminalLocation = {
        type: TerminalType.VSCODE,
        identifier: '100',
        tty: '',
    };

    it('calls execPS with the terminal PID and escaped message', async () => {
        mockedExecPS.mockResolvedValue('ok');

        await sendWin(wtLocation, 'hello world');

        expect(mockedExecPS).toHaveBeenCalledTimes(1);
        const script = (mockedExecPS.mock.calls[0] as unknown[])[0] as string;
        expect(script).toContain('200');
        expect(script).toContain('hello world');
        expect(script).toContain('SendKeys');
        expect(script).toContain('{ENTER}');
    });

    it('escapes special characters before sending', async () => {
        mockedExecPS.mockResolvedValue('ok');

        await sendWin(wtLocation, 'say +hello');

        const script = (mockedExecPS.mock.calls[0] as unknown[])[0] as string;
        expect(script).toContain('{+}');
    });

    it('throws TerminalWriteError when process not found', async () => {
        mockedExecPS.mockResolvedValue('notfound');

        await expect(sendWin(wtLocation, 'hi')).rejects.toThrow('TerminalWriteError');
    });

    it('throws TerminalWriteError when PowerShell fails', async () => {
        mockedExecPS.mockRejectedValue(new Error('PS failed'));

        await expect(sendWin(vsLocation, 'hi')).rejects.toThrow('TerminalWriteError');
    });

    it('retries once if first attempt returns empty (focus timing)', async () => {
        mockedExecPS
            .mockResolvedValueOnce('')
            .mockResolvedValueOnce('ok');

        await sendWin(wtLocation, 'hello');
        expect(mockedExecPS).toHaveBeenCalledTimes(2);
    });
});
```

- [ ] **Step 9.2: Run tests to verify they fail**

```bash
cd packages/agent-manager && npm test -- --testPathPattern="TtyWriter.win" --no-coverage
```

Expected: FAIL — "Cannot find module '../../terminal/TtyWriter.win'"

- [ ] **Step 9.3: Implement `TtyWriter.win.ts`**

Create `packages/agent-manager/src/terminal/TtyWriter.win.ts`:

```typescript
/**
 * Windows TTY Writer
 *
 * Sends keyboard input to Windows Terminal or VS Code terminal using
 * WScript.Shell.SendKeys after focusing the window via SetForegroundWindow.
 * Called only when process.platform === 'win32'.
 */

import { execPS } from '../utils/platform';
import type { TerminalLocation } from './TerminalFocusManager';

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
    const escaped = escapeWshSendKeys(message);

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
$wsh.SendKeys("${escaped}")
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
```

- [ ] **Step 9.4: Run tests to verify they pass**

```bash
cd packages/agent-manager && npm test -- --testPathPattern="TtyWriter.win" --no-coverage
```

Expected: PASS

- [ ] **Step 9.5: Commit**

```bash
git add packages/agent-manager/src/terminal/TtyWriter.win.ts packages/agent-manager/src/__tests__/terminal/TtyWriter.win.test.ts
git commit -m "feat(agent-manager): add TtyWriter.win.ts — WScript.Shell SendKeys injection"
```

---

## Task 10: Add Windows dispatch to `TtyWriter.ts`

**Files:**
- Modify: `packages/agent-manager/src/terminal/TtyWriter.ts`

- [ ] **Step 10.1: Add dispatch import**

Add after the existing imports in `packages/agent-manager/src/terminal/TtyWriter.ts`:

```typescript
import { isWindows } from '../utils/platform';
import { sendWin } from './TtyWriter.win';
```

- [ ] **Step 10.2: Add Windows cases to the `send` switch statement**

In the `send` static method, add Windows cases before the `default` case:

```typescript
static async send(location: TerminalLocation, message: string): Promise<void> {
    switch (location.type) {
        case TerminalType.TMUX:
            return TtyWriter.sendViaTmux(location.identifier, message);
        case TerminalType.ITERM2:
            return TtyWriter.sendViaITerm2(location.tty, message);
        case TerminalType.TERMINAL_APP:
            return TtyWriter.sendViaTerminalApp(location.tty, message);
        case TerminalType.WINDOWS_TERMINAL:
        case TerminalType.VSCODE:
            if (isWindows) return sendWin(location, message);
            throw new Error(
                `Cannot send input: terminal type "${location.type}" is Windows-only.`
            );
        default:
            throw new Error(
                `Cannot send input: unsupported terminal type "${location.type}". ` +
                'Supported: tmux, iTerm2, Terminal.app, Windows Terminal, VS Code.'
            );
    }
}
```

- [ ] **Step 10.3: Run all TtyWriter tests to verify no regressions**

```bash
cd packages/agent-manager && npm test -- --testPathPattern="TtyWriter" --no-coverage
```

Expected: PASS (both `TtyWriter.test.ts` and `TtyWriter.win.test.ts`)

- [ ] **Step 10.4: Commit**

```bash
git add packages/agent-manager/src/terminal/TtyWriter.ts
git commit -m "feat(agent-manager): add Windows dispatch to TtyWriter.ts"
```

---

## Task 11: Full test suite — verify no regressions

- [ ] **Step 11.1: Run the complete test suite**

```bash
cd packages/agent-manager && npm test --no-coverage
```

Expected: ALL PASS — existing Unix tests untouched, all new Windows tests passing.

- [ ] **Step 11.2: TypeScript typecheck**

```bash
cd packages/agent-manager && npm run typecheck
```

Expected: no errors.

- [ ] **Step 11.3: Commit if any fixes were required**

Only commit if the typecheck or tests revealed issues that required code changes.

```bash
git add -p
git commit -m "fix(agent-manager): resolve typecheck issues from Windows dispatch wiring"
```

---

## Known Limitations (document, do not implement)

The following are out of scope for this plan and should be noted in a follow-up issue:

- **Pane-level targeting in Windows Terminal**: `SendKeys` sends to the active pane. Multi-tab/pane support requires the Windows Terminal COM `IWindowsTerminal` interface.
- **WSL agent processes**: Agents running inside WSL appear as `wsl.exe` to Win32 and are not detected. Requires WSL interop integration.
- **Working directory on Windows**: `batchGetProcessCwds` always returns an empty map. CWD is available via `NtQueryInformationProcess` but requires a native Node.js addon. The existing birthtime heuristic covers most cases.
