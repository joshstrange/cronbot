import type { Job, RunState } from '@cronbot/protocol';
import { defineStore } from 'pinia';
import type { InjectionKey } from 'vue';
import { api } from '../api';
import { dayGroup, type DayGroup } from '../format';

export type JobGroup = DayGroup | 'Not scheduled';

/** In display order. */
export const JOB_GROUPS: readonly JobGroup[] = [
  'Today',
  'Tomorrow',
  'This week',
  'Later',
  'Not scheduled',
];

/** How many recent runs Upcoming reads to find each job's last outcome. */
const RECENT_RUNS = 200;

/**
 * Upcoming provides its polling `refresh` under this key, so the job detail in its right pane can
 * update the list after an action. Elsewhere (under Activity) nothing is provided.
 */
export const REFRESH_JOBS: InjectionKey<() => Promise<void>> = Symbol('refresh-jobs');

export const useJobsStore = defineStore('jobs', {
  state: () => ({
    jobs: [] as Job[],
    /** The server's clock at the last load. */
    now: null as string | null,
    /** The newest run's state per job id, from the most recent runs. */
    lastOutcome: {} as Record<string, RunState>,
    /** Whether that newest run was imported from claude-reminders, per job id. */
    lastLegacy: {} as Record<string, boolean>,
  }),
  getters: {
    byId(state): (id: string) => Job | undefined {
      return (id) => state.jobs.find((j) => j.id === id);
    },
  },
  actions: {
    async load(): Promise<void> {
      const [list, page] = await Promise.all([
        api.listJobs({ all: true }),
        api.runsPage({ limit: RECENT_RUNS }),
      ]);
      // Runs come newest first: the first one seen for a job is its last outcome.
      const last: Record<string, RunState> = {};
      const legacy: Record<string, boolean> = {};
      for (const run of page.runs) {
        if (run.job_id in last) continue;
        last[run.job_id] = run.state;
        legacy[run.job_id] = run.legacy;
      }
      this.jobs = list.jobs;
      this.now = list.now;
      this.lastOutcome = last;
      this.lastLegacy = legacy;
    },

    /**
     * Pending jobs by their next fire, in the browser's days relative to `nowIso` (overdue counts
     * as Today), soonest first. Jobs that will not fire on their own go to Not scheduled.
     */
    groups(nowIso: string): Record<JobGroup, Job[]> {
      const out: Record<JobGroup, Job[]> = {
        Today: [],
        Tomorrow: [],
        'This week': [],
        Later: [],
        'Not scheduled': [],
      };
      const scheduled = this.jobs
        .filter((j) => j.status === 'pending' && j.derived.next_fire_instant)
        .sort((a, b) => fireMs(a) - fireMs(b));
      for (const job of scheduled) {
        out[dayGroup(job.derived.next_fire_instant as string, nowIso)].push(job);
      }
      // awaiting_approval, done and failed; also a pending job whose due could not be resolved.
      out['Not scheduled'] = this.jobs.filter(
        (j) => j.status !== 'pending' || !j.derived.next_fire_instant,
      );
      return out;
    },
  },
});

function fireMs(job: Job): number {
  return job.derived.next_fire_epoch_ms ?? Date.parse(job.derived.next_fire_instant as string);
}
