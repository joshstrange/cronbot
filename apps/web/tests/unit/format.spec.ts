import { describe, expect, it } from 'vitest';
import {
  agentName,
  dayGroup,
  dayWord,
  everyText,
  formatDay,
  formatTime,
  formatWhen,
} from '../../src/format';

/** An instant built from browser-local wall-clock parts, so the tests hold in any zone. */
const local = (y: number, mo: number, d: number, h: number, mi = 0) =>
  new Date(y, mo - 1, d, h, mi).toISOString();

// Sunday 15 November 2026, 10:00 local.
const NOW = local(2026, 11, 15, 10);

describe('format', () => {
  it('formatTime gives a short 12-hour time', () => {
    expect(formatTime(local(2026, 11, 15, 19, 30))).toBe('7:30pm');
    expect(formatTime(local(2026, 11, 15, 9, 5))).toBe('9:05am');
    expect(formatTime(local(2026, 11, 15, 0, 0))).toBe('12:00am');
    expect(formatTime(local(2026, 11, 15, 12, 0))).toBe('12:00pm');
  });

  it('formatDay gives weekday, month and day', () => {
    expect(formatDay(local(2026, 11, 15, 19, 30))).toBe('Sun Nov 15');
  });

  it("dayGroup puts tomorrow's instant in Tomorrow", () => {
    expect(dayGroup(local(2026, 11, 16, 0, 0), NOW)).toBe('Tomorrow');
    expect(dayGroup(local(2026, 11, 16, 23, 59), NOW)).toBe('Tomorrow');
  });

  it('dayGroup puts today, this week and later instants in their groups', () => {
    expect(dayGroup(local(2026, 11, 15, 23, 59), NOW)).toBe('Today');
    // An overdue instant is still today's business.
    expect(dayGroup(local(2026, 11, 14, 8), NOW)).toBe('Today');
    expect(dayGroup(local(2026, 11, 17, 9), NOW)).toBe('This week');
    expect(dayGroup(local(2026, 11, 21, 9), NOW)).toBe('This week');
    expect(dayGroup(local(2026, 11, 22, 9), NOW)).toBe('Later');
  });

  it('everyText maps 1d, 1w, 2h and 1mo', () => {
    expect(everyText('1d')).toBe('every day');
    expect(everyText('1w')).toBe('every week');
    expect(everyText('2h')).toBe('every 2 hours');
    expect(everyText('1mo')).toBe('every month');
    expect(everyText('30m')).toBe('every 30 minutes');
    expect(everyText('1y')).toBe('every year');
  });

  it('formatWhen says today and tomorrow', () => {
    expect(formatWhen(local(2026, 11, 15, 19, 30), NOW)).toBe('today 7:30pm');
    expect(formatWhen(local(2026, 11, 16, 9, 0), NOW)).toBe('tomorrow 9:00am');
    expect(formatWhen(local(2026, 11, 23, 8, 0), NOW)).toBe('Mon Nov 23 8:00am');
  });

  it('dayWord gives today, tomorrow or the dated day', () => {
    expect(dayWord(local(2026, 11, 15, 19, 30), NOW)).toBe('today');
    expect(dayWord(local(2026, 11, 16, 9, 0), NOW)).toBe('tomorrow');
    expect(dayWord(local(2026, 11, 23, 8, 0), NOW)).toBe('Mon Nov 23');
  });

  it('agentName gives the display names and passes others through', () => {
    expect(agentName('claude')).toBe('Claude Code');
    expect(agentName('codex')).toBe('Codex');
    expect(agentName('other')).toBe('other');
  });
});
