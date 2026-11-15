import type { CalendarResponse, Run } from '@cronbot/protocol';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { QLayout, QPageContainer, Quasar } from 'quasar';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { api } from '../../src/api';
import { OUTCOMES } from '../../src/outcomes';
import MonthGrid from '../../src/components/MonthGrid.vue';
import CalendarPage from '../../src/pages/CalendarPage.vue';
import routes from '../../src/router/routes';
import { gridRange, localDayKey, useCalendarStore } from '../../src/stores/calendar';

const run = (over: Partial<Run>): Run => ({
  id: 'r1',
  job_id: 'j1',
  agent: 'claude',
  occurrence: '2026-11-10T09:00:00',
  started_at: '2026-11-10T09:00:00',
  ended_at: null,
  state: 'nothing',
  promoted_at: null,
  reason: null,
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
});

const response = (over: Partial<CalendarResponse> = {}): CalendarResponse => ({
  from: '',
  to: '',
  occurrences: [],
  runs: [],
  ...over,
});

const at = (y: number, m: number, d: number, h = 9) => new Date(y, m - 1, d, h).toISOString();

function stubApi(cal: CalendarResponse) {
  const calendar = vi.spyOn(api, 'calendar').mockResolvedValue(cal);
  vi.spyOn(api, 'listJobs').mockResolvedValue({
    jobs: [{ id: 'j1', label: 'Water plants' }],
    now: '',
    warnings: [],
  } as never);
  return calendar;
}

async function mountPage() {
  const router = createRouter({ history: createMemoryHistory(), routes });
  await router.push('/calendar');
  // QPage must sit inside a QLayout and QPageContainer.
  const Host = defineComponent({
    render: () => h(QLayout, null, () => h(QPageContainer, null, () => h(CalendarPage))),
  });
  const w = mount(Host, {
    global: { plugins: [Quasar, router, createPinia()] },
    attachTo: document.body,
  });
  await flushPromises();
  return { w, router };
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  localStorage.clear();
  // The page opens on the current month; pin it. Only Date is faked so promises still run.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 15, 12));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('calendar store', () => {
  it('the requested range covers the full grid and is at most 42 days', async () => {
    const calendar = stubApi(response());
    const cases: Array<[number, number, string, string]> = [
      [2026, 11, '2026-10-26', '2026-12-06'], // 1st is a Sunday, last is a Monday
      [2026, 2, '2026-01-26', '2026-03-01'], // starts on Monday, ends on Sunday: 28 days
      [2026, 8, '2026-07-27', '2026-09-06'],
    ];
    for (const [year, month, from, to] of cases) {
      await useCalendarStore().load({ year, month });
      expect(calendar).toHaveBeenLastCalledWith(from, to);
      const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
      expect(days).toBeLessThanOrEqual(42);
      expect(days % 7).toBe(0);
    }
    expect(gridRange({ year: 2026, month: 11 }).from).toBe('2026-10-26');
  });

  it('entries land on the browser-local day of their instant', async () => {
    // 23:30 local on the 10th and 00:30 local on the 11th are one hour apart but on two days.
    const late = new Date(2026, 10, 10, 23, 30).toISOString();
    const early = new Date(2026, 10, 11, 0, 30).toISOString();
    stubApi(
      response({
        occurrences: [
          { job_id: 'j1', at: early, kind: 'once' },
          { job_id: 'j1', at: late, kind: 'repeat' },
        ],
        runs: [run({ started_at: late, state: 'needs_you' })],
      }),
    );
    const store = useCalendarStore();
    await store.load({ year: 2026, month: 11 });
    const days = store.byDay;
    expect(days.get('2026-11-10')?.map((e) => e.kind)).toEqual(['run', 'repeat']);
    expect(days.get('2026-11-10')?.[0]?.state).toBe('needs_you');
    expect(days.get('2026-11-11')?.map((e) => e.kind)).toEqual(['once']);
  });
});

describe('calendar store order', () => {
  it('sorts a day by instant, not by string, across offsets', async () => {
    // 10:00 at +02:00 is 08:00 UTC, before 09:00 UTC, though "09:00Z" sorts first as a string.
    const early = '2026-11-12T10:00:00+02:00';
    const late = '2026-11-12T09:00:00Z';
    stubApi(
      response({
        occurrences: [
          { job_id: 'j1', at: late, kind: 'once' },
          { job_id: 'j2', at: early, kind: 'repeat' },
        ],
      }),
    );
    const store = useCalendarStore();
    await store.load({ year: 2026, month: 11 });
    const day = localDayKey(new Date(early));
    expect(store.byDay.get(day)?.map((e) => e.at)).toEqual([early, late]);
  });

  it('a new month shows no entries of the old one until its data arrives', async () => {
    const calendar = vi
      .spyOn(api, 'calendar')
      .mockResolvedValue(
        response({ occurrences: [{ job_id: 'j1', at: at(2026, 11, 20), kind: 'once' }] }),
      );
    vi.spyOn(api, 'listJobs').mockResolvedValue({ jobs: [], now: '', warnings: [] } as never);
    const store = useCalendarStore();
    await store.load({ year: 2026, month: 11 });
    expect(store.byDay.size).toBe(1);
    let finish: (r: CalendarResponse) => void = () => undefined;
    calendar.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const pending = store.load({ year: 2026, month: 12 });
    expect(store.byDay.size).toBe(0);
    finish(response());
    await pending;
    expect(store.byDay.size).toBe(0);
  });
});

describe('CalendarPage', () => {
  it('the view defaults to Both and remembers Month', async () => {
    stubApi(response());
    let { w } = await mountPage();
    expect(w.findComponent(MonthGrid).exists()).toBe(true);
    expect(w.find('.q-list').exists()).toBe(true);
    const month = w.findAll('.q-btn-toggle .q-btn').find((b) => b.text() === 'Month')!;
    await month.trigger('click');
    await flushPromises();
    expect(localStorage.getItem('cronbot.calendar.view')).toBe('month');
    w.unmount();
    ({ w } = await mountPage());
    expect(w.findComponent(MonthGrid).exists()).toBe(true);
    expect(w.find('.agenda-row').exists()).toBe(false);
    expect(w.find('.q-list').exists()).toBe(false);
  });

  it('localStorage throwing still renders Both', async () => {
    stubApi(response());
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const { w } = await mountPage();
    expect(w.findComponent(MonthGrid).exists()).toBe(true);
    expect(w.find('.q-list').exists()).toBe(true);
    const agenda = w.findAll('.q-btn-toggle .q-btn').find((b) => b.text() === 'Agenda')!;
    await agenda.trigger('click');
    await flushPromises();
    expect(w.findComponent(MonthGrid).exists()).toBe(false);
  });

  it('tapping a day scrolls the agenda to that day', async () => {
    stubApi(
      response({
        occurrences: [
          { job_id: 'j1', at: at(2026, 11, 20), kind: 'repeat' },
          { job_id: 'j1', at: at(2026, 11, 25), kind: 'once' },
        ],
      }),
    );
    const scrolled: string[] = [];
    const original = Element.prototype.scrollIntoView;
    onTestFinished(() => {
      Element.prototype.scrollIntoView = original;
    });
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.getAttribute('data-day') ?? '');
    };
    const { w } = await mountPage();
    await w.find('[data-day="2026-11-25"]').trigger('click');
    await flushPromises();
    expect(scrolled).toEqual(['2026-11-25']);
  });

  it('stepping to another month shows a loading bar, not the old month', async () => {
    const calendar = stubApi(
      response({ occurrences: [{ job_id: 'j1', at: at(2026, 11, 20), kind: 'once' }] }),
    );
    const { w } = await mountPage();
    expect(w.findAll('.pill')).toHaveLength(1);
    expect(w.find('.q-linear-progress').exists()).toBe(false);
    calendar.mockReturnValue(new Promise(() => undefined));
    await w.find('[aria-label="Next month"]').trigger('click');
    await flushPromises();
    expect(w.findAll('.pill')).toHaveLength(0);
    expect(w.find('.q-linear-progress').exists()).toBe(true);
  });

  it('opens the job from an agenda row by route name', async () => {
    stubApi(response({ occurrences: [{ job_id: 'j1', at: at(2026, 11, 20), kind: 'once' }] }));
    const { w, router } = await mountPage();
    expect(w.find('.agenda-row').text()).toContain('Water plants');
    await w.find('.agenda-row').trigger('click');
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('job'));
    expect(router.currentRoute.value.params.id).toBe('j1');
  });
});

describe('MonthGrid', () => {
  const mountGrid = (byDay: Map<string, never[]>) =>
    mount(MonthGrid, { props: { month: { year: 2026, month: 11 }, byDay: byDay as never } });

  it('a cell with 5 entries shows 3 pills and +2', () => {
    const entries = Array.from({ length: 5 }, (_, i) => ({
      at: at(2026, 11, 12, 8 + i),
      job_id: 'j1',
      kind: 'repeat',
    }));
    const w = mountGrid(new Map([['2026-11-12', entries]]) as never);
    const cell = w.find('[data-day="2026-11-12"]');
    expect(cell.findAll('.pill')).toHaveLength(3);
    expect(cell.find('.more').text()).toBe('+2');
  });

  it('past runs colour by state and future occurrences by kind', () => {
    const e = (kind: string, state?: string) => ({
      at: at(2026, 11, 12),
      job_id: 'j1',
      kind,
      state,
    });
    const w = mountGrid(
      new Map([
        ['2026-11-12', [e('run', 'nothing'), e('run', 'needs_you')]],
        ['2026-11-13', [e('repeat'), e('once'), e('retry')]],
      ]) as never,
    );
    const colours = (day: string) =>
      w
        .findAll(`[data-day="${day}"] .pill`)
        .map((p) => p.classes().find((c) => c.startsWith('bg-')));
    expect(colours('2026-11-12')).toEqual(['bg-green', 'bg-orange']);
    expect(colours('2026-11-13')).toEqual(['bg-blue', 'bg-purple', 'bg-grey']);
  });

  it('a running run is not the blue of a repeating job', () => {
    const e = { at: at(2026, 11, 12), job_id: 'j1', kind: 'run', state: 'running' };
    const w = mountGrid(new Map([['2026-11-12', [e]]]) as never);
    const colour = w
      .find('[data-day="2026-11-12"] .pill')
      .classes()
      .find((c) => c.startsWith('bg-'));
    expect(colour).toBe(`bg-${OUTCOMES.running.color}`);
    expect(colour).not.toBe('bg-blue');
  });
});
