import { ApiError } from '@cronbot/client';
import type { Job, Options } from '@cronbot/protocol';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { Notify, QInput, QLayout, QPageContainer, QSelect, Quasar } from 'quasar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, markRaw } from 'vue';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import App from '../../src/App.vue';
import { api } from '../../src/api';
import { formatDay, formatTime } from '../../src/format';
import JobFormPage from '../../src/pages/JobFormPage.vue';
import routes from '../../src/router/routes';

vi.mock('../../src/api', () => ({
  api: {
    options: vi.fn(),
    getJob: vi.fn(),
    previewJob: vi.fn(),
    previewEdit: vi.fn(),
    createJob: vi.fn(),
    editJob: vi.fn(),
    // The shell's polls, for the test that mounts the whole app.
    doctor: vi.fn(),
    runsPage: vi.fn(),
  },
}));

const mocked = vi.mocked(api);
const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
const otherTz = browserTz === 'Pacific/Chatham' ? 'Pacific/Kiritimati' : 'Pacific/Chatham';

function cwd(path: string) {
  const name = path.split('/').pop() as string;
  return { path, name, parent: '/src', last_used_ms: null, display: name };
}

function options(over: Partial<Options> = {}): Options {
  return {
    cwds: { claude: [cwd('/src/alpha'), cwd('/src/beta')], codex: [cwd('/src/gamma')] },
    workspaces: [{ label: 'main', workspace_id: 'w1', default: true }],
    workspaces_status: 'ok',
    defaults: { workspace: 'main', agent: 'claude', cwd: '/src/alpha', hour: 9 },
    permission_modes: {
      claude: ['plan', 'dontAsk', 'manual', 'acceptEdits'],
      codex: ['read-only', 'ask'],
    },
    default_permission_mode: { claude: 'acceptEdits', codex: 'ask' },
    host_tz: browserTz,
    now: '2026-11-15T12:00:00Z',
    ...over,
  };
}

function job(over: Partial<Job> = {}): Job {
  return {
    id: 'abc123',
    text: 'check the deploy',
    context: null,
    label: 'deploy',
    due: '2026-11-16T09:00:00',
    tz: browserTz,
    every: '1d',
    until: null,
    cwd: '/src/alpha',
    workspace: 'main',
    status: 'pending',
    origin: null,
    created_at: '2026-11-01T00:00:00Z',
    claim: null,
    deferrals: 0,
    agent: null,
    permission_mode: null,
    retry_due: null,
    deleted_at: null,
    kind: 'check',
    derived: { cwd_exists: true, cwd_trusted: true },
    ...over,
  };
}

const NEXT = ['2026-11-16T14:00:00Z', '2026-11-17T14:00:00Z', '2026-11-18T14:00:00Z'];

let router: Router;

async function mountForm(path: string): Promise<VueWrapper> {
  router = createRouter({ history: createMemoryHistory(), routes });
  const pinia = createPinia();
  pinia.use(() => ({ router: markRaw(router) }));
  await router.push(path);
  // A q-page renders only inside a layout, as in the app.
  const Shell = defineComponent(
    () => () => h(QLayout, () => h(QPageContainer, () => h(JobFormPage))),
  );
  const w = mount(Shell, {
    global: { plugins: [[Quasar, { plugins: { Notify } }], pinia, router] },
  });
  await flushPromises();
  return w;
}

function select(w: VueWrapper, label: string) {
  const s = w.findAllComponents(QSelect).find((c) => c.props('label') === label);
  if (!s) throw new Error(`no select ${label}`);
  return s;
}

async function chip(w: VueWrapper, label: string) {
  const c = w.findAll('[data-test="preset-chip"]').find((el) => el.text().includes(label));
  if (!c) throw new Error(`no chip ${label}`);
  await c.trigger('click');
}

function footerButton(w: VueWrapper, label: string) {
  const b = w
    .find('[data-test="form-footer"]')
    .findAll('button')
    .find((el) => el.text().includes(label));
  if (!b) throw new Error(`no ${label} button in the footer`);
  return b;
}

async function save(w: VueWrapper) {
  await footerButton(w, 'Save').trigger('click');
  await flushPromises();
}

/** The Advanced section's body is hidden with v-show while it is collapsed. */
function advancedShown(w: VueWrapper): boolean {
  return !(w.find('#form-advanced').attributes('style') ?? '').includes('display: none');
}

async function typeText(w: VueWrapper, text: string) {
  await w.find('[data-field="text"] textarea').setValue(text);
}

beforeEach(() => {
  // Notify.create exists once the plugin is installed, as in the app.
  createApp({}).use(Quasar, { plugins: { Notify } });
  vi.spyOn(Notify, 'create').mockImplementation(() => () => undefined);
  // jsdom has no ResizeObserver; QLayout watches its size with one.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  mocked.options.mockResolvedValue(options());
  mocked.previewJob.mockResolvedValue({ next: NEXT, rephased: null, warnings: [] });
  mocked.previewEdit.mockResolvedValue({ next: NEXT, rephased: null, warnings: [] });
  mocked.createJob.mockResolvedValue({ job: job({ id: 'new1' }), warnings: [] });
  mocked.editJob.mockResolvedValue({ job: job(), warnings: [] });
  mocked.getJob.mockResolvedValue({ job: job(), warnings: [] });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('job form', () => {
  it('the Tomorrow at 9am chip sends preset tomorrow-9am and no at', async () => {
    const w = await mountForm('/jobs/new');
    await typeText(w, 'check the deploy');
    await chip(w, 'Tomorrow at 9am');
    await save(w);
    expect(mocked.createJob).toHaveBeenCalledTimes(1);
    const body = mocked.createJob.mock.calls[0]?.[0];
    expect(body).toMatchObject({ text: 'check the deploy', preset: 'tomorrow-9am' });
    expect(body).not.toHaveProperty('at');
    expect(body).not.toHaveProperty('every');
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/jobs/new1'));
  });

  it('names the agent Claude Code, not claude', async () => {
    const w = await mountForm('/jobs/new');
    expect(w.find('[data-field="agent"]').text()).toContain('Claude Code');
    expect(w.find('[data-field="agent"]').text()).not.toContain('claude');
  });

  it('Every Monday sends preset next-monday-9am and every 1w', async () => {
    const w = await mountForm('/jobs/new');
    await typeText(w, 'weekly review');
    await chip(w, 'Every Monday');
    await save(w);
    const body = mocked.createJob.mock.calls[0]?.[0];
    expect(body).toMatchObject({ preset: 'next-monday-9am', every: '1w' });
    expect(body).not.toHaveProperty('at');
  });

  it('picking a date clears the preset and sends at as YYYY-MM-DDTHH:MM', async () => {
    const w = await mountForm('/jobs/new');
    await typeText(w, 'check the deploy');
    await chip(w, 'In 1 hour');
    await w.find('[data-field="start"] input[type="date"]').setValue('2026-11-20');
    await flushPromises();
    await save(w);
    const body = mocked.createJob.mock.calls[0]?.[0];
    expect(body).toMatchObject({ at: '2026-11-20T09:00' });
    expect(body).not.toHaveProperty('preset');
  });

  it("the folder list holds only the selected agent's trusted folders", async () => {
    const w = await mountForm('/jobs/new');
    const paths = () =>
      (select(w, 'Folder').props('options') as Array<{ value: string }>).map((o) => o.value);
    expect(paths()).toEqual(['/src/alpha', '/src/beta']);
    select(w, 'Agent').vm.$emit('update:modelValue', 'codex');
    await flushPromises();
    expect(paths()).toEqual(['/src/gamma']);
  });

  it('the permission list comes from options.permission_modes', async () => {
    const w = await mountForm('/jobs/new');
    const modes = () =>
      (select(w, 'Permission mode').props('options') as Array<{ value: string }>).map(
        (o) => o.value,
      );
    expect(modes()).toEqual(['', 'plan', 'dontAsk', 'manual', 'acceptEdits']);
    select(w, 'Agent').vm.$emit('update:modelValue', 'codex');
    await flushPromises();
    expect(modes()).toEqual(['', 'read-only', 'ask']);
  });

  it('a 400 every: error shows under Every', async () => {
    mocked.previewJob.mockRejectedValue(
      new ApiError(400, 'bad_request', 'every: must be at least 1h'),
    );
    const w = await mountForm('/jobs/new');
    await typeText(w, 'check the deploy');
    await chip(w, 'Every day');
    await vi.waitFor(() =>
      expect(w.find('[data-field="every"]').text()).toContain('every: must be at least 1h'),
    );
    expect(w.find('[data-test="form-error"]').exists()).toBe(false);
  });

  it('the preview shows three next runs', async () => {
    const w = await mountForm('/jobs/new');
    await typeText(w, 'check the deploy');
    await chip(w, 'Every day');
    await vi.waitFor(() => expect(w.findAll('[data-test="next-run"]')).toHaveLength(3));
    expect(mocked.previewJob).toHaveBeenLastCalledWith(
      expect.objectContaining({ preset: 'next-9am', every: '1d' }),
    );
    // Each row is a time column: the time in the browser's zone, and the day when not today.
    const rows = w.findAll('[data-test="next-run"]');
    expect(rows.map((r) => r.find('time').attributes('datetime'))).toEqual(NEXT);
    const today = new Date().toDateString();
    rows.forEach((r, i) => {
      const iso = NEXT[i] as string;
      const day = new Date(iso).toDateString() === today ? '' : formatDay(iso);
      expect(r.text()).toBe(`${formatTime(iso)}${day}`);
    });
  });

  it("the preview shows the server's warning that a past first run runs at once", async () => {
    const message = 'The first run is in the past, so it runs as soon as this is saved.';
    mocked.previewJob.mockResolvedValue({
      next: [NEXT[0] as string],
      rephased: null,
      warnings: [{ code: 'warning', message }],
    });
    const w = await mountForm('/jobs/new');
    await typeText(w, 'check the deploy');
    await chip(w, 'In 1 hour');
    await vi.waitFor(() =>
      expect(w.find('[data-test="preview-warning"]').text()).toContain(message),
    );
    expect(w.findAll('[data-test="next-run"]')).toHaveLength(1);
  });

  it('edit sends only changed fields', async () => {
    const w = await mountForm('/jobs/abc123/edit');
    expect(mocked.getJob).toHaveBeenCalledWith('abc123');
    await typeText(w, 'check the deploy twice');
    await w.find('[data-field="every"] input').setValue('2');
    await save(w);
    expect(mocked.editJob).toHaveBeenCalledWith('abc123', {
      text: 'check the deploy twice',
      every: '2d',
    });
    expect(mocked.createJob).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/jobs/abc123'));
  });

  it('Save from a job opened in the Calendar returns to the Calendar job', async () => {
    const w = await mountForm('/jobs/abc123/edit?from=calendar-job');
    await typeText(w, 'check the deploy twice');
    await save(w);
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('calendar-job'));
    expect(router.currentRoute.value.path).toBe('/calendar/jobs/abc123');
  });

  it('Back from a job opened in the Calendar returns to the Calendar job', async () => {
    const w = await mountForm('/jobs/abc123/edit?from=calendar-job');
    await w.find('.page-header [aria-label="Back"]').trigger('click');
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('calendar-job'));
  });

  it('Back with no origin returns to the job', async () => {
    const w = await mountForm('/jobs/abc123/edit');
    await w.find('.page-header [aria-label="Back"]').trigger('click');
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('job'));
  });

  it('the tz note appears when the browser zone differs', async () => {
    const same = await mountForm('/jobs/new');
    expect(same.text()).not.toContain('Times are in');
    same.unmount();

    mocked.options.mockResolvedValue(options({ host_tz: otherTz }));
    const differs = await mountForm('/jobs/new');
    expect(differs.text()).toContain(`Times are in ${otherTz}`);
  });

  it('the preview spinner clears after a failed save', async () => {
    // A preview that never answers, then a save that fails while it is still pending.
    mocked.previewJob.mockReturnValue(new Promise(() => undefined));
    mocked.createJob.mockRejectedValue(new ApiError(400, 'bad_request', 'text is too long'));
    const w = await mountForm('/jobs/new');
    await typeText(w, 'check the deploy');
    await chip(w, 'Tomorrow at 9am');
    await vi.waitFor(() => expect(w.find('.q-spinner').exists()).toBe(true));
    await save(w);
    expect(mocked.createJob).toHaveBeenCalled();
    expect(w.find('.q-spinner').exists()).toBe(false);
  });

  it('a whitespace-only label or tz change neither enables Save nor is sent', async () => {
    const w = await mountForm('/jobs/abc123/edit');
    const saveBtn = () => footerButton(w, 'Save');
    expect(saveBtn().classes()).toContain('disabled');
    const input = (label: string) =>
      w.findAllComponents(QInput).find((c) => c.props('label') === label)!;
    input('Label').vm.$emit('update:modelValue', 'deploy  ');
    input('Time zone').vm.$emit('update:modelValue', ` ${browserTz} `);
    await flushPromises();
    expect(saveBtn().classes()).toContain('disabled');
    // A real change goes out trimmed, and the whitespace-only one stays out.
    input('Label').vm.$emit('update:modelValue', ' renamed ');
    await flushPromises();
    await save(w);
    expect(mocked.editJob).toHaveBeenCalledWith('abc123', { label: 'renamed' });
  });
  it('is laid out in What, When, Where and Advanced sections, Advanced collapsed', async () => {
    const w = await mountForm('/jobs/new');
    expect(w.find('h1').text()).toBe('New job');
    const titles = w.findAll('[data-test="section-title"]').map((t) => t.text());
    expect(titles).toEqual(['What', 'When', 'Where', 'Advanced']);
    const toggle = w.find('[data-section="advanced"] button[aria-expanded]');
    expect(toggle.attributes('aria-expanded')).toBe('false');
    expect(advancedShown(w)).toBe(false);
    await toggle.trigger('click');
    expect(toggle.attributes('aria-expanded')).toBe('true');
    expect(advancedShown(w)).toBe(true);
  });

  it('puts each field in its section', async () => {
    const w = await mountForm('/jobs/new');
    const fields = (section: string) =>
      w.findAll(`[data-section="${section}"] [data-field]`).map((f) => f.attributes('data-field'));
    expect(fields('what')).toEqual(['label', 'text', 'context']);
    expect(fields('when')).toEqual(expect.arrayContaining(['start', 'tz']));
    expect(fields('where')).toEqual(['agent', 'cwd', 'workspace']);
    expect(fields('advanced')).toEqual(['permission_mode']);
  });

  it('shows the next-runs preview under When', async () => {
    const w = await mountForm('/jobs/new');
    await typeText(w, 'check the deploy');
    await chip(w, 'Every day');
    await vi.waitFor(() =>
      expect(w.findAll('[data-section="when"] [data-test="next-run"]')).toHaveLength(3),
    );
  });

  it('Once and Repeats is the shared segmented control, and Repeats shows Every', async () => {
    const w = await mountForm('/jobs/new');
    const toggle = w.find('[data-test="repeat-toggle"]');
    expect(toggle.classes()).toContain('segmented');
    expect(toggle.attributes('role')).toBe('group');
    const option = (label: string) => toggle.findAll('button').find((b) => b.text() === label)!;
    expect(toggle.findAll('button').map((b) => b.text())).toEqual(['Once', 'Repeats']);
    expect(option('Once').attributes('aria-pressed')).toBe('true');
    expect(w.find('[data-field="every"]').exists()).toBe(false);

    await option('Repeats').trigger('click');
    expect(option('Repeats').attributes('aria-pressed')).toBe('true');
    expect(option('Once').attributes('aria-pressed')).toBe('false');
    expect(w.find('[data-field="every"]').exists()).toBe(true);

    await option('Once').trigger('click');
    expect(w.find('[data-field="every"]').exists()).toBe(false);
  });

  it('the preset chips are the shared toggle chip', async () => {
    const w = await mountForm('/jobs/new');
    const chips = w.findAll('[data-test="preset-chip"]');
    for (const c of chips) expect(c.classes()).toContain('cb-toggle-chip');
    await chip(w, 'In 1 week');
    const picked = chips.find((c) => c.text().includes('In 1 week'))!;
    expect(picked.attributes('aria-pressed')).toBe('true');
  });

  it('a failed options load shows a banner with Retry, not a skeleton forever', async () => {
    mocked.options.mockRejectedValueOnce(new Error('daemon unreachable'));
    const w = await mountForm('/jobs/new');
    const banner = w.find('[data-test="load-error"]');
    expect(banner.text()).toContain("Couldn't load the form.");
    expect(banner.text()).toContain('daemon unreachable');
    expect(w.find('[aria-label="Loading the form"]').exists()).toBe(false);

    await banner.find('[data-test="retry"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-test="load-error"]').exists()).toBe(false);
    expect(w.find('[data-section="what"]').exists()).toBe(true);
  });

  it('titles the edit form Edit job', async () => {
    const w = await mountForm('/jobs/abc123/edit');
    expect(w.find('h1').text()).toBe('Edit job');
  });

  it('keeps Cancel and Save in the footer, and Cancel goes back', async () => {
    const w = await mountForm('/jobs/abc123/edit');
    expect(w.find('[data-test="form-footer"]').exists()).toBe(true);
    await footerButton(w, 'Cancel').trigger('click');
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/jobs/abc123'));
  });

  it('disables Save with a reason until the job has text and a first run', async () => {
    const w = await mountForm('/jobs/new');
    const hint = () => w.find('[data-test="save-hint"]');
    expect(footerButton(w, 'Save').classes()).toContain('disabled');
    expect(hint().text()).toBe('Write what to check to save.');
    await typeText(w, '   ');
    expect(hint().text()).toBe('Write what to check to save.');
    await typeText(w, 'check the deploy');
    expect(footerButton(w, 'Save').classes()).toContain('disabled');
    expect(hint().text()).toBe('Pick a first run to save.');
    await chip(w, 'In 1 hour');
    expect(footerButton(w, 'Save').classes()).not.toContain('disabled');
    expect(hint().exists()).toBe(false);
  });

  it('an edit cannot save an empty text or no change, and says why', async () => {
    const w = await mountForm('/jobs/abc123/edit');
    const hint = () => w.find('[data-test="save-hint"]');
    expect(footerButton(w, 'Save').classes()).toContain('disabled');
    expect(hint().text()).toBe('Change something to save.');
    await typeText(w, '');
    expect(footerButton(w, 'Save').classes()).toContain('disabled');
    expect(hint().text()).toBe('Write what to check to save.');
    await save(w);
    expect(mocked.editJob).not.toHaveBeenCalled();
  });

  it('shows a first-run error under the date and time', async () => {
    mocked.previewJob.mockRejectedValue(new ApiError(400, 'bad_request', 'at: is not a date'));
    const w = await mountForm('/jobs/new');
    await typeText(w, 'check the deploy');
    await chip(w, 'In 1 hour');
    await vi.waitFor(() =>
      expect(w.find('[data-field="start"]').text()).toContain('at: is not a date'),
    );
  });

  it('shows a time zone error under Time zone', async () => {
    mocked.previewJob.mockRejectedValue(
      new ApiError(400, 'bad_request', 'unknown timezone: Mars/Base'),
    );
    const w = await mountForm('/jobs/new');
    await typeText(w, 'check the deploy');
    await chip(w, 'In 1 hour');
    await vi.waitFor(() =>
      expect(w.find('[data-field="tz"]').text()).toContain('unknown timezone: Mars/Base'),
    );
  });

  it('opens Advanced to show a permission mode error under its field', async () => {
    mocked.previewJob.mockRejectedValue(
      new ApiError(400, 'bad_request', 'permission_mode: looser than the agent allows'),
    );
    const w = await mountForm('/jobs/new');
    await typeText(w, 'check the deploy');
    await chip(w, 'In 1 hour');
    await vi.waitFor(() =>
      expect(w.find('[data-field="permission_mode"]').text()).toContain(
        'permission_mode: looser than the agent allows',
      ),
    );
    expect(advancedShown(w)).toBe(true);
  });

  // The footer has no safe-area padding of its own: on phones the shell's bottom bar is always
  // below the page area and pads for env(safe-area-inset-bottom). If the bottom bar ever leaves
  // the form's routes, the footer needs that padding instead.
  it('on phones the footer sits in the page area, above the bottom bar', async () => {
    const realWidth = window.innerWidth;
    mocked.doctor.mockReturnValue(new Promise(() => undefined));
    mocked.runsPage.mockReturnValue(new Promise(() => undefined));
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    try {
      for (const path of ['/jobs/new', '/jobs/abc123/edit']) {
        router = createRouter({ history: createMemoryHistory(), routes });
        const pinia = createPinia();
        pinia.use(() => ({ router: markRaw(router) }));
        await router.push(path);
        const w = mount(App, {
          global: { plugins: [[Quasar, { plugins: { Notify } }], pinia, router] },
          attachTo: document.body,
        });
        // Quasar's Screen plugin follows (debounced) resize events.
        window.dispatchEvent(new Event('resize'));
        await vi.waitFor(() => {
          expect(w.find('[data-test="bottom-bar"]').exists()).toBe(true);
          expect(w.find('[data-test="form-footer"]').exists()).toBe(true);
        });
        const main = w.find('[data-scroll-root]').element;
        const footer = w.find('[data-test="form-footer"]').element;
        const bar = w.find('[data-test="bottom-bar"]').element;
        expect(main.contains(footer)).toBe(true);
        expect(main.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        w.unmount();
      }
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: realWidth });
      document.body.innerHTML = '';
    }
  });
});
