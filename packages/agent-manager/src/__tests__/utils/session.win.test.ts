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
    beforeEach(() => { mockedSpawnPSSync.mockReset(); });

    it('parses Get-ChildItem CreationTime output into SessionFile entries', () => {
        // FILETIME for 2026-04-08T00:00:00Z:
        // Unix ms: 1744070400000
        // FILETIME: 1744070400000 * 10000 + 116444736000000000 = 133885440000000000
        mockedSpawnPSSync.mockReturnValue(JSON.stringify([
            { FullName: 'C:\\Users\\user\\.claude\\projects\\my-app\\abc123.jsonl', BirthTime: '133885440000000000' },
            { FullName: 'C:\\Users\\user\\.claude\\projects\\my-app\\def456.jsonl', BirthTime: '133885440010000000' },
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
            { FullName: 'C:\\dir\\sessions.json', BirthTime: '133885440000000000' },
            { FullName: 'C:\\dir\\abc123.jsonl', BirthTime: '133885440000000000' },
        ]));
        const results = batchGetSessionFileBirthtimes(['C:\\dir']);
        expect(results).toHaveLength(1);
        expect(results[0].sessionId).toBe('abc123');
    });

    it('handles single-file result (object not array)', () => {
        mockedSpawnPSSync.mockReturnValue(JSON.stringify(
            { FullName: 'C:\\dir\\abc123.jsonl', BirthTime: '133885440000000000' },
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

    it('escapes single quotes in directory paths to prevent PowerShell injection', () => {
        mockedSpawnPSSync.mockReturnValue(JSON.stringify([]));
        batchGetSessionFileBirthtimes(["C:\\Users\\alice's docs\\.claude"]);
        const script = (mockedSpawnPSSync.mock.calls[0] as unknown[])[0] as string;
        expect(script).toContain("'C:\\Users\\alice''s docs\\.claude'");
        expect(script).not.toContain("alice's");
    });
});
