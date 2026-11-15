import type { Job, Run } from '@cronbot/protocol';
import { defineStore } from 'pinia';
import { api } from '../api';

const PAGE = 50;

export const useActivityStore = defineStore('activity', {
  state: () => ({
    waiting: [] as Run[],
    feed: [] as Run[],
    /** Cursor for the next older page; null on the last page. */
    nextBefore: null as string | null,
    jobs: [] as Job[],
    /** The server's clock, for `formatWhen`. */
    now: new Date().toISOString(),
    /** Feed filters; `states` is sent comma-separated. */
    states: [] as string[],
    job: null as string | null,
    /** Filters the current `feed` was loaded under; a change resets paging. */
    feedKey: '',
    /** Size of the head page, so a poll can tell it from the older pages after it. */
    headCount: 0,
  }),
  getters: {
    running: (s): Run[] => s.feed.filter((r) => r.state === 'running'),
    jobLabel:
      (s) =>
      (id: string): string =>
        s.jobs.find((j) => j.id === id)?.label ?? id,
  },
  actions: {
    async loadWaiting(): Promise<void> {
      this.waiting = (await api.runsPage({ waiting: true })).runs;
    },
    /** Without `before` the feed is replaced; with it the older page is appended. */
    async loadFeed(q: { state?: string; job?: string; before?: string } = {}): Promise<void> {
      const res = await api.runsPage({
        ...(q.state ? { state: q.state } : {}),
        ...(q.job ? { job: q.job } : {}),
        ...(q.before ? { before: q.before } : {}),
        limit: PAGE,
      });
      const key = JSON.stringify([q.state ?? null, q.job ?? null]);
      if (q.before) {
        this.feed = [...this.feed, ...res.runs];
        this.nextBefore = res.next_before ?? null;
      } else if (key === this.feedKey && this.feed.length > this.headCount) {
        // A poll under unchanged filters refreshes the head only; the older
        // pages loaded by Load more (and their cursor) stay.
        const ids = new Set(res.runs.map((r) => r.id));
        this.feed = [...res.runs, ...this.feed.slice(this.headCount).filter((r) => !ids.has(r.id))];
        this.headCount = res.runs.length;
      } else {
        this.feed = res.runs;
        this.headCount = res.runs.length;
        this.nextBefore = res.next_before ?? null;
      }
      this.feedKey = key;
    },
    async loadJobs(): Promise<void> {
      const res = await api.listJobs({ all: true });
      this.jobs = res.jobs;
      this.now = res.now;
    },
    /** One poll: waiting, the feed under the current filters, and job labels. */
    async load(): Promise<void> {
      await Promise.all([this.loadWaiting(), this.loadFeed(this.filterQuery()), this.loadJobs()]);
    },
    filterQuery(): { state?: string; job?: string } {
      return {
        ...(this.states.length ? { state: this.states.join(',') } : {}),
        ...(this.job ? { job: this.job } : {}),
      };
    },
    async loadMore(): Promise<void> {
      if (this.nextBefore) await this.loadFeed({ ...this.filterQuery(), before: this.nextBefore });
    },
    /** The run leaves Waiting at once; a failed request puts it back and rethrows. */
    async dismiss(id: string): Promise<void> {
      const before = this.waiting;
      this.waiting = before.filter((r) => r.id !== id);
      try {
        await api.dismissRun(id);
      } catch (e) {
        this.waiting = before;
        throw e;
      }
    },
  },
});
