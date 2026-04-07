/**
 * Shared terminal type definitions.
 * Extracted into a standalone file to avoid circular imports between
 * TerminalFocusManager.ts and TerminalFocusManager.win.ts.
 */

export enum TerminalType {
    TMUX = 'tmux',
    ITERM2 = 'iterm2',
    TERMINAL_APP = 'terminal-app',
    WINDOWS_TERMINAL = 'windows-terminal',
    VSCODE = 'vscode',
    UNKNOWN = 'unknown',
}

export interface TerminalLocation {
    type: TerminalType;
    identifier: string; // e.g., "session:window.pane" for tmux, or TTY for others
    tty: string;        // e.g., "/dev/ttys030"
}
