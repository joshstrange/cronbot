import Database from 'better-sqlite3';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { type Compilable, Kysely, SqliteDialect } from 'kysely';
import { ensureStateDir, inStateDir, paths } from './paths.js';

export const BUSY_TIMEOUT_MS = 5000;

export interface JobsTable {
  id: string;
  text: string;
  context: string | null;
  label: string;
  /** Naive wall clock `YYYY-MM-DDTHH:MM:SS` in `tz`. */
  due: string;
  tz: string;
  every: string | null;
  until: string | null;
  cwd: string;
  workspace: string;
  agent: string | null;
  permission_mode: string | null;
  status: string;
  /** JSON text. */
  origin: string | null;
  created_at: string;
  claim_pid: number | null;
  claim_at: string | null;
  deferrals: number;
  /** Naive wall clock in `tz`, like `due`. */
  retry_due: string | null;
  deleted_at: string | null;
  /** `check` (an ordinary job) or `ask` (a run that turns a request into a job). */
  kind: string;
}

export interface RunsTable {
  id: string;
  job_id: string;
  agent: string;
  /** The due wall clock this run was for (series due or retry_due). */
  occurrence: string;
  started_at: string;
  ended_at: string | null;
  state: string;
  promoted_at: string | null;
  reason: string | null;
  summary: string | null;
  snooze_until: string | null;
  session_id: string | null;
  terminal: string | null;
  agent_name: string | null;
  tab_label: string | null;
  brief_path: string | null;
  promote_deferrals: number;
  /** 0 or 1. */
  hook_reported: number;
  /** 0 or 1: whether this run's outcome may change its job (0 for a test fire). */
  consume: number;
  /** UTC instant a process claimed this run's promotion; null when nobody holds it. */
  promoting_at: string | null;
  /** UTC instant cronbot gave up showing this run and degraded it instead. */
  gave_up_at: string | null;
  /** UTC instant the user dismissed this run from "waiting on you". */
  acknowledged_at: string | null;
  /** UTC instant the run's Herdr tab was seen to be closed. */
  tab_closed_at: string | null;
  /** UTC instant the backstop closes a quiet run's terminal; null when no close is pending. */
  close_after: string | null;
  /** UTC instant a held needs-you run is shown anyway; null when no hold is pending. */
  promote_after: string | null;
}

export interface SessionsTable {
  /** Public id (16 hex characters); URLs carry this, never the secret. */
  id: string;
  /** SHA-256 hex of the cookie secret. */
  secret_hash: string;
  label: string;
  created_at: string;
  last_seen_at: string;
  revoked_at: string | null;
}

export interface LoginLinksTable {
  /** SHA-256 hex of the one-time code. */
  code_hash: string;
  created_at: string;
  expires_at: string;
  used_at: string | null;
}

export interface DaemonStateTable {
  key: string;
  value: string;
  updated_at: string;
}

export interface DB {
  jobs: JobsTable;
  runs: RunsTable;
  sessions: SessionsTable;
  login_links: LoginLinksTable;
  daemon_state: DaemonStateTable;
}

/** A Kysely query builder over the store, with the better-sqlite3 handle at `raw`. */
export type Db = Kysely<DB> & { readonly raw: Database.Database };

/**
 * Schema migrations, applied in order. Entry `i` takes the schema from
 * `PRAGMA user_version = i` to `i + 1`. Never edit a shipped entry; append.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE jobs (
    id              TEXT PRIMARY KEY,
    text            TEXT NOT NULL,
    context         TEXT,
    label           TEXT NOT NULL,
    due             TEXT NOT NULL,
    tz              TEXT NOT NULL,
    every           TEXT,
    until           TEXT,
    cwd             TEXT NOT NULL,
    workspace       TEXT NOT NULL,
    agent           TEXT CHECK (agent IN ('claude', 'codex')),
    permission_mode TEXT,
    status          TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'done', 'failed', 'awaiting_approval')),
    origin          TEXT,
    created_at      TEXT NOT NULL,
    claim_pid       INTEGER,
    claim_at        TEXT,
    deferrals       INTEGER NOT NULL DEFAULT 0,
    retry_due       TEXT,
    deleted_at      TEXT
  ) STRICT;

  CREATE INDEX jobs_live_status ON jobs (status) WHERE deleted_at IS NULL;

  CREATE TABLE runs (
    id                TEXT PRIMARY KEY,
    job_id            TEXT NOT NULL REFERENCES jobs (id),
    agent             TEXT NOT NULL CHECK (agent IN ('claude', 'codex')),
    occurrence        TEXT NOT NULL,
    started_at        TEXT NOT NULL,
    ended_at          TEXT,
    state             TEXT NOT NULL
                      CHECK (state IN ('running', 'needs_you', 'nothing', 'snoozed',
                                       'no_report', 'skipped', 'degraded', 'failed')),
    promoted_at       TEXT,
    reason            TEXT,
    summary           TEXT,
    snooze_until      TEXT,
    session_id        TEXT,
    terminal          TEXT,
    agent_name        TEXT,
    tab_label         TEXT,
    brief_path        TEXT,
    promote_deferrals INTEGER NOT NULL DEFAULT 0,
    legacy            INTEGER NOT NULL DEFAULT 0,
    hook_reported     INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  CREATE INDEX runs_job ON runs (job_id, started_at);
  CREATE INDEX runs_state ON runs (state);
  `,
  // 2: a run records whether its dispatch consumed the job, so every job
  // effect of its outcome can be derived from the run alone.
  `
  ALTER TABLE runs ADD COLUMN consume INTEGER NOT NULL DEFAULT 1;
  `,
  // 3: the promotion claim, so the server and a tick never promote one run twice.
  `
  ALTER TABLE runs ADD COLUMN promoting_at TEXT;
  `,
  // 4: when showing a run was given up for a degrade, so it is degraded once.
  `
  ALTER TABLE runs ADD COLUMN gave_up_at TEXT;
  `,
  // 5: web UI sessions and login links, the daemon's heartbeat, and the two
  // marks that take a run off "waiting on you".
  `
  CREATE TABLE sessions (id TEXT PRIMARY KEY, secret_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL,
    created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, revoked_at TEXT) STRICT;
  CREATE TABLE login_links (code_hash TEXT PRIMARY KEY, created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL, used_at TEXT) STRICT;
  CREATE TABLE daemon_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL) STRICT;
  ALTER TABLE runs ADD COLUMN acknowledged_at TEXT;
  ALTER TABLE runs ADD COLUMN tab_closed_at TEXT;
  `,
  // 6: a quiet report defers its terminal's close to the agent's turn end;
  // this is when the backstop closes it anyway.
  `
  ALTER TABLE runs ADD COLUMN close_after TEXT;
  `,
  // 7: a needs-you report holds the run's promotion until the agent is waiting
  // on the user (its turn ends, or it asks); this is when it is shown anyway.
  `
  ALTER TABLE runs ADD COLUMN promote_after TEXT;
  `,
  // 8: runs imported from claude-reminders are no longer a kind of their own.
  // They become ordinary history: never waiting on the user, tab long gone.
  `
  UPDATE runs SET acknowledged_at = COALESCE(acknowledged_at, started_at),
    tab_closed_at = COALESCE(tab_closed_at, started_at)
    WHERE legacy = 1;
  ALTER TABLE runs DROP COLUMN legacy;
  `,
  // 9: a job's kind. An `ask` job's run does not check anything: it reads a
  // request in plain words and schedules the job it describes.
  `
  ALTER TABLE jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'check' CHECK (kind IN ('check', 'ask'));
  `,
];

function migrate(raw: Database.Database): void {
  // IMMEDIATE, and the version is re-read inside it, so two processes opening
  // a fresh file at once cannot both apply the same migration.
  raw
    .transaction(() => {
      const version = raw.pragma('user_version', { simple: true }) as number;
      for (let i = version; i < MIGRATIONS.length; i++) {
        raw.exec(MIGRATIONS[i] as string);
        raw.pragma(`user_version = ${i + 1}`);
      }
    })
    .immediate();
}

/**
 * Open (creating if needed) the store: WAL, a 5 s busy timeout, foreign keys
 * on, and every pending migration applied.
 */
export function openDb(file: string = paths().db): Db {
  if (file !== ':memory:') {
    if (inStateDir(file)) ensureStateDir();
    mkdirSync(dirname(file), { recursive: true });
  }
  const raw = new Database(file, { timeout: BUSY_TIMEOUT_MS });
  raw.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
  raw.pragma('journal_mode = WAL');
  raw.pragma('foreign_keys = ON');
  migrate(raw);
  const db = new Kysely<DB>({ dialect: new SqliteDialect({ database: raw }) });
  return Object.assign(db, { raw }) as Db;
}

/**
 * Open an existing store read-only, for a process that only looks (doctor).
 * Null when the file is missing; never creates or migrates it.
 */
export function openDbReadOnly(file: string = paths().db): Db | null {
  if (!existsSync(file)) return null;
  const raw = new Database(file, { readonly: true, fileMustExist: true, timeout: BUSY_TIMEOUT_MS });
  raw.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
  const db = new Kysely<DB>({ dialect: new SqliteDialect({ database: raw }) });
  return Object.assign(db, { raw }) as Db;
}

// Kysely only builds the SQL here; better-sqlite3 runs it synchronously, so a
// whole read-modify-write fits in one synchronous transaction.

type Param = string | number | bigint | Buffer | null;

function compiled(q: Compilable): { sql: string; params: Param[] } {
  const c = q.compile();
  return { sql: c.sql, params: c.parameters as Param[] };
}

/** Every row a query returns. */
export function all<R>(db: Db, q: Compilable<R>): R[] {
  const { sql, params } = compiled(q);
  return db.raw.prepare(sql).all(...params) as R[];
}

/** The first row a query returns, if any. */
export function first<R>(db: Db, q: Compilable<R>): R | undefined {
  const { sql, params } = compiled(q);
  return db.raw.prepare(sql).get(...params) as R | undefined;
}

/** Run a statement that returns no rows; the number of rows it changed. */
export function exec(db: Db, q: Compilable): number {
  const { sql, params } = compiled(q);
  return db.raw.prepare(sql).run(...params).changes;
}

/**
 * Run `fn` in one IMMEDIATE transaction (a savepoint when already inside one).
 * IMMEDIATE takes the write lock up front, so a read-then-write never fails
 * on lock upgrade; other writers wait up to the busy timeout.
 */
export function transaction<T>(db: Db, fn: () => T): T {
  return db.raw.transaction(fn).immediate();
}
