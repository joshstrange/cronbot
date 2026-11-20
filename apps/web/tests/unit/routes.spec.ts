import { describe, expect, it } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import routes from '../../src/router/routes';

const router = createRouter({ history: createMemoryHistory(), routes });
const names = (path: string) => router.resolve(path).matched.map((r) => r.name);

describe('routes', () => {
  it('map each screen to its page', () => {
    expect(router.resolve('/').name).toBe('upcoming');
    expect(router.resolve('/jobs/new').name).toBe('job-new');
    expect(router.resolve('/jobs/abc/edit').name).toBe('job-edit');
    expect(router.resolve('/calendar').name).toBe('calendar');
    expect(router.resolve('/activity').name).toBe('activity');
    expect(router.resolve('/settings').name).toBe('settings');
    expect(router.resolve('/signed-out').name).toBe('signed-out');
  });

  it('nest a job under Upcoming and Activity for the master-detail layout', () => {
    expect(names('/jobs/abc')).toEqual(['layout', 'upcoming', 'job']);
    expect(router.resolve('/jobs/abc').params).toEqual({ id: 'abc' });
    expect(names('/activity/jobs/abc')).toEqual(['layout', 'activity', 'activity-job']);
  });

  it('opens a job from the Calendar as its own route, not nested', () => {
    expect(router.resolve('/calendar/jobs/abc').name).toBe('calendar-job');
    expect(router.resolve('/calendar/jobs/abc').params).toEqual({ id: 'abc' });
    expect(names('/calendar/jobs/abc')).toEqual(['layout', 'calendar-job']);
  });

  it("opens a run's conversation as its own route", () => {
    expect(router.resolve('/runs/r1/conversation').name).toBe('run-conversation');
    expect(router.resolve('/runs/r1/conversation').params).toEqual({ id: 'r1' });
    expect(names('/runs/r1/conversation')).toEqual(['layout', 'run-conversation']);
  });

  it('keep the sign-in page outside the main layout', () => {
    expect(names('/signed-out')).toEqual(['signed-out']);
  });
});
