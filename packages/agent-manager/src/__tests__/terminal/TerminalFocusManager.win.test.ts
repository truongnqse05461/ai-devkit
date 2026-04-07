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
    beforeEach(() => { mockedExecPS.mockReset(); });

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
    beforeEach(() => { mockedExecPS.mockReset(); });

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
