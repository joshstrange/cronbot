import { describe, expect, it } from 'vitest';
import { activeDestination, DESTINATIONS } from '../../src/nav';

describe('activeDestination', () => {
  it.each([
    ['upcoming', 'upcoming'],
    ['job', 'upcoming'],
    ['activity', 'activity'],
    ['activity-job', 'activity'],
    ['calendar', 'calendar'],
    ['calendar-job', 'calendar'],
    ['settings', 'settings'],
  ])('%s belongs to %s', (route, want) => {
    expect(activeDestination(route)).toBe(want);
  });

  it.each(['job-new', 'job-edit', 'signed-out', 'layout', 'toString', undefined, null])(
    '%s belongs to none',
    (route) => {
      expect(activeDestination(route)).toBeNull();
    },
  );

  it('treats a symbol route name as none', () => {
    expect(activeDestination(Symbol('upcoming'))).toBeNull();
  });
});

describe('DESTINATIONS', () => {
  it('lists Upcoming, Activity, Calendar and Settings in that order', () => {
    expect(DESTINATIONS.map((d) => d.label)).toEqual([
      'Upcoming',
      'Activity',
      'Calendar',
      'Settings',
    ]);
    expect(DESTINATIONS.map((d) => d.name)).toEqual([
      'upcoming',
      'activity',
      'calendar',
      'settings',
    ]);
  });
});
