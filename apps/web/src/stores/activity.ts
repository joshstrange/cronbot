import type { Job, Run } from '@cronbot/protocol';
import { defineStore } from 'pinia';
import { api } from '../api';

const PAGE = 50;
/** The server's largest page: a poll never refetches more than this. */
const MAX_PAGE = 200;

/**
 * Feed fetches (a poll's refetch and "Load more") run one after another, so a poll never lands
 * between a page request and its append. Not reactive: it is plumbing, not state.
 */
let feedQueue: Promise<unknown> = Promise.resolve();
function inFeedOrder<T>(task: () => Promise<T>): Promise<T> {
  const next = feedQueue.then(task, task);
  feedQueue = next.catch(() => undefined);
  return next;
}

export const useActivityStore = defineStore('activity', {
  state: () => ({
    waiting: [] as Run[],
    /** Runs in progress now, whatever the feed's filters say. */
    running: [] as Run[],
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
    /** Runs dismissed here: a poll that was in flight must not bring them back. */
    dismissed: [] as string[],
  }),
  getters: {
    jobLabel:
      (s) =>
      (id: string): string =>
        s.jobs.find((j) => j.id === id)?.label ?? id,
  },
  actions: {
    async loadWaiting(): Promise<void> {
      const runs = (await api.runsPage({ waiting: true })).runs;
      this.waiting = runs.filter((r) => !this.dismissed.includes(r.id));
    },
    async loadRunning(): Promise<void> {
      this.running = (await api.runsPage({ state: 'running' })).runs;
    },
    /**
     * Replaces the feed with one page as long as everything loaded so far (at least one page, at
     * most the server's largest), so a poll leaves no gap, duplicate or stale tail. Changed
     * filters start over from one page.
     */
    loadFeed(q: { state?: string; job?: string } = {}): Promise<void> {
      return inFeedOrder(async () => {
        const key = JSON.stringify([q.state ?? null, q.job ?? null]);
        const limit =
          key === this.feedKey ? Math.min(MAX_PAGE, Math.max(PAGE, this.feed.length)) : PAGE;
        const res = await api.runsPage({
          ...(q.state ? { state: q.state } : {}),
          ...(q.job ? { job: q.job } : {}),
          limit,
        });
        this.feed = res.runs;
        this.nextBefore = res.next_before ?? null;
        this.feedKey = key;
      });
    },
    async loadJobs(): Promise<void> {
      const res = await api.listJobs({ all: true });
      this.jobs = res.jobs;
      this.now = res.now;
    },
    /** One poll: waiting, running, the feed under the current filters, and job labels. */
    async load(): Promise<void> {
      await Promise.all([
        this.loadWaiting(),
        this.loadRunning(),
        this.loadFeed(this.filterQuery()),
        this.loadJobs(),
      ]);
    },
    filterQuery(): { state?: string; job?: string } {
      return {
        ...(this.states.length ? { state: this.states.join(',') } : {}),
        ...(this.job ? { job: this.job } : {}),
      };
    },
    /** Waits for any poll or page already loading, then continues from the cursor it left. */
    loadMore(): Promise<void> {
      return inFeedOrder(async () => {
        if (!this.nextBefore) return;
        const q = { ...this.filterQuery(), before: this.nextBefore };
        const key = JSON.stringify([q.state ?? null, q.job ?? null]);
        if (key !== this.feedKey) return;
        const res = await api.runsPage({ ...q, limit: PAGE });
        if (key !== this.feedKey) return;
        const have = new Set(this.feed.map((r) => r.id));
        this.feed = [...this.feed, ...res.runs.filter((r) => !have.has(r.id))];
        this.nextBefore = res.next_before ?? null;
      });
    },
    /** The run leaves Waiting at once; a failed request puts back just that run and rethrows. */
    async dismiss(id: string): Promise<void> {
      const index = this.waiting.findIndex((r) => r.id === id);
      const run = this.waiting[index];
      this.dismissed.push(id);
      this.waiting = this.waiting.filter((r) => r.id !== id);
      try {
        await api.dismissRun(id);
      } catch (e) {
        this.dismissed = this.dismissed.filter((d) => d !== id);
        if (run && !this.waiting.some((r) => r.id === id)) {
          const at = Math.min(index, this.waiting.length);
          this.waiting = [...this.waiting.slice(0, at), run, ...this.waiting.slice(at)];
        }
        throw e;
      }
    },
  },
});
