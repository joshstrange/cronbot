import { api } from '../api';
import type { CalendarResponse, RunState } from '@cronbot/protocol';
import { defineStore } from 'pinia';

export interface Entry {
  at: string;
  job_id: string;
  kind: 'repeat' | 'once' | 'retry' | 'run';
  state?: RunState;
}

export interface VisibleMonth {
  year: number;
  /** 1 to 12. */
  month: number;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Browser-local `YYYY-MM-DD` of a Date. */
export function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The visible grid: the Monday on or before the 1st to the Sunday on or after the last day. */
export function gridRange(m: VisibleMonth): { from: string; to: string } {
  const first = new Date(m.year, m.month - 1, 1);
  const last = new Date(m.year, m.month, 0);
  const from = new Date(first);
  from.setDate(first.getDate() - ((first.getDay() + 6) % 7));
  const to = new Date(last);
  to.setDate(last.getDate() + ((7 - last.getDay()) % 7));
  return { from: localDayKey(from), to: localDayKey(to) };
}

/** The month the browser's clock is in. */
export function currentMonth(): VisibleMonth {
  const t = new Date();
  return { year: t.getFullYear(), month: t.getMonth() + 1 };
}

/** The range of the newest `load`, so an older response never lands. */
let latest: string | null = null;

export const useCalendarStore = defineStore('calendar', {
  state: () => ({
    data: null as CalendarResponse | null,
    labels: {} as Record<string, string>,
    /** The range `data` covers: a different range clears it, a poll of the same one keeps it. */
    range: null as string | null,
    /** The month and day on screen, kept so Back from a job returns to them. */
    month: currentMonth(),
    selected: localDayKey(new Date()) as string | null,
  }),
  getters: {
    byDay(): Map<string, Entry[]> {
      const days = new Map<string, Entry[]>();
      const add = (e: Entry) => {
        const key = localDayKey(new Date(e.at));
        const list = days.get(key);
        if (list) list.push(e);
        else days.set(key, [e]);
      };
      for (const r of this.data?.runs ?? []) {
        add({ at: r.started_at, job_id: r.job_id, kind: 'run', state: r.state });
      }
      for (const o of this.data?.occurrences ?? [])
        add({ at: o.at, job_id: o.job_id, kind: o.kind });
      for (const list of days.values()) list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      return days;
    },
  },
  actions: {
    async load(month: VisibleMonth): Promise<void> {
      const { from, to } = gridRange(month);
      const range = `${from}/${to}`;
      latest = range;
      if (this.range !== range) {
        // Another month: never show the old month's entries on the new grid.
        this.data = null;
        this.range = range;
      }
      const [data, jobs] = await Promise.all([
        api.calendar(from, to),
        api.listJobs({ all: true }).catch(() => null),
      ]);
      if (latest !== range) return; // a newer month was asked for meanwhile
      this.data = data;
      if (jobs) this.labels = Object.fromEntries(jobs.jobs.map((j) => [j.id, j.label]));
    },
    label(jobId: string): string {
      return this.labels[jobId] ?? jobId;
    },
  },
});
