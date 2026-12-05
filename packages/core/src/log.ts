import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DateTime } from 'luxon';
import { ensureStateDir, inStateDir, paths } from './paths.js';

export const LOG_MAX_BYTES = 1024 * 1024;
export const LOG_KEEP_LINES = 2000;

/**
 * Once the log is over LOG_MAX_BYTES, keep only its last LOG_KEEP_LINES lines.
 * Never throws: losing log lines must not stop a dispatch.
 */
export function rotateLog(file: string = paths().log): void {
  try {
    if (statSync(file).size <= LOG_MAX_BYTES) return;
    const lines = readFileSync(file, 'utf8').split('\n');
    if (lines.at(-1) === '') lines.pop();
    writeFileSync(file, `${lines.slice(-LOG_KEEP_LINES).join('\n')}\n`);
  } catch {
    // A missing or unreadable log is not worth failing over.
  }
}

/** Append one `YYYY-MM-DDTHH:MM:SS message` line (local time). Never throws. */
export function log(message: string, file: string = paths().log): void {
  try {
    if (inStateDir(file)) ensureStateDir();
    mkdirSync(dirname(file), { recursive: true });
    rotateLog(file);
    const stamp = DateTime.now().setLocale('en-US').toFormat("yyyy-MM-dd'T'HH:mm:ss");
    appendFileSync(file, `${stamp} ${message}\n`);
  } catch {
    // As above.
  }
}
