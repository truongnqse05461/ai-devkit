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
    beforeEach(() => { mockedSpawnPSSync.mockReset(); });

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
    beforeEach(() => { mockedSpawnPSSync.mockReset(); });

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
    beforeEach(() => { mockedSpawnPSSync.mockReset(); });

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

    it('filters out non-integer pids before querying PowerShell', () => {
        mockedSpawnPSSync.mockReturnValue(JSON.stringify([
            { Id: 1234, StartTime: '/Date(1744070400000)/' },
        ]));

        // Non-integer values should be filtered — only valid pid 1234 passes through
        const result = batchGetProcessStartTimes([1234, -1, 0]);
        expect(result.size).toBe(1);
        expect(result.has(1234)).toBe(true);
        // Verify the script only contains the valid pid
        const script = (mockedSpawnPSSync.mock.calls[0] as unknown[])[0] as string;
        expect(script).toContain('1234');
        expect(script).not.toContain('-1');
        expect(script).not.toContain(',0');
    });

    it('returns empty map when all pids are filtered out', () => {
        const result = batchGetProcessStartTimes([-1, 0]);
        expect(result).toEqual(new Map());
        expect(mockedSpawnPSSync).not.toHaveBeenCalled();
    });
});

describe('enrichProcesses (Windows)', () => {
    beforeEach(() => { mockedSpawnPSSync.mockReset(); });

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
