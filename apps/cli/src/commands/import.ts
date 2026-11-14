import { openDb } from '@cronbot/core';
import { importLegacy } from '../import/legacy.js';
import type { Register } from './types.js';

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// In-process through core, not the HTTP API: the whole file is one transaction.
export const importCmd: Register = (program, env) => {
  program
    .command('import')
    .description("import (or re-sync) claude-reminders' reminders.json; the JSON wins")
    .argument('<file>', 'path to reminders.json')
    .option(
      '--verify-with <remind>',
      "check every due against claude-reminders' own resolve() (path to its bin/remind)",
    )
    .option('--dry-run', 'report the counts without writing anything')
    .action((file: string, o: { verifyWith?: string; dryRun?: boolean }) => {
      const db = openDb();
      try {
        const dryRun = o.dryRun === true;
        const res = importLegacy(
          file,
          { db, clock: env.now },
          { verifyWith: o.verifyWith, dryRun },
        );
        if (res.mismatches.length > 0) {
          for (const m of res.mismatches) env.err(`cronbot: mismatch - ${m}\n`);
          throw new Error(
            `${plural(res.mismatches.length, 'job')} resolve differently; nothing was imported`,
          );
        }
        const jobs = plural(res.upserted, 'job');
        const runs = plural(res.runs, 'run');
        const gone = plural(res.tombstoned, 'job');
        env.out(
          dryRun
            ? `dry run: would import ${jobs} and ${runs}, and tombstone ${gone}\n`
            : `imported ${jobs} and ${runs}; tombstoned ${gone}\n`,
        );
      } finally {
        db.raw.close();
      }
    });
};
