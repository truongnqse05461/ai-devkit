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
        const pathList = dirs.map(d => `'${d.replace(/'/g, "''")}'`).join(',');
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
