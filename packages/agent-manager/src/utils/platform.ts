import { spawnSync, execFile } from 'child_process';
import { promisify } from 'util';

// Lazy initialization to avoid issues when execFile is mocked in tests
let execFileAsync: any = null;

function getExecFileAsync() {
  if (!execFileAsync) {
    execFileAsync = promisify(execFile);
  }
  return execFileAsync;
}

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
    const execFileAsyncFn = getExecFileAsync();
    const { stdout } = await execFileAsyncFn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
    );
    return stdout.trim();
}
