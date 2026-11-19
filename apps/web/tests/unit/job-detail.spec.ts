import { ApiError } from '@cronbot/client';
import type { Job, Run, RunSummary } from '@cronbot/protocol';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { Notify, Quasar, Screen } from 'quasar';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createApp, markRaw } from 'vue';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import App from '../../src/App.vue';
import routes from '../../src/router/routes';

const api = vi.hoisted(() => ({
  listJobs: vi.fn(),
  runsPage: vi.fn(),
  options: vi.fn(),
  getJob: vi.fn(),
  jobRunsSummary: vi.fn(),
  getRunDetail: vi.fn(),
  fire: vi.fn(),
  snoozeNext: vi.fn(),
  done: vi.fn(),
  removeJob: vi.fn(),
  doctor: vi.fn(),
}));
vi.mock('../../src/api', () => ({ api }));

const NEXT = '2026-11-16T14:00:00.000Z';
/** A zone that is not the browser's, whatever zone the tests run in. */
const OTHER_TZ =
  Intl.DateTimeFormat().resolvedOptions().timeZone === 'Pacific/Chatham'
    ? 'Asia/Kathmandu'
    : 'Pacific/Chatham';

function job(over: Partial<Job> = {}): Job {
  return {
    id: 'j1',
    text: 'check the deploy',
    context: null,
    label: 'deploy check',
    due: '2026-11-16T09:00:00',
    tz: OTHER_TZ,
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
    derived: {
      next_fire_instant: NEXT,
      next_fire_epoch_ms: Date.parse(NEXT),
      cwd_exists: true,
      cwd_trusted: true,
    },
    ...over,
  };
}

function run(id: string, state: Run['state'], over: Partial<Run> = {}): Run {
  return {
    id,
    job_id: 'j1',
    agent: 'claude',
    occurrence: '2026-11-14T09:00:00',
    started_at: '2026-11-14T14:00:00.000Z',
    ended_at: '2026-11-14T14:05:00.000Z',
    state,
    promoted_at: null,
    reason: `reason ${id}`,
    summary: null,
    snooze_until: null,
    session_id: null,
    terminal: null,
    agent_name: null,
    tab_label: null,
    brief_path: null,
    legacy: false,
    acknowledged_at: null,
    tab_closed_at: null,
    waiting: false,
    ...over,
  };
}

let notify: MockInstance<(typeof Notify)['create']>;
let router: Router;
const realWidth = window.innerWidth;

function setup(opts: { job?: Job; runs?: Run[]; summary?: RunSummary; nextBefore?: string } = {}) {
  const j = opts.job ?? job();
  api.getJob.mockResolvedValue({ job: j, warnings: [] });
  api.listJobs.mockResolvedValue({ jobs: [j], now: new Date().toISOString(), warnings: [] });
  api.runsPage.mockImplementation((q: { job?: string; before?: string }) =>
    Promise.resolve(
      q.job && !q.before
        ? { runs: opts.runs ?? [], next_before: opts.nextBefore ?? null }
        : { runs: [], next_before: null },
    ),
  );
  api.jobRunsSummary.mockResolvedValue(opts.summary ?? { counts: {}, last: [] });
  api.options.mockResolvedValue({
    defaults: { agent: 'claude' },
    default_permission_mode: { claude: 'auto', codex: 'read-only' },
  });
}

/** Width comes from Quasar's Screen, set explicitly: jsdom's default width is neither. */
function setScreen(wide: boolean): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: wide ? 1280 : 390 });
  Screen.gt.sm = wide;
  Screen.lt.md = !wide;
}

async function mountJob(opts: { path?: string; wide?: boolean } = {}): Promise<VueWrapper> {
  setScreen(opts.wide ?? false);
  router = createRouter({ history: createMemoryHistory(), routes });
  const pinia = createPinia();
  pinia.use(() => ({ router: markRaw(router) }));
  await router.push(opts.path ?? '/jobs/j1');
  const w = mount(App, {
    // Notify was installed in beforeEach; installing it again would replace the spy.
    global: { plugins: [Quasar, pinia, router] },
    attachTo: document.body,
  });
  setScreen(opts.wide ?? false);
  await vi.waitFor(() => expect(w.find('.run-now').exists()).toBe(true));
  await flushPromises();
  return w;
}

/** Like `mountJob`, for a job whose detail is gone: its list copy is cached but there is no Run now. */
async function mountJob404(): Promise<VueWrapper> {
  setScreen(false);
  router = createRouter({ history: createMemoryHistory(), routes });
  const pinia = createPinia();
  pinia.use(() => ({ router: markRaw(router) }));
  await router.push('/jobs/j1');
  const w = mount(App, {
    global: { plugins: [Quasar, pinia, router] },
    attachTo: document.body,
  });
  await vi.waitFor(() => expect(w.text()).toContain('This job no longer exists.'));
  await flushPromises();
  return w;
}

/** Quasar teleports dialogs and menus to the body. */
function bodyEl(selector: string): HTMLElement | null {
  return document.body.querySelector<HTMLElement>(selector);
}

async function clickBody(selector: string): Promise<void> {
  await vi.waitFor(() => expect(bodyEl(selector)).not.toBeNull());
  bodyEl(selector)!.click();
  await flushPromises();
}

async function menuItem(w: VueWrapper, selector: string): Promise<void> {
  await w.find('.more').trigger('click');
  await clickBody(selector);
}

const messages = () => notify.mock.calls.map((c) => (c[0] as { message?: string }).message);

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // Notify.create exists once the plugin is installed, as in the app.
  createApp({}).use(Quasar, { plugins: { Notify } });
  notify = vi.spyOn(Notify, 'create').mockImplementation(() => () => undefined);
  api.fire.mockResolvedValue({ accepted: true, id: 'j1', warnings: [] });
  api.snoozeNext.mockResolvedValue({ job: job(), warnings: [] });
  api.done.mockResolvedValue({ job: job({ status: 'done' }), warnings: [] });
  api.removeJob.mockResolvedValue({ removed: 'j1', label: 'deploy check', warnings: [] });
  // The shell's daemon check: never answers here.
  api.doctor.mockReturnValue(new Promise(() => undefined));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: realWidth });
  Screen.gt.sm = true;
  Screen.lt.md = false;
  document.body.innerHTML = '';
});

describe('Job detail', () => {
  it('shows the details as a definition list', async () => {
    setup({ job: job({ every: '1d', agent: 'codex', origin: { tool: 'mcp' } }) });
    const w = await mountJob();
    expect(w.find('.job-page .page-header').text()).toContain('deploy check');
    expect(w.find('.job-text').text()).toBe('check the deploy');
    const details = w.find('dl.job-details');
    expect(details.exists()).toBe(true);
    expect(details.find('[data-meta="Agent"]').text()).toContain('Codex');
    expect(details.find('[data-meta="Permission mode"]').text()).toContain('read-only');
    expect(details.find('[data-meta="Folder"]').text()).toContain('/tmp/project');
    expect(details.find('[data-meta="Workspace"]').text()).toContain('Cronbot');
    expect(details.find('[data-meta="Time zone"]').text()).toContain(OTHER_TZ);
    expect(details.find('[data-meta="Created"]').text()).toContain('mcp');
    expect(w.find('.job-page').text()).not.toContain('·');
    w.unmount();
  });

  it('says the schedule in one sentence', async () => {
    setup({ job: job({ every: '1d' }) });
    const w = await mountJob();
    const s = w.find('[data-test="schedule"]').text();
    expect(s.startsWith('Runs every day at')).toBe(true);
    expect(s).toContain('Next run');
    w.unmount();

    setup({ job: job({ status: 'done' }) });
    const done = await mountJob();
    expect(done.find('[data-test="schedule"]').text()).toBe("Done. It won't run again.");
    done.unmount();
  });

  it('shortens the folder from the left and keeps the full path in a tooltip', async () => {
    const long = '/home/someone/projects/a-rather-long-folder-name/and/deeper/still/project';
    setup({ job: job({ cwd: long, derived: { ...job().derived, cwd_trusted: false } }) });
    const w = await mountJob();
    const folder = w.find('[data-meta="Folder"]');
    expect(folder.find('.folder-path').attributes('dir')).toBe('rtl');
    expect(folder.find('.folder-path').text()).toBe(long);
    expect(folder.text()).toContain('Not trusted');
    await folder.find('.folder-path').trigger('pointerenter');
    await vi.waitFor(() => expect(bodyEl('.q-tooltip')?.textContent).toContain(long));
    w.unmount();
  });

  it('closes to Upcoming on a phone with a back arrow, and with a close button beside the list', async () => {
    setup();
    const phone = await mountJob();
    expect(phone.find('.job-page .page-header [aria-label="Back"]').attributes('href')).toBe('/');
    expect(phone.find('.job-page .page-header [aria-label="Close"]').exists()).toBe(false);
    phone.unmount();

    setup();
    const wide = await mountJob({ wide: true });
    expect(wide.find('.job-page .page-header [aria-label="Close"]').attributes('href')).toBe('/');
    expect(wide.find('.job-page .page-header [aria-label="Back"]').exists()).toBe(false);
    wide.unmount();
  });

  it('under Activity, goes back to Activity', async () => {
    setup();
    const w = await mountJob({ path: '/activity/jobs/j1' });
    const back = w.find('.job-page .page-header [aria-label="Back"]');
    expect(back.attributes('href')).toBe('/activity');
    await back.trigger('click');
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('activity'));
    w.unmount();
  });

  it('opened from the Calendar, goes back to the Calendar', async () => {
    setup();
    const w = await mountJob({ path: '/calendar/jobs/j1' });
    const back = w.find('.job-page .page-header [aria-label="Back"]');
    expect(back.attributes('href')).toBe('/calendar');
    await back.trigger('click');
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('calendar'));
    w.unmount();
  });

  it('opened from the Calendar on a wide screen, shows Back, not Close', async () => {
    setup();
    const w = await mountJob({ path: '/calendar/jobs/j1', wide: true });
    expect(w.find('.job-page .page-header [aria-label="Back"]').attributes('href')).toBe(
      '/calendar',
    );
    expect(w.find('.job-page .page-header [aria-label="Close"]').exists()).toBe(false);
    w.unmount();
  });

  it('Edit from the Calendar carries the origin to the form', async () => {
    setup();
    const w = await mountJob({ path: '/calendar/jobs/j1' });
    expect(w.find('.edit').attributes('href')).toBe('/jobs/j1/edit?from=calendar-job');
    w.unmount();
  });

  it('Delete is marked as dangerous', async () => {
    setup();
    const w = await mountJob();
    await w.find('.more').trigger('click');
    await vi.waitFor(() => expect(bodyEl('.delete')).not.toBeNull());
    expect(bodyEl('.delete')?.classList.contains('is-danger')).toBe(true);
    expect(bodyEl('.run-quietly')?.classList.contains('is-danger')).toBe(false);
    w.unmount();
  });

  it('Run now on a one-off confirms and sends consume true', async () => {
    setup();
    const w = await mountJob();
    await w.find('.run-now').trigger('click');
    await vi.waitFor(() =>
      expect(bodyEl('.confirm-dialog')?.textContent).toContain('This replaces the scheduled run.'),
    );
    expect(api.fire).not.toHaveBeenCalled();
    await clickBody('.confirm-ok');
    await vi.waitFor(() => expect(api.fire).toHaveBeenCalledWith('j1', { consume: true }));
    // The job and the list reload after the action.
    await vi.waitFor(() => expect(api.getJob.mock.calls.length).toBeGreaterThanOrEqual(2));
    w.unmount();
  });

  it('cancelling the Run now confirm sends nothing', async () => {
    setup();
    const w = await mountJob();
    await w.find('.run-now').trigger('click');
    await clickBody('.confirm-cancel');
    expect(api.fire).not.toHaveBeenCalled();
    w.unmount();
  });

  it('Run now on a repeating job sends consume false without a confirm', async () => {
    setup({ job: job({ every: '1d' }) });
    const w = await mountJob();
    await w.find('.run-now').trigger('click');
    await vi.waitFor(() => expect(api.fire).toHaveBeenCalledWith('j1', { consume: false }));
    expect(bodyEl('.confirm-dialog')).toBeNull();
    w.unmount();
  });

  it('Run quietly sends quiet true, consume false', async () => {
    setup();
    const w = await mountJob();
    await menuItem(w, '.run-quietly');
    await vi.waitFor(() =>
      expect(api.fire).toHaveBeenCalledWith('j1', { quiet: true, consume: false }),
    );
    expect(bodyEl('.confirm-dialog')).toBeNull();
    w.unmount();
  });

  it('a 409 from fire shows Already running', async () => {
    setup();
    api.fire.mockRejectedValue(new ApiError(409, 'claimed', 'j1 is being dispatched right now'));
    const w = await mountJob();
    await w.find('.run-now').trigger('click');
    await clickBody('.confirm-ok');
    await vi.waitFor(() => expect(messages()).toContain('Already running'));
    expect(router.currentRoute.value.path).toBe('/jobs/j1');
    expect(w.find('.run-now').exists()).toBe(true);
    w.unmount();
  });

  it('snooze tomorrow 9am calls snoozeNext with the preset', async () => {
    setup();
    const w = await mountJob();
    await w.find('.snooze').trigger('click');
    await clickBody('[data-preset="tomorrow-9am"]');
    await vi.waitFor(() =>
      expect(api.snoozeNext).toHaveBeenCalledWith('j1', { preset: 'tomorrow-9am' }),
    );
    w.unmount();
  });

  it('a custom snooze sends at, not an instant', async () => {
    setup();
    const w = await mountJob();
    await w.find('.snooze').trigger('click');
    // The job's zone differs from the test's browser zone.
    await vi.waitFor(() =>
      expect(bodyEl('.snooze-dialog')?.textContent).toContain(`Times are in ${OTHER_TZ}`),
    );
    await clickBody('[data-preset="custom"]');
    await vi.waitFor(() => expect(bodyEl('.snooze-dialog input[type="date"]')).not.toBeNull());
    const date = bodyEl('.snooze-dialog input[type="date"]') as HTMLInputElement;
    const time = bodyEl('.snooze-dialog input[type="time"]') as HTMLInputElement;
    date.value = '2026-11-20';
    date.dispatchEvent(new Event('input'));
    time.value = '07:30';
    time.dispatchEvent(new Event('input'));
    await flushPromises();
    await clickBody('.custom-snooze');
    await vi.waitFor(() =>
      expect(api.snoozeNext).toHaveBeenCalledWith('j1', { at: '2026-11-20T07:30' }),
    );
    w.unmount();
  });

  it('a snooze warning is shown', async () => {
    setup({ job: job({ every: '1d' }) });
    api.snoozeNext.mockResolvedValue({
      job: job({ every: '1d' }),
      warnings: [{ code: 'runs_first', message: '6 runs of the series come first' }],
    });
    const w = await mountJob();
    await w.find('.snooze').trigger('click');
    await clickBody('[data-preset="in-1w"]');
    await vi.waitFor(() => expect(messages()).toContain('6 runs of the series come first'));
    w.unmount();
  });

  it('Mark done asks first', async () => {
    setup();
    const w = await mountJob();
    await menuItem(w, '.mark-done');
    expect(api.done).not.toHaveBeenCalled();
    await clickBody('.confirm-ok');
    await vi.waitFor(() => expect(api.done).toHaveBeenCalledWith('j1'));
    w.unmount();
  });

  it('Delete asks first', async () => {
    setup();
    const w = await mountJob();
    await menuItem(w, '.delete');
    await vi.waitFor(() => expect(bodyEl('.confirm-dialog')?.textContent).toContain('Delete'));
    // The shared dialog style, and a destructive action marked as danger.
    expect(bodyEl('.confirm-dialog')?.classList.contains('cb-dialog')).toBe(true);
    expect(bodyEl('.confirm-ok')?.textContent?.trim()).toBe('Delete');
    expect(bodyEl('.confirm-ok')?.classList.contains('cb-btn-danger')).toBe(true);
    expect(api.removeJob).not.toHaveBeenCalled();
    await clickBody('.confirm-ok');
    await vi.waitFor(() => expect(api.removeJob).toHaveBeenCalledWith('j1'));
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('upcoming'));
    w.unmount();
  });

  it('needs_you runs list under Needed you and quiet runs fold after the first', async () => {
    setup({
      runs: [
        run('q3', 'nothing'),
        run('n2', 'needs_you'),
        run('q2', 'nothing'),
        run('x1', 'no_report'),
        run('q1', 'nothing'),
        run('f1', 'failed'),
      ],
      summary: {
        counts: { nothing: 5, needs_you: 1, no_report: 1, failed: 1 },
        last: ['nothing', 'needs_you', 'nothing', 'no_report', 'nothing', 'failed'],
      },
      nextBefore: 'f1',
    });
    const w = await mountJob();
    expect(w.findAll('.history-strip .cell')).toHaveLength(6);

    const needed = w.find('[data-history="needed-you"]');
    expect(needed.text()).toContain('Needed you');
    expect(needed.findAll('[data-run]').map((r) => r.attributes('data-run'))).toEqual(['n2', 'x1']);

    const quiet = w.find('[data-history="quiet"]');
    expect(quiet.findAll('[data-run]').map((r) => r.attributes('data-run'))).toEqual(['q3']);
    expect(quiet.text()).toContain('Show 4 more quiet runs');

    expect(w.find('[data-history="other"]').text()).toContain('failed');

    // Expanding shows the loaded ones and pages for the rest.
    await w.find('.show-quiet').trigger('click');
    await flushPromises();
    expect(
      w
        .find('[data-history="quiet"]')
        .findAll('[data-run]')
        .map((r) => r.attributes('data-run')),
    ).toEqual(['q3', 'q2', 'q1']);
    await vi.waitFor(() =>
      expect(api.runsPage).toHaveBeenCalledWith({ job: 'j1', before: 'f1', limit: 50 }),
    );
    w.unmount();
  });

  it('expanding a run shows resume_command with a copy button', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    setup({ runs: [run('n1', 'needs_you', { promoted_at: '2026-11-14T14:01:00.000Z' })] });
    api.getRunDetail.mockResolvedValue({
      run: run('n1', 'needs_you', {
        summary: 'the deploy is stuck',
        promoted_at: '2026-11-14T14:01:00.000Z',
      }),
      resume_command: 'claude --resume abc123',
    });
    const w = await mountJob();
    await w.find('[data-run="n1"]').trigger('click');
    await vi.waitFor(() =>
      expect(w.find('[data-run="n1"] .run-row__body').text()).toContain('claude --resume abc123'),
    );
    expect(api.getRunDetail).toHaveBeenCalledWith('n1');
    const detail = w.find('[data-run="n1"] .run-row__body').text();
    expect(detail).toContain('reason n1');
    expect(detail).toContain('the deploy is stuck');
    expect(detail).toContain('Started');
    expect(detail).toContain('Ended');
    expect(detail).toContain('Promoted');
    await w.find('[aria-label="Copy resume command"]').trigger('click');
    expect(writeText).toHaveBeenCalledWith('claude --resume abc123');
    w.unmount();
  });

  it('a non-destructive confirm uses the accent, not danger', async () => {
    setup();
    const w = await mountJob();
    await menuItem(w, '.mark-done');
    await vi.waitFor(() => expect(bodyEl('.confirm-ok')).not.toBeNull());
    expect(bodyEl('.confirm-ok')?.textContent?.trim()).toBe('Mark done');
    expect(bodyEl('.confirm-ok')?.classList.contains('cb-btn-danger')).toBe(false);
    await clickBody('.confirm-cancel');
    expect(api.done).not.toHaveBeenCalled();
    w.unmount();
  });

  it('imported runs have their own group after the others', async () => {
    setup({
      runs: [
        run('l2', 'needs_you', { legacy: true, reason: null }),
        run('f1', 'failed'),
        run('l1', 'nothing', { legacy: true, reason: null }),
      ],
    });
    const w = await mountJob();
    const imported = w.find('[data-history="imported"]');
    expect(imported.find('h3').text()).toBe('Imported from claude-reminders');
    expect(imported.findAll('[data-run]').map((r) => r.attributes('data-run'))).toEqual([
      'l2',
      'l1',
    ]);
    const other = w.find('[data-history="other"]');
    expect(other.findAll('[data-run]').map((r) => r.attributes('data-run'))).toEqual(['f1']);
    // After the other runs.
    const groups = w.findAll('[data-history]').map((g) => g.attributes('data-history'));
    expect(groups.indexOf('imported')).toBeGreaterThan(groups.indexOf('other'));
    expect(w.find('[data-history="quiet"]').exists()).toBe(false);
    w.unmount();
  });

  it('a first load that fails shows the banner with Retry, not a skeleton under it', async () => {
    setup();
    // Nothing cached either: the list fails too.
    api.listJobs.mockRejectedValue(new Error('daemon unreachable'));
    api.getJob.mockRejectedValue(new Error('daemon unreachable'));
    setScreen(false);
    router = createRouter({ history: createMemoryHistory(), routes });
    const pinia = createPinia();
    pinia.use(() => ({ router: markRaw(router) }));
    await router.push('/jobs/j1');
    const w = mount(App, { global: { plugins: [Quasar, pinia, router] }, attachTo: document.body });
    await vi.waitFor(() =>
      expect(w.find('.job-page [data-test="load-error"]').exists()).toBe(true),
    );
    await flushPromises();
    const banner = w.find('.job-page [data-test="load-error"]');
    expect(banner.text()).toContain("Couldn't load this job.");
    expect(banner.text()).toContain('daemon unreachable');
    expect(w.find('[aria-label="Loading the job"]').exists()).toBe(false);
    expect(notify).not.toHaveBeenCalled();

    api.getJob.mockResolvedValue({ job: job(), warnings: [] });
    await banner.find('[data-test="retry"]').trigger('click');
    await vi.waitFor(() => expect(w.find('.run-now').exists()).toBe(true));
    await flushPromises();
    expect(w.find('.job-page [data-test="load-error"]').exists()).toBe(false);
    w.unmount();
  });

  it('a legacy run says it opened a tab, not that it needed you', async () => {
    setup({ runs: [run('l1', 'needs_you', { legacy: true, reason: null })] });
    const w = await mountJob();
    const legacy = w.find('[data-run="l1"]');
    expect(legacy.text()).toContain('Opened a tab');
    expect(legacy.text()).toContain('imported');
    expect(w.find('[data-history="needed-you"]').exists()).toBe(false);
    w.unmount();
  });

  it('a machine reason shows only under Technical details', async () => {
    const reason = 'space=sp4 tab=tb8 terminal=t12h';
    setup({ runs: [run('d1', 'degraded', { reason, terminal: 't12h' })] });
    api.getRunDetail.mockResolvedValue({
      run: run('d1', 'degraded', { reason, terminal: 't12h' }),
      resume_command: null,
    });
    const w = await mountJob();
    expect(w.find('[data-run="d1"]').text()).toContain("Couldn't open a tab");
    expect(w.find('.job-page').text()).not.toContain('space=');

    await w.find('[data-run="d1"]').trigger('click');
    await vi.waitFor(() => expect(w.find('[data-run="d1"] details').exists()).toBe(true));
    // Every element holding the machine text sits inside the disclosure.
    const holders = [...document.body.querySelectorAll<HTMLElement>('.job-page *')].filter((el) =>
      [...el.childNodes].some(
        (n) => n.nodeType === Node.TEXT_NODE && n.textContent?.includes('space='),
      ),
    );
    expect(holders.length).toBeGreaterThan(0);
    for (const el of holders) expect(el.closest('details')).not.toBeNull();
    w.unmount();
  });

  it('a 404 shows only the gone message', async () => {
    setup();
    api.getJob.mockRejectedValue(new ApiError(404, 'not_found', 'no such job'));
    const w = await mountJob404();
    expect(w.text()).toContain('This job no longer exists.');
    // The list's cached copy of the job must not come back.
    expect(w.find('.run-now').exists()).toBe(false);
    expect(w.find('.snooze').exists()).toBe(false);
    expect(w.find('.edit').exists()).toBe(false);
    expect(w.find('.more').exists()).toBe(false);
    expect(w.find('.job-page').text()).not.toContain('check the deploy');
    expect(w.text()).toContain('Back to Upcoming');
    w.unmount();
  });

  it('quiet runs counted by the summary show even when none are loaded', async () => {
    setup({
      runs: [run('f1', 'failed')],
      summary: {
        counts: { nothing: 3, failed: 1 },
        last: ['failed', 'nothing', 'nothing', 'nothing'],
      },
      nextBefore: 'f1',
    });
    const w = await mountJob();
    const quiet = w.find('[data-history="quiet"]');
    expect(quiet.exists()).toBe(true);
    expect(quiet.text()).toContain('Show 3 more quiet runs');
    w.unmount();
  });
});
