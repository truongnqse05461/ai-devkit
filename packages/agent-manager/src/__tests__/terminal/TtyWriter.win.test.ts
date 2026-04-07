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
    beforeEach(() => { mockedExecPS.mockReset(); });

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

    it('escapes double quotes for PowerShell context', async () => {
        mockedExecPS.mockResolvedValue('ok');
        await sendWin(wtLocation, 'say "hello"');
        const script = (mockedExecPS.mock.calls[0] as unknown[])[0] as string;
        expect(script).toContain('`"');
        expect(script).not.toMatch(/"hello"/);
    });
});
