import { afterAll } from 'vitest';

// Taken now, before a spec can install fake timers.
const realSetTimeout = globalThis.setTimeout;

// Quasar measures the window 16 ms after a resize. Let a pending one run while jsdom
// is still up; after teardown it throws "window is not defined" and fails the run.
afterAll(() => new Promise<void>((done) => realSetTimeout(done, 50)));
