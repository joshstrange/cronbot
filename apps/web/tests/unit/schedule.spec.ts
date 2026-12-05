import type { Job } from '@cronbot/protocol';
import { describe, expect, it } from 'vitest';
import { dayWord } from '../../src/format';
import { scheduleSentence } from '../../src/schedule';

/** Sun Nov 15 2026, 10:00 in the browser's zone. */
const NOW = new Date(2026, 10, 15, 10, 0).toISOString();
/** An instant `days` browser-local days after NOW's day, at `hour`:`minute`. */
const at = (days: number, hour: number, minute = 0) =>
  new Date(2026, 10, 15 + days, hour, minute).toISOString();

function job(over: Partial<Job> = {}, next: string | null = at(0, 19, 30)): Job {
  return {
    id: 'j1',
    text: 'check the deploy',
    context: null,
    label: 'deploy check',
    due: '2026-11-15T19:30:00',
    tz: 'UTC',
    every: null,
    until: null,
    cwd: '/tmp/project',
    workspace: 'Cronbot',
    status: 'pending',
    origin: { tool: 'cli' },
    created_at: '2026-11-01T00:00:00.000Z',
    claim: null,
    deferrals: 0,
    agent: null,
    permission_mode: null,
    retry_due: null,
    deleted_at: null,
    kind: 'check',
    derived: {
      ...(next
        ? {
            due_instant: next,
            next_fire_instant: next,
            next_fire_epoch_ms: Date.parse(next),
          }
        : {}),
      cwd_exists: true,
      cwd_trusted: true,
    },
    ...over,
  };
}

describe('scheduleSentence', () => {
  it('a daily job says when it repeats and when it runs next', () => {
    const s = scheduleSentence(job({ every: '1d' }), NOW);
    expect(s.startsWith('Runs every day at')).toBe(true);
    expect(s).toContain('Next run');
    expect(s).toBe('Runs every day at 7:30pm. Next run today at 7:30pm.');
  });

  it('names the next run’s day when it is not today', () => {
    expect(scheduleSentence(job({ every: '1d' }, at(1, 9)), NOW)).toBe(
      'Runs every day at 9:00am. Next run tomorrow at 9:00am.',
    );
    expect(scheduleSentence(job({ every: '1w' }, at(3, 9)), NOW)).toBe(
      'Runs every week at 9:00am. Next run Wed Nov 18 at 9:00am.',
    );
  });

  it('a job repeating more than daily has no time of day', () => {
    expect(scheduleSentence(job({ every: '2h' }), NOW)).toBe(
      'Runs every 2 hours. Next run today at 7:30pm.',
    );
  });

  it('says when a repeating job stops', () => {
    expect(scheduleSentence(job({ every: '1d', until: '2026-12-01T00:00:00' }), NOW)).toBe(
      'Runs every day at 7:30pm until Tue Dec 1. Next run today at 7:30pm.',
    );
  });

  it('a pending one-off runs once', () => {
    const s = scheduleSentence(job(), NOW);
    expect(s.startsWith('Runs once,')).toBe(true);
    expect(s).toBe('Runs once, today at 7:30pm.');
    expect(scheduleSentence(job({}, at(8, 8, 15)), NOW)).toBe('Runs once, Mon Nov 23 at 8:15am.');
  });

  it('a done job will not run again', () => {
    expect(scheduleSentence(job({ status: 'done' }, null), NOW)).toBe("Done. It won't run again.");
    expect(scheduleSentence(job({ status: 'done', every: '1d' }), NOW)).toBe(
      "Done. It won't run again.",
    );
  });

  it('a failed or unapproved job says why it is not running', () => {
    expect(scheduleSentence(job({ status: 'failed' }, null), NOW)).toBe(
      "Failed. It won't run again.",
    );
    expect(scheduleSentence(job({ status: 'awaiting_approval' }), NOW)).toBe(
      'Waiting for approval before it runs.',
    );
  });

  it('a pending job whose time could not be worked out says so', () => {
    const j = job({}, null);
    j.derived.error = 'unknown time zone Mars/Base';
    expect(scheduleSentence(j, NOW)).toBe(
      "Can't work out when it runs next: unknown time zone Mars/Base.",
    );
  });

  it('uses the same day words as format.ts', () => {
    const when = (days: number) => at(days, 19, 30);
    for (const days of [0, 1, 8]) {
      const sentence = scheduleSentence(job({}, when(days)), NOW);
      expect(sentence).toContain(`${dayWord(when(days), NOW)} at 7:30pm`);
    }
  });
});
