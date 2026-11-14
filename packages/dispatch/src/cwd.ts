import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import type { Job } from '@cronbot/core';

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The directory to start in, falling back to home (with a note for the brief) when it is gone. */
export function cwdFor(job: Job): { cwd: string; note?: string } {
  if (job.cwd && isDir(job.cwd)) return { cwd: job.cwd };
  return {
    cwd: homedir(),
    note:
      `The directory this job was created in (\`${job.cwd}\`) no longer exists, so this ` +
      'run started in your home directory instead. That may itself be the thing worth ' +
      'asking about.',
  };
}
