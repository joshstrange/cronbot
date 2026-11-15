import type { Hono } from 'hono';
import { localTzName, occurrences, resolve } from '@cronbot/core';
import type { Ctx } from '@cronbot/dispatch';
import type { CalendarResponse } from '@cronbot/protocol';
import { HttpError, route } from '../http.js';
import { isoSeconds, serializeRun } from '../serialize.js';

type DateTime = ReturnType<Ctx['clock']>;

/** The longest range one request may ask for, in days, both ends included. */
export const CALENDAR_MAX_DAYS = 62;
/** Runs in one calendar response, far more than 62 days of any real schedule. */
const CALENDAR_MAX_RUNS = 5000;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The start of `date` (`YYYY-MM-DD`) in `zone`, or 400. */
function startOfDay(name: string, date: string | undefined, zone: string): DateTime {
  const bad = () => new HttpError(400, 'bad_request', `${name} must be a date YYYY-MM-DD`);
  if (date === undefined || !DATE_RE.test(date)) throw bad();
  try {
    // Noon always exists, even on a day whose midnight a DST change skips.
    return resolve(`${date}T12:00:00`, zone).startOf('day');
  } catch {
    throw bad();
  }
}

/**
 * Every pending job's fire instants and every run started in
 * `[start of from, start of to + 1 day)`, both dates in the host zone. The
 * occurrences come from core's `occurrences`, which steps a series exactly as
 * the dispatcher does; nothing here computes a recurrence.
 */
export function calendarRoutes(app: Hono, ctx: Ctx): void {
  route(app, '/v1/calendar', {
    GET: (c) => {
      const zone = localTzName();
      const fromDate = c.req.query('from');
      const toDate = c.req.query('to');
      const from = startOfDay('from', fromDate, zone);
      const last = startOfDay('to', toDate, zone);
      if (last < from) throw new HttpError(400, 'bad_request', 'to must not be before from');
      const days = Math.round(last.diff(from, 'days').days) + 1;
      if (days > CALENDAR_MAX_DAYS) {
        throw new HttpError(
          400,
          'bad_request',
          `range is at most ${CALENDAR_MAX_DAYS} days (asked for ${days})`,
        );
      }
      const to = last.plus({ days: 1 }).startOf('day');

      const now = ctx.clock();
      const found = ctx.jobs.list().flatMap((job) => {
        try {
          return occurrences(job, from, to, now);
        } catch (e) {
          // One job whose zone or due will not resolve must not blank the calendar.
          ctx.log(`calendar: skipping ${job.id}: ${(e as Error).message}`);
          return [];
        }
      });
      found.sort((a, b) => a.at.toMillis() - b.at.toMillis());

      const runs = ctx.runs.list({
        since: isoSeconds(from),
        until: isoSeconds(to),
        limit: CALENDAR_MAX_RUNS,
      });
      const body: CalendarResponse = {
        from: fromDate as string,
        to: toDate as string,
        occurrences: found.map((o) => ({ job_id: o.job_id, at: isoSeconds(o.at), kind: o.kind })),
        runs: runs.map(serializeRun),
      };
      return c.json(body);
    },
  });
}
