// Internal to @cronbot/core: index.ts does not re-export this module.
import type { AgentName } from './config.js';
import type { JobsTable } from './db.js';
import type { Job, JobKind, JobStatus } from './jobs.js';

/** A `jobs` row as a `Job`. Every reader of the table maps rows through here. */
export function jobFromRow(row: JobsTable): Job {
  return {
    ...row,
    agent: row.agent as AgentName | null,
    status: row.status as JobStatus,
    kind: row.kind as JobKind,
    origin: row.origin === null ? null : (JSON.parse(row.origin) as Record<string, unknown>),
  };
}

/** A `Job` as a `jobs` row. */
export function jobToRow(job: Job): JobsTable {
  return { ...job, origin: job.origin === null ? null : JSON.stringify(job.origin) };
}
