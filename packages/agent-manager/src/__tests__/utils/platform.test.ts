import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';

describe('platform', () => {
    beforeEach(() => {
        jest.resetModules();
    });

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
