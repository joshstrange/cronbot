import type { DoctorResponse, Options, UiSession } from '@cronbot/protocol';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { ApiError } from '@cronbot/client';
import { Notify, Quasar } from 'quasar';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { markRaw } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import routes from '../../src/router/routes';

const api = {
  sessions: vi.fn(),
  revokeSession: vi.fn(),
  doctor: vi.fn(),
  options: vi.fn(),
};
vi.mock('../../src/api', () => ({ api: new Proxy({}, { get: (_t, k) => (api as never)[k] }) }));

import { daemonTicking, STALE_MS } from '../../src/doctor';
import { formatWhen } from '../../src/format';
import SettingsPage from '../../src/pages/SettingsPage.vue';

const sessions: UiSession[] = [
  {
    id: 'aaaa',
    label: 'Phone',
    created_at: '2026-11-01T10:00:00Z',
    last_seen_at: '2026-11-15T10:00:00Z',
    current: false,
  },
  {
    id: 'bbbb',
    label: 'Laptop',
    created_at: '2026-11-02T10:00:00Z',
    last_seen_at: '2026-11-15T11:00:00Z',
    current: true,
  },
];
const doctor: DoctorResponse = {
  checks: [
    { name: 'herdr', level: 'ok', detail: 'reachable' },
    { name: 'claude', level: 'warn', detail: 'old version' },
    { name: 'database', level: 'FAIL', detail: 'locked' },
  ],
  daemon: {
    started_at: '2026-11-15T08:00:00Z',
    tick_started_at: '2026-11-15T11:59:00Z',
    tick_finished_at: '2026-11-15T11:59:01Z',
    tick_error: null,
    watchdog_fired_at: null,
    watchdog_reason: null,
    http_error: null,
  },
};
const options = {
  cwds: {
    claude: [
      { path: '/work/app', name: 'app', parent: '/work', last_used_ms: null, display: 'app' },
    ],
    codex: [],
  },
  workspaces: [],
  workspaces_status: 'ok',
  defaults: { workspace: 'main', agent: 'claude', cwd: null, hour: 9 },
  permission_modes: { claude: ['plan', 'auto'], codex: ['manual'] },
  default_permission_mode: { claude: 'auto', codex: 'manual' },
  host_tz: 'America/New_York',
} as unknown as Options;

/** Every error the page sent to the session store: a toast, unless it is a 401. */
let handled: MockInstance | undefined;

async function mountPage() {
  const router = createRouter({ history: createMemoryHistory(), routes });
  const pinia = createPinia();
  pinia.use(() => ({ router: markRaw(router) }));
  setActivePinia(pinia);
  handled = undefined;
  pinia.use(({ store }) => {
    if (store.$id === 'session') handled = vi.spyOn(store, 'handleError' as never);
  });
  await router.push('/settings');
  const w = mount(SettingsPage, {
    global: {
      plugins: [[Quasar, { plugins: { Notify } }], pinia, router],
      stubs: { QPage: { template: '<div><slot /></div>' } },
    },
  });
  await flushPromises();
  return { w, router };
}

/** The confirming button in the dialog Quasar renders into the document body. */
async function confirmButton(): Promise<HTMLButtonElement> {
  await vi.waitFor(() => expect(document.querySelector('.q-dialog .confirm-ok')).not.toBeNull());
  return document.querySelector<HTMLButtonElement>('.q-dialog .confirm-ok')!;
}

/** Presses Revoke in the confirm dialog. */
async function confirmDialog() {
  const ok = await confirmButton();
  expect(ok.textContent?.trim()).toBe('Revoke');
  ok.click();
  await flushPromises();
}

beforeEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  api.sessions.mockResolvedValue(sessions);
  api.doctor.mockResolvedValue(doctor);
  api.options.mockResolvedValue(options);
  api.revokeSession.mockResolvedValue(1);
});

describe('daemonTicking', () => {
  const daemon = (started: string | null, finished: string | null): DoctorResponse['daemon'] => ({
    ...doctor.daemon,
    tick_started_at: started,
    tick_finished_at: finished,
  });
  const at = Date.parse('2026-11-15T12:00:00Z');

  it('a recent finished tick is ticking', () => {
    const d = daemonTicking(daemon('2026-11-15T11:59:00Z', '2026-11-15T11:59:01Z'), at);
    expect(d).toEqual({ ticking: true, lastTick: '2026-11-15T11:59:01.000Z' });
  });

  it('a heartbeat older than the stale threshold is not ticking', () => {
    const old = new Date(at - STALE_MS - 1000).toISOString();
    expect(daemonTicking(daemon(old, old), at).ticking).toBe(false);
    const edge = new Date(at - STALE_MS).toISOString();
    expect(daemonTicking(daemon(edge, edge), at).ticking).toBe(true);
  });

  it('no daemon, or one that never ticked, is not ticking and has no last tick', () => {
    expect(daemonTicking(null, at)).toEqual({ ticking: false, lastTick: null });
    expect(daemonTicking(daemon(null, null), at)).toEqual({ ticking: false, lastTick: null });
  });

  it('drops a timestamp that does not parse', () => {
    const d = daemonTicking(daemon('2026-11-15T11:59:00Z', 'garbage'), at);
    expect(d).toEqual({ ticking: true, lastTick: '2026-11-15T11:59:00.000Z' });
    expect(daemonTicking(daemon('nope', 'garbage'), at)).toEqual({
      ticking: false,
      lastTick: null,
    });
  });

  it('a tick started after the last finish is the last tick', () => {
    const d = daemonTicking(daemon('2026-11-15T11:59:30Z', '2026-11-15T11:59:00Z'), at);
    expect(d.lastTick).toBe('2026-11-15T11:59:30.000Z');
  });
});

describe('Settings', () => {
  it('devices mark the current session', async () => {
    const { w } = await mountPage();
    const rows = w.findAll('[data-test="device"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.find('[data-test="current"]').exists()).toBe(false);
    expect(rows[1]?.find('[data-test="current"]').exists()).toBe(true);
    expect(rows[1]?.text()).toContain('Laptop');
  });

  it('has the sections Daemon, Devices, Agents and folders, Config in that order', async () => {
    const { w } = await mountPage();
    expect(w.find('h1').text()).toBe('Settings');
    expect(w.findAll('[data-test="section-title"]').map((h) => h.text())).toEqual([
      'Daemon',
      'Devices',
      'Agents and folders',
      'Config',
    ]);
  });

  it('keeps Config collapsed until it is opened', async () => {
    const { w } = await mountPage();
    const config = w.find('details[data-test="config"]');
    expect(config.exists()).toBe(true);
    expect(config.attributes('open')).toBeUndefined();
    await config.find('summary').trigger('click');
    (config.element as HTMLDetailsElement).open = true;
    expect(config.text()).toContain('Time zone');
    expect(config.text()).not.toContain('Host timezone');
  });

  it('each doctor check has a labelled icon and its message', async () => {
    const { w } = await mountPage();
    const rows = w.findAll('[data-test="check"]');
    expect(rows.map((r) => r.find('[data-test="check-icon"]').attributes('aria-label'))).toEqual([
      'Pass',
      'Warning',
      'Fail',
    ]);
    expect(rows[1]?.text()).toContain('old version');
    expect(rows[2]?.text()).toContain('locked');
  });

  it('marks this device in words', async () => {
    const { w } = await mountPage();
    expect(w.find('[data-test="current"]').text()).toBe('This device');
  });

  it('revoking the current session goes to /signed-out', async () => {
    const { w, router } = await mountPage();
    await w.findAll('[data-test="revoke"]')[1]?.trigger('click');
    await confirmDialog();
    expect(api.revokeSession).toHaveBeenCalledWith('bbbb');
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/signed-out'));
  });

  it('revoking another session confirms, revokes and stays', async () => {
    const { w, router } = await mountPage();
    await w.findAll('[data-test="revoke"]')[0]?.trigger('click');
    await confirmDialog();
    expect(api.revokeSession).toHaveBeenCalledWith('aaaa');
    expect(router.currentRoute.value.path).toBe('/settings');
  });

  it('confirms Revoke in the shared dialog, the button marked as danger', async () => {
    const { w } = await mountPage();
    await w.findAll('[data-test="revoke"]')[0]?.trigger('click');
    const ok = await confirmButton();
    const dialog = document.querySelector('.q-dialog .cb-dialog')!;
    expect(dialog.querySelector('.cb-dialog__title')?.textContent).toContain('Phone');
    // Not Quasar's stock plugin dialog with its text-h6 title and an accent OK.
    expect(document.querySelector('.q-dialog__title')).toBeNull();
    expect(ok.textContent?.trim()).toBe('Revoke');
    expect(ok.classList.contains('cb-btn-danger')).toBe(true);
    // Cancel revokes nothing.
    document.querySelector<HTMLButtonElement>('.q-dialog .confirm-cancel')!.click();
    await flushPromises();
    expect(api.revokeSession).not.toHaveBeenCalled();
  });

  it('names the device in each Revoke button for screen readers', async () => {
    const { w } = await mountPage();
    expect(w.findAll('[data-test="revoke"]').map((b) => b.attributes('aria-label'))).toEqual([
      'Revoke Phone',
      'Revoke Laptop',
    ]);
  });

  it('titles doctor checks in sentence case words, not raw names', async () => {
    api.doctor.mockResolvedValue({
      ...doctor,
      checks: [
        { name: 'claude trusted cwds', level: 'ok', detail: '3 folders' },
        { name: 'database integrity', level: 'ok', detail: 'ok' },
        { name: 'services installed', level: 'warn', detail: '/a/very/long/path/to/a/plist' },
        { name: 'hc server status', level: 'ok', detail: 'up' },
      ],
    });
    const { w } = await mountPage();
    expect(w.findAll('[data-test="check-title"]').map((t) => t.text())).toEqual([
      'Claude trusted folders',
      'Database',
      'Services installed',
      'Hc server status',
    ]);
  });

  it('a failed daemon check shows the banner with Retry in its section, not a toast', async () => {
    api.doctor.mockRejectedValue(new Error('doctor is down'));
    const { w } = await mountPage();
    const section = w.find('[data-test="daemon-section"]');
    const banner = section.find('[data-test="doctor-error"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain("Couldn't check the daemon.");
    expect(banner.text()).toContain('doctor is down');
    expect(handled?.mock.calls ?? []).toEqual([]);

    api.doctor.mockResolvedValue(doctor);
    await banner.find('[data-test="retry"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-test="doctor-error"]').exists()).toBe(false);
    expect(w.findAll('[data-test="check"]')).toHaveLength(3);
  });

  it('failed device and option polls show banners with Retry, not a toast each poll', async () => {
    vi.useFakeTimers({ toFake: ['setInterval'] });
    try {
      api.sessions.mockRejectedValue(new Error('sessions down'));
      api.options.mockRejectedValue(new Error('options down'));
      const { w } = await mountPage();
      vi.advanceTimersByTime(15_000);
      await flushPromises();
      expect(handled?.mock.calls ?? []).toEqual([]);
      expect(w.find('[data-test="devices-error"]').text()).toContain('sessions down');
      expect(w.find('[data-test="options-error"]').text()).toContain('options down');
      // No device skeleton or empty card under the banner.
      expect(w.find('[aria-label="Loading devices"]').exists()).toBe(false);

      api.sessions.mockResolvedValue(sessions);
      api.options.mockResolvedValue(options);
      await w.find('[data-test="devices-error"] [data-test="retry"]').trigger('click');
      await flushPromises();
      expect(w.find('[data-test="devices-error"]').exists()).toBe(false);
      expect(w.find('[data-test="options-error"]').exists()).toBe(false);
      expect(w.findAll('[data-test="device"]')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a lapsed session still goes to sign-in', async () => {
    api.sessions.mockRejectedValue(new ApiError(401, 'unauthorized', 'signed out'));
    const { w, router } = await mountPage();
    expect(handled?.mock.calls).toHaveLength(1);
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/signed-out'));
    expect(w.find('[data-test="devices-error"]').exists()).toBe(false);
  });

  it('names agents by their display names', async () => {
    const { w } = await mountPage();
    expect(w.find('[data-test="agent-claude"]').text()).toContain('Claude Code');
    expect(w.find('[data-test="agent-codex"]').text()).toContain('Codex');
    expect(w.find('[data-test="agent-claude"] .cb-row-title').text()).toBe('Claude Code');
  });

  it('shows the same last tick wording as the shell, from the later of start and finish', async () => {
    const started = new Date(Date.now() - 30_000).toISOString();
    const finished = new Date(Date.now() - 60_000).toISOString();
    api.doctor.mockResolvedValue({
      ...doctor,
      daemon: { ...doctor.daemon, tick_started_at: started, tick_finished_at: finished },
    });
    const { w } = await mountPage();
    const text = w.find('[data-test="daemon"]').text();
    expect(text).toContain('Ticking');
    expect(text).toContain(`Last tick ${formatWhen(started, new Date().toISOString())}`);
  });

  it('doctor FAIL rows show the FAIL icon', async () => {
    const { w } = await mountPage();
    const icons = w.findAll('[data-test="check-icon"]');
    expect(icons.map((i) => i.attributes('data-level'))).toEqual(['ok', 'warn', 'FAIL']);
    expect(icons[2]?.classes()).toContain('status-danger');
    expect(icons[2]?.text()).toBe('error');
    expect(w.find('[data-test="daemon"]').text()).toContain('Last tick');
  });

  it('loads doctor once on open while devices and options keep polling; Refresh reloads it', async () => {
    vi.useFakeTimers({ toFake: ['setInterval'] });
    try {
      const { w } = await mountPage();
      expect(api.doctor).toHaveBeenCalledTimes(1);
      expect(api.sessions).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(15_000);
      await flushPromises();
      vi.advanceTimersByTime(15_000);
      await flushPromises();
      expect(api.sessions).toHaveBeenCalledTimes(3);
      expect(api.options).toHaveBeenCalledTimes(3);
      expect(api.doctor).toHaveBeenCalledTimes(1);

      api.doctor.mockResolvedValue({
        ...doctor,
        checks: [{ name: 'herdr', level: 'ok', detail: 'reachable again' }],
      });
      await w.find('[data-test="doctor-refresh"]').trigger('click');
      await flushPromises();
      expect(api.doctor).toHaveBeenCalledTimes(2);
      expect(w.findAll('[data-test="check"]')).toHaveLength(1);
      expect(w.find('[data-test="check"]').text()).toContain('reachable again');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps saying Ticking while polls advance the clock past 180 s after one doctor load', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'Date'] });
    vi.setSystemTime(new Date('2026-11-15T12:00:00Z'));
    try {
      const { w } = await mountPage();
      expect(w.get('[data-test="daemon"]').text()).toContain('Ticking');
      for (let i = 0; i < 14; i++) {
        vi.advanceTimersByTime(15_000);
        await flushPromises();
      }
      expect(api.doctor).toHaveBeenCalledTimes(1);
      expect(w.get('[data-test="daemon"]').text()).toContain('Ticking');
      expect(w.get('[data-test="daemon"]').text()).not.toContain('Not ticking');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows why the HTTP server could not bind', async () => {
    api.doctor.mockResolvedValue({
      ...doctor,
      daemon: { ...doctor.daemon, http_error: 'cannot bind 127.0.0.1:7477 (EADDRINUSE)' },
    });
    const { w } = await mountPage();
    expect(w.find('[data-test="http-error"]').text()).toContain('EADDRINUSE');
  });

  it('shows agents, folders and the read-only config', async () => {
    const { w } = await mountPage();
    expect(w.find('[data-test="agent-claude"]').text()).toContain('app');
    expect(w.find('[data-test="config"]').text()).toContain('America/New_York');
    expect(w.find('[data-test="config"]').text()).toContain('config.toml');
  });

  it('devices still show when doctor fails', async () => {
    api.doctor.mockRejectedValue(new Error('doctor is down'));
    const { w } = await mountPage();
    expect(w.findAll('[data-test="device"]')).toHaveLength(2);
    expect(w.find('[data-test="check"]').exists()).toBe(false);
    expect(w.find('[data-test="agent-claude"]').exists()).toBe(true);
  });

  it('the agent list comes from the permission modes the server sends', async () => {
    api.options.mockResolvedValue({
      ...options,
      permission_modes: { claude: ['plan'] },
      default_permission_mode: { claude: 'plan' },
    });
    const { w } = await mountPage();
    expect(w.find('[data-test="agent-claude"]').exists()).toBe(true);
    expect(w.find('[data-test="agent-codex"]').exists()).toBe(false);
  });
});
