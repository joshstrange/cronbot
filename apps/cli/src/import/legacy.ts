// `cronbot import`: an upsert of claude-reminders' reminders.json into the
// store, where the JSON wins. It writes through core's store directly (not the
// HTTP API) so one transaction covers the whole file.
import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DateTime } from 'luxon';
import {
  type Db,
  Invalid,
  type JobsTable,
  localTzName,
  naive,
  newRunId,
  resolve,
  type RunsTable,
  transaction,
} from '@cronbot/core';

/** What `importLegacy` needs: the store and the clock that stamps tombstones. */
export interface ImportCtx {
  db: Db;
  clock: () => DateTime;
}

export interface ImportOptions {
  /** Path to claude-reminders' `bin/remind`: check every due against its own `resolve()`. */
  verifyWith?: string;
  /** Work out the counts, then roll back. */
  dryRun?: boolean;
  /** How long `verifyWith`'s Python may take before the import fails (default 30 s). */
  verifyTimeoutMs?: number;
}

const VERIFY_TIMEOUT_MS = 30_000;

export interface ImportResult {
  /** Jobs inserted or overwritten from the JSON (every record in it). */
  upserted: number;
  /** Imported jobs missing from the JSON that this import tombstoned. */
  tombstoned: number;
  /** Legacy runs the JSON's `fires[]` map to, whether new or already present. */
  runs: number;
  /** One line per job whose due resolves differently in Python. Non-empty means nothing was written. */
  mismatches: string[];
}

/** A legacy `fires[]` entry. */
interface Fire {
  /** Local ISO with an offset, as Python's `now.isoformat()` wrote it. */
  at: string;
  outcome: string;
  detail: string;
}

interface Parsed {
  /** The record as read, which is what Python's `resolve()` is given. */
  record: Record<string, unknown>;
  job: JobsTable;
  fires: Fire[];
}

const IMPORTED_PREFIX = 'r-';
const STATUSES = ['pending', 'done', 'failed'];

/** Legacy fire outcomes that map to a run state; anything else is a `failed` run. */
const FIRE_STATES: Record<string, string> = {
  tab: 'needs_you',
  skipped: 'skipped',
  degraded: 'degraded',
  failed: 'failed',
};

const JOB_COLUMNS: readonly (keyof JobsTable)[] = [
  'id',
  'text',
  'context',
  'label',
  'due',
  'tz',
  'every',
  'until',
  'cwd',
  'workspace',
  'agent',
  'permission_mode',
  'status',
  'origin',
  'created_at',
  'claim_pid',
  'claim_at',
  'deferrals',
  'retry_due',
  'deleted_at',
];

// An upsert, never INSERT OR REPLACE: a replace deletes the row first, which
// the runs.job_id foreign key refuses.
const UPSERT_JOB = `
  INSERT INTO jobs (${JOB_COLUMNS.join(', ')})
  VALUES (${JOB_COLUMNS.map((c) => `@${c}`).join(', ')})
  ON CONFLICT (id) DO UPDATE SET
  ${JOB_COLUMNS.filter((c) => c !== 'id')
    .map((c) => `${c} = excluded.${c}`)
    .join(',\n  ')}`;

/** Loads `bin/remind` the way remind-serve does, then prints `{id: epoch seconds}` for the records on stdin. */
const PY_RESOLVE = `
import contextlib, importlib.util, json, sys
from importlib.machinery import SourceFileLoader

# Read-only: no __pycache__ beside the script being checked.
sys.dont_write_bytecode = True
path = sys.argv[1]
loader = SourceFileLoader("remind", path)
spec = importlib.util.spec_from_file_location("remind", path, loader=loader)
if spec is None:
    raise SystemExit("cannot load %s" % path)
mod = importlib.util.module_from_spec(spec)
sys.modules["remind"] = mod
with contextlib.redirect_stdout(sys.stderr):
    loader.exec_module(mod)

out = {}
for r in json.load(sys.stdin):
    try:
        out[r["id"]] = mod.resolve(r).timestamp()
    except Exception as exc:
        out[r["id"]] = "error: %s" % exc
sys.stdout.write(json.dumps(out))
`;

function fail(where: string, message: string): never {
  throw new Invalid(`${where}: ${message}`);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function text(r: Record<string, unknown>, key: string, where: string): string {
  const v = r[key];
  if (typeof v !== 'string' || v === '') fail(where, `"${key}" must be a non-empty string`);
  return v;
}

function optionalText(r: Record<string, unknown>, key: string, where: string): string | null {
  const v = r[key];
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string') fail(where, `"${key}" must be a string or null`);
  return v;
}

/** A UTC instant `YYYY-MM-DDTHH:MM:SSZ`, the form runs store. */
function utc(dt: DateTime): string {
  return dt.toUTC().set({ millisecond: 0 }).toISO({ suppressMilliseconds: true }) as string;
}

function isoSeconds(dt: DateTime): string {
  return dt.set({ millisecond: 0 }).toISO({ suppressMilliseconds: true }) as string;
}

function parseFires(r: Record<string, unknown>, where: string): Fire[] {
  const fires = r['fires'] ?? [];
  if (!Array.isArray(fires)) fail(where, '"fires" must be a list');
  return fires.map((f: unknown, i) => {
    const at = `${where} fires[${i}]`;
    if (!isObject(f)) fail(at, 'must be an object');
    return {
      at: text(f, 'at', at),
      outcome: text(f, 'outcome', at),
      detail: optionalText(f, 'detail', at) ?? '',
    };
  });
}

function parseRecord(r: unknown, index: number): Parsed {
  let where = `reminders[${index}]`;
  if (!isObject(r)) fail(where, 'must be an object');
  const id = text(r, 'id', where);
  where = id;
  if (!id.startsWith(IMPORTED_PREFIX)) {
    fail(where, `not a claude-reminders id (they start with "${IMPORTED_PREFIX}")`);
  }

  // Python falls back to this host's zone for a record without one.
  const tz = optionalText(r, 'tz', where) ?? localTzName();
  const due = text(r, 'due', where);
  try {
    resolve(due, tz);
  } catch (e) {
    fail(where, e instanceof Error ? e.message : String(e));
  }

  const status = text(r, 'status', where);
  if (!STATUSES.includes(status)) fail(where, `unknown status "${status}"`);

  const origin = r['origin'] ?? null;
  if (origin !== null && !isObject(origin)) fail(where, '"origin" must be an object or null');

  const deferrals = r['deferrals'] ?? 0;
  if (!Number.isInteger(deferrals) || (deferrals as number) < 0) {
    fail(where, '"deferrals" must be a whole number');
  }

  const job: JobsTable = {
    id,
    text: text(r, 'text', where),
    context: optionalText(r, 'context', where),
    label: text(r, 'label', where),
    due,
    tz,
    every: optionalText(r, 'every', where),
    until: optionalText(r, 'until', where),
    cwd: text(r, 'cwd', where),
    workspace: text(r, 'workspace', where),
    // Null: the configured default agent and its own permission mode.
    agent: null,
    permission_mode: null,
    status,
    origin: origin === null ? null : JSON.stringify(origin),
    created_at: text(r, 'created_at', where),
    // A Python claim is its dispatcher's lock, meaningless here.
    claim_pid: null,
    claim_at: null,
    deferrals: deferrals as number,
    retry_due: null,
    deleted_at: null,
  };
  return { record: r, job, fires: parseFires(r, where) };
}

function readLegacy(file: string): Parsed[] {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Invalid(`${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!isObject(data) || !Array.isArray(data['reminders'])) {
    throw new Invalid(`${file} is not a claude-reminders store (no "reminders" list)`);
  }
  const parsed = data['reminders'].map(parseRecord);
  const seen = new Set<string>();
  for (const p of parsed) {
    if (seen.has(p.job.id)) throw new Invalid(`${file}: "${p.job.id}" appears more than once`);
    seen.add(p.job.id);
  }
  return parsed;
}

/**
 * Compare every job's due instant (epoch seconds) between claude-reminders'
 * own `resolve()` and core's. One line per job that differs.
 */
function verify(remindBin: string, parsed: Parsed[], timeoutMs: number): string[] {
  // The records go to Python as a file on its stdin, never streamed. spawnSync's
  // `input` writes over a socketpair, and a payload bigger than its buffer
  // (every real store is) needs a "writable" wakeup that macOS loses about once
  // in 1,500 runs: node waits in kevent, Python in read(), forever. That is how
  // the cronbot shadow once sat for 12 hours.
  const dir = mkdtempSync(join(tmpdir(), 'cronbot-verify-'));
  let fd: number | null = null;
  let py;
  try {
    const file = join(dir, 'records.json');
    writeFileSync(file, JSON.stringify(parsed.map((p) => p.record)));
    fd = openSync(file, 'r');
    // The limit stays as a backstop for a remind that hangs on its own.
    py = spawnSync('python3', ['-c', PY_RESOLVE, remindBin], {
      stdio: [fd, 'pipe', 'pipe'],
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
    });
  } finally {
    if (fd !== null) closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
  if ((py.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') {
    throw new Error(`--verify-with ${remindBin} timed out after ${timeoutMs} ms`);
  }
  if (py.error) throw new Error(`--verify-with needs python3: ${py.error.message}`);
  if (py.status !== 0) {
    throw new Error(
      `--verify-with ${remindBin} failed: ${py.stderr.trim() || `exit ${py.status}`}`,
    );
  }
  let theirs: Record<string, unknown>;
  try {
    theirs = JSON.parse(py.stdout) as Record<string, unknown>;
  } catch {
    throw new Error(`--verify-with ${remindBin} printed something other than JSON`);
  }

  const mismatches: string[] = [];
  for (const { job } of parsed) {
    const ours = resolve(job.due, job.tz).toSeconds();
    const python = theirs[job.id];
    if (python !== ours) {
      const said =
        typeof python === 'number' ? String(python) : `(${String(python ?? 'no result')})`;
      mismatches.push(`${job.id}: python ${said} != cronbot ${ours} (due ${job.due} ${job.tz})`);
    }
  }
  return mismatches;
}

/** A legacy fire as a run row (without its id). */
function runFromFire(job: JobsTable, fire: Fire): Omit<RunsTable, 'id'> {
  // Python always wrote an offset; a bare wall clock is read in the job's zone.
  const at = DateTime.fromISO(fire.at, { zone: job.tz, setZone: true });
  if (!at.isValid) throw new Invalid(`${job.id}: invalid fire time "${fire.at}"`);
  const when = utc(at);
  const state = FIRE_STATES[fire.outcome] ?? 'failed';
  const detail =
    state === 'failed' && fire.outcome !== 'failed'
      ? `legacy outcome "${fire.outcome}"${fire.detail ? `: ${fire.detail}` : ''}`
      : fire.detail;
  return {
    job_id: job.id,
    agent: 'claude',
    // Fires never recorded which due they were for; the wall clock they fired at stands in.
    occurrence: naive(at.setZone(job.tz)),
    started_at: when,
    ended_at: when,
    state,
    promoted_at: fire.outcome === 'tab' ? when : null,
    reason: detail === '' ? null : detail,
    summary: null,
    snooze_until: null,
    session_id: null,
    terminal: null,
    agent_name: null,
    tab_label: null,
    brief_path: null,
    promote_deferrals: 0,
    promoting_at: null,
    gave_up_at: null,
    acknowledged_at: null,
    tab_closed_at: null,
    close_after: null,
    promote_after: null,
    legacy: 1,
    hook_reported: 0,
    consume: 1,
  };
}

/** Thrown inside the transaction to roll a dry run back. */
class DryRun extends Error {}

function apply(db: Db, parsed: Parsed[], now: DateTime): Omit<ImportResult, 'mismatches'> {
  const upsertJob = db.raw.prepare(UPSERT_JOB);
  const findRun = db.raw.prepare<[string, string], { id: string; legacy: number }>(
    'SELECT id, legacy FROM runs WHERE job_id = ? AND started_at = ?',
  );
  const runExists = db.raw.prepare('SELECT 1 FROM runs WHERE id = ?');
  const insertRun = db.raw.prepare(
    `INSERT INTO runs (id, job_id, agent, occurrence, started_at, ended_at, state, promoted_at,
       reason, summary, snooze_until, session_id, terminal, agent_name, tab_label, brief_path,
       promote_deferrals, legacy, hook_reported, consume)
     VALUES (@id, @job_id, @agent, @occurrence, @started_at, @ended_at, @state, @promoted_at,
       @reason, @summary, @snooze_until, @session_id, @terminal, @agent_name, @tab_label,
       @brief_path, @promote_deferrals, @legacy, @hook_reported, @consume)`,
  );
  // The JSON wins for a legacy run too; a native run at the same instant is left alone.
  const updateRun = db.raw.prepare(
    `UPDATE runs SET occurrence = @occurrence, ended_at = @ended_at, state = @state,
       promoted_at = @promoted_at, reason = @reason
     WHERE id = @id AND legacy = 1`,
  );

  let runs = 0;
  for (const { job, fires } of parsed) {
    upsertJob.run(job);
    const synced = new Set<string>();
    for (const fire of fires) {
      const run = runFromFire(job, fire);
      const existing = findRun.get(job.id, run.started_at);
      if (existing) updateRun.run({ ...run, id: existing.id });
      else insertRun.run({ ...run, id: newRunId((id) => runExists.get(id) !== undefined) });
      synced.add(run.started_at);
    }
    runs += synced.size;
  }

  // Only jobs this import owns: a native (`j-`) job is never touched.
  const listed = new Set(parsed.map((p) => p.job.id));
  const live = db.raw
    .prepare<[], { id: string }>(
      `SELECT id FROM jobs WHERE substr(id, 1, ${IMPORTED_PREFIX.length}) = '${IMPORTED_PREFIX}'
         AND deleted_at IS NULL`,
    )
    .all();
  const tombstone = db.raw.prepare('UPDATE jobs SET deleted_at = ? WHERE id = ?');
  let tombstoned = 0;
  for (const { id } of live) {
    if (listed.has(id)) continue;
    tombstone.run(isoSeconds(now), id);
    tombstoned++;
  }

  return { upserted: parsed.length, tombstoned, runs };
}

/**
 * Upsert claude-reminders' `reminders.json` into the store in one
 * transaction: the JSON wins for every job it lists, `fires[]` become legacy
 * runs (one per job and instant), and imported jobs missing from it are
 * tombstoned. With `verifyWith`, any due that Python resolves differently
 * aborts the import before anything is written.
 */
export function importLegacy(
  file: string,
  ctx: ImportCtx,
  { verifyWith, dryRun = false, verifyTimeoutMs = VERIFY_TIMEOUT_MS }: ImportOptions = {},
): ImportResult {
  const parsed = readLegacy(file);
  if (verifyWith) {
    const mismatches = verify(verifyWith, parsed, verifyTimeoutMs);
    if (mismatches.length > 0) return { upserted: 0, tombstoned: 0, runs: 0, mismatches };
  }

  let counts: Omit<ImportResult, 'mismatches'> = { upserted: 0, tombstoned: 0, runs: 0 };
  try {
    transaction(ctx.db, () => {
      counts = apply(ctx.db, parsed, ctx.clock());
      if (dryRun) throw new DryRun();
    });
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
  }
  return { ...counts, mismatches: [] };
}
