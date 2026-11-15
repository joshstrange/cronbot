import { ApiError } from '@cronbot/client';
import type { Job, Options } from '@cronbot/protocol';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { Notify, QDate, QInput, QLayout, QPageContainer, QSelect, Quasar } from 'quasar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, markRaw } from 'vue';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import { api } from '../../src/api';
import { formatWhen } from '../../src/format';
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
  const c = w.findAll('.q-chip').find((el) => el.text().includes(label));
  if (!c) throw new Error(`no chip ${label}`);
  await c.trigger('click');
}

async function save(w: VueWrapper) {
  const b = w.findAll('button').find((el) => el.text().includes('Save'));
  if (!b) throw new Error('no Save button');
  await b.trigger('click');
  await flushPromises();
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
  it('the Tomorrow 9am chip sends preset tomorrow-9am and no at', async () => {
    const w = await mountForm('/jobs/new');
    await typeText(w, 'check the deploy');
    await chip(w, 'Tomorrow 9am');
    await save(w);
    expect(mocked.createJob).toHaveBeenCalledTimes(1);
    const body = mocked.createJob.mock.calls[0]?.[0];
    expect(body).toMatchObject({ text: 'check the deploy', preset: 'tomorrow-9am' });
    expect(body).not.toHaveProperty('at');
    expect(body).not.toHaveProperty('every');
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/jobs/new1'));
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
    w.findComponent(QDate).vm.$emit('update:modelValue', '2026-11-20');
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
    const now = new Date().toISOString();
    const shown = w.findAll('[data-test="next-run"]').map((r) => r.text());
    expect(shown).toEqual(NEXT.map((iso) => formatWhen(iso, now)));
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
    await chip(w, 'Tomorrow 9am');
    await vi.waitFor(() => expect(w.find('.q-spinner').exists()).toBe(true));
    await save(w);
    expect(mocked.createJob).toHaveBeenCalled();
    expect(w.find('.q-spinner').exists()).toBe(false);
  });

  it('a whitespace-only label or tz change neither enables Save nor is sent', async () => {
    const w = await mountForm('/jobs/abc123/edit');
    const saveBtn = () => w.findAll('button').find((el) => el.text().includes('Save'))!;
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
});
