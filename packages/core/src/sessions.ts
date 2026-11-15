import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DateTime } from 'luxon';
import { all, type Db, exec, first, transaction } from './db.js';
import { NotFound } from './errors.js';

export const LOGIN_LINK_TTL_SECONDS = 600;
export const SESSION_MAX_AGE_DAYS = 400;
export const SESSION_TOUCH_SECONDS = 60;

export interface Session {
  /** Public id; safe to put in a URL. */
  id: string;
  label: string;
  created_at: string;
  last_seen_at: string;
  revoked_at: string | null;
}

function instant(dt: DateTime): string {
  return dt.toUTC().set({ millisecond: 0 }).toISO({ suppressMilliseconds: true }) as string;
}

function hash(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function publicSession(row: {
  id: string;
  label: string;
  created_at: string;
  last_seen_at: string;
  revoked_at: string | null;
}): Session {
  const { id, label, created_at, last_seen_at, revoked_at } = row;
  return { id, label, created_at, last_seen_at, revoked_at };
}

/**
 * Web UI sign-in: single-use login links redeemed for long-lived sessions.
 * Only SHA-256 hashes of codes and secrets are stored.
 */
export class SessionStore {
  constructor(
    private readonly db: Db,
    private readonly clock: () => DateTime,
  ) {}

  createLoginLink(): { code: string; expires_at: string } {
    const now = this.clock();
    const code = randomBytes(32).toString('base64url');
    const expires_at = instant(now.plus({ seconds: LOGIN_LINK_TTL_SECONDS }));
    exec(
      this.db,
      this.db
        .insertInto('login_links')
        .values({ code_hash: hash(code), created_at: instant(now), expires_at, used_at: null }),
    );
    return { code, expires_at };
  }

  /** Trade a login code for a session; null for an unknown, used or expired code. */
  redeem(code: string, label: string): { session: Session; secret: string } | null {
    const now = this.clock();
    const stamp = instant(now);
    return transaction(this.db, () => {
      const codeHash = hash(code);
      const row = first(
        this.db,
        this.db.selectFrom('login_links').selectAll().where('code_hash', '=', codeHash),
      );
      if (
        row === undefined ||
        !sameHash(row.code_hash, codeHash) ||
        row.used_at !== null ||
        row.expires_at <= stamp
      ) {
        return null;
      }
      exec(
        this.db,
        this.db
          .updateTable('login_links')
          .set({ used_at: stamp })
          .where('code_hash', '=', codeHash),
      );
      const secret = randomBytes(32).toString('base64url');
      const session = {
        id: randomBytes(8).toString('hex'),
        label,
        created_at: stamp,
        last_seen_at: stamp,
        revoked_at: null,
      };
      exec(
        this.db,
        this.db.insertInto('sessions').values({ ...session, secret_hash: hash(secret) }),
      );
      return { session, secret };
    });
  }

  /** The live session a cookie secret belongs to, touching `last_seen_at` at most once a minute. */
  authenticate(secret: string): Session | null {
    const now = this.clock();
    const secretHash = hash(secret);
    return transaction(this.db, () => {
      const row = first(
        this.db,
        this.db.selectFrom('sessions').selectAll().where('secret_hash', '=', secretHash),
      );
      if (row === undefined || !sameHash(row.secret_hash, secretHash)) return null;
      if (row.revoked_at !== null) return null;
      if (row.created_at <= instant(now.minus({ days: SESSION_MAX_AGE_DAYS }))) return null;
      const lastSeen = row.last_seen_at;
      if (instant(now.minus({ seconds: SESSION_TOUCH_SECONDS })) >= lastSeen) {
        const stamp = instant(now);
        exec(
          this.db,
          this.db.updateTable('sessions').set({ last_seen_at: stamp }).where('id', '=', row.id),
        );
        return publicSession({ ...row, last_seen_at: stamp });
      }
      return publicSession(row);
    });
  }

  /** Live (unrevoked) sessions, newest first. */
  list(): Session[] {
    return all(
      this.db,
      this.db
        .selectFrom('sessions')
        .selectAll()
        .where('revoked_at', 'is', null)
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc'),
    ).map(publicSession);
  }

  revoke(id: string): Session {
    const now = this.clock();
    return transaction(this.db, () => {
      const row = first(this.db, this.db.selectFrom('sessions').selectAll().where('id', '=', id));
      if (row === undefined) throw new NotFound(`no session "${id}"`);
      if (row.revoked_at !== null) return publicSession(row);
      const revoked_at = instant(now);
      exec(this.db, this.db.updateTable('sessions').set({ revoked_at }).where('id', '=', id));
      return publicSession({ ...row, revoked_at });
    });
  }

  /** Revoke every live session; how many there were. */
  revokeAll(): number {
    const now = this.clock();
    return exec(
      this.db,
      this.db
        .updateTable('sessions')
        .set({ revoked_at: instant(now) })
        .where('revoked_at', 'is', null),
    );
  }
}
