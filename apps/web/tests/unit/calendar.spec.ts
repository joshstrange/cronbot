import { ApiError } from '@cronbot/client';
import type { CalendarResponse, Run } from '@cronbot/protocol';
import { flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { QLayout, QPageContainer, Quasar, Screen } from 'quasar';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { defineComponent, h, markRaw } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import { api } from '../../src/api';
import { cellTime, dayHeading, entryLook } from '../../src/calendarView';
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

describe('calendar words', () => {
  it('names a day Today, Tomorrow, or by its long date', () => {
    expect(dayHeading('2026-11-15', '2026-11-15')).toBe('Today');
    expect(dayHeading('2026-11-16', '2026-11-15')).toBe('Tomorrow');
    expect(dayHeading('2026-11-23', '2026-11-15')).toBe('Monday 23 November');
    expect(dayHeading('2026-11-14', '2026-11-15')).toBe('Saturday 14 November');
    expect(dayHeading('2027-01-01', '2026-12-31')).toBe('Tomorrow');
  });

  it('a past run reads as its status, a planned one as its kind', () => {
    const e = (kind: string, state?: string) =>
      ({ at: at(2026, 11, 12), job_id: 'j1', kind, state }) as never;
    expect(entryLook(e('run', 'nothing'))).toEqual({
      token: 'quiet',
      word: 'quiet',
      planned: false,
    });
    expect(entryLook(e('run', 'needs_you'))).toMatchObject({ token: 'attention', planned: false });
    // A legacy run never takes the attention colour.
    expect(entryLook(e('run', 'needs_you'), true)).toEqual({
      token: 'neutral',
      word: 'imported',
      planned: false,
    });
    expect(entryLook(e('repeat'))).toEqual({ token: 'accent', word: 'repeats', planned: true });
    expect(entryLook(e('once'))).toEqual({ token: 'accent', word: 'runs once', planned: true });
    expect(entryLook(e('retry'))).toEqual({ token: 'neutral', word: 'retry', planned: true });
  });
});

/** Width comes from Quasar's Screen, set explicitly: jsdom's default width is neither. */
function setWide(wide: boolean): void {
  Screen.gt.sm = wide;
  Screen.lt.md = !wide;
}
const initialWide = Screen.gt.sm;

async function mountPage(wide: boolean, pinia = createPinia()) {
  setWide(wide);
  const router = createRouter({ history: createMemoryHistory(), routes });
  await router.push('/calendar');
  // The shell's page area: a QPageContainer inside a QLayout, marked as the scroll root.
  const Host = defineComponent({
    render: () =>
      h(QLayout, null, () => h(QPageContainer, { 'data-scroll-root': '' }, () => h(CalendarPage))),
  });
  // The session store sends a lapsed session to sign-in through the router.
  pinia.use(() => ({ router: markRaw(router) }));
  const w = mount(Host, {
    global: { plugins: [Quasar, router, pinia] },
    attachTo: document.body,
  });
  setWide(wide);
  await flushPromises();
  return { w, router };
}

/** Records which day headers were scrolled into view, and how. */
function recordScrolls(): Array<{ day: string; block: string | undefined }> {
  const scrolled: Array<{ day: string; block: string | undefined }> = [];
  const original = Element.prototype.scrollIntoView;
  onTestFinished(() => {
    Element.prototype.scrollIntoView = original;
  });
  Element.prototype.scrollIntoView = function (
    this: Element,
    arg?: boolean | ScrollIntoViewOptions,
  ) {
    scrolled.push({
      day: this.getAttribute('data-day') ?? '',
      block: typeof arg === 'object' ? arg.block : undefined,
    });
  };
  return scrolled;
}

const toggle = (w: ReturnType<typeof mount>, label: string) =>
  w.findAll('[data-test="view-toggle"] button').find((b) => b.text() === label)!;

const monthTitle = (w: ReturnType<typeof mount>) => w.find('[data-test="month-title"]').text();

afterEach(() => setWide(initialWide));

describe('CalendarPage', () => {
  it('offers exactly Month and Agenda', async () => {
    stubApi(response());
    const { w } = await mountPage(true);
    // The shared segmented control, which the form's Once/Repeats also uses.
    expect(w.find('[data-test="view-toggle"]').classes()).toContain('segmented');
    expect(w.findAll('[data-test="view-toggle"] button').map((b) => b.text())).toEqual([
      'Month',
      'Agenda',
    ]);
    expect(w.text()).not.toContain('Both');
  });

  it('defaults to Agenda on phones and Month on wide screens', async () => {
    stubApi(response());
    const phone = await mountPage(false);
    expect(phone.w.find('[data-test="agenda"]').exists()).toBe(true);
    expect(phone.w.findComponent(MonthGrid).exists()).toBe(false);
    expect(toggle(phone.w, 'Agenda').attributes('aria-pressed')).toBe('true');
    phone.w.unmount();

    const wide = await mountPage(true);
    expect(wide.w.findComponent(MonthGrid).exists()).toBe(true);
    expect(wide.w.find('[data-pane="agenda"]').exists()).toBe(false);
    expect(toggle(wide.w, 'Month').attributes('aria-pressed')).toBe('true');
  });

  it('remembers the chosen view, and ignores the old Both', async () => {
    stubApi(response());
    localStorage.setItem('cronbot.calendar.view', 'both');
    let { w } = await mountPage(true);
    expect(w.findComponent(MonthGrid).exists()).toBe(true);
    await toggle(w, 'Agenda').trigger('click');
    await flushPromises();
    expect(localStorage.getItem('cronbot.calendar.view')).toBe('agenda');
    expect(w.findComponent(MonthGrid).exists()).toBe(false);
    w.unmount();
    ({ w } = await mountPage(true));
    expect(w.findComponent(MonthGrid).exists()).toBe(false);
    expect(w.find('[data-test="agenda"]').exists()).toBe(true);
  });

  it('localStorage throwing still renders the default and the toggle works', async () => {
    stubApi(response());
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const { w } = await mountPage(true);
    expect(w.findComponent(MonthGrid).exists()).toBe(true);
    await toggle(w, 'Agenda').trigger('click');
    await flushPromises();
    expect(w.findComponent(MonthGrid).exists()).toBe(false);
    expect(w.find('[data-test="agenda"]').exists()).toBe(true);
  });

  it('Today returns to the current month', async () => {
    const calendar = stubApi(response());
    const { w } = await mountPage(true);
    expect(monthTitle(w)).toBe('November 2026');
    await w.find('[aria-label="Next month"]').trigger('click');
    await w.find('[aria-label="Next month"]').trigger('click');
    await flushPromises();
    expect(monthTitle(w)).toBe('January 2027');
    await w.find('[data-test="today"]').trigger('click');
    await flushPromises();
    expect(monthTitle(w)).toBe('November 2026');
    expect(calendar).toHaveBeenLastCalledWith('2026-10-26', '2026-12-06');
    // Today is selected again: its day list sits beside the grid.
    expect(w.find('[data-day="2026-11-15"]').attributes('aria-pressed')).toBe('true');
    expect(w.find('[data-pane="day"]').text()).toContain('Today');
  });

  it('keeps the month and day after leaving the page and coming back', async () => {
    stubApi(response());
    const pinia = createPinia();
    const first = await mountPage(true, pinia);
    await first.w.find('[aria-label="Next month"]').trigger('click');
    await flushPromises();
    await first.w.find('[data-day="2026-12-10"]').trigger('click');
    first.w.unmount();
    const { w } = await mountPage(true, pinia);
    expect(monthTitle(w)).toBe('December 2026');
    expect(w.find('[data-day="2026-12-10"]').attributes('aria-pressed')).toBe('true');
  });

  it('stepping to another month shows loading, not the old month', async () => {
    const calendar = stubApi(
      response({ occurrences: [{ job_id: 'j1', at: at(2026, 11, 20), kind: 'once' }] }),
    );
    const { w } = await mountPage(true);
    expect(w.findAll('[data-test="day-entry"]')).toHaveLength(1);
    expect(w.find('[data-test="calendar-loading"]').exists()).toBe(false);
    calendar.mockReturnValue(new Promise(() => undefined));
    await w.find('[aria-label="Next month"]').trigger('click');
    await flushPromises();
    expect(w.findAll('[data-test="day-entry"]')).toHaveLength(0);
    expect(w.find('[data-test="calendar-loading"]').exists()).toBe(true);
  });

  it('agenda shows loading rows, not the old month, while a month loads', async () => {
    const calendar = stubApi(
      response({ occurrences: [{ job_id: 'j1', at: at(2026, 11, 20), kind: 'once' }] }),
    );
    const { w } = await mountPage(false);
    expect(w.findAll('.agenda-row')).toHaveLength(1);
    calendar.mockReturnValue(new Promise(() => undefined));
    await w.find('[aria-label="Next month"]').trigger('click');
    await flushPromises();
    expect(w.findAll('.agenda-row')).toHaveLength(0);
    expect(w.find('[data-test="calendar-loading"]').exists()).toBe(true);
    expect(w.text()).not.toContain('Nothing scheduled');
  });

  it('Month on wide screens lists up to three entries per day as text, then +N more', async () => {
    stubApi(
      response({
        occurrences: Array.from({ length: 5 }, (_, i) => ({
          job_id: 'j1',
          at: at(2026, 11, 12, 8 + i),
          kind: 'repeat' as const,
        })),
      }),
    );
    const { w } = await mountPage(true);
    const cell = w.find('[data-day="2026-11-12"]');
    const entries = cell.findAll('[data-test="day-entry"]');
    expect(entries).toHaveLength(3);
    // Inside a cell the time is short ("8:00a"), so the label keeps the room.
    expect(entries[0]!.text()).toContain('8:00a Water plants');
    expect(entries[0]!.attributes('title')).toContain('8:00am');
    for (const e of entries) expect(e.text()).toContain('Water plants');
    expect(cell.find('[data-test="day-more"]').text()).toBe('+2 more');
    expect(cell.find('[data-test="day-dot"]').exists()).toBe(false);
  });

  it('selecting a day on a wide screen lists its entries beside the grid', async () => {
    stubApi(
      response({
        occurrences: [{ job_id: 'j1', at: at(2026, 11, 20), kind: 'once' }],
        runs: [run({ started_at: at(2026, 11, 10), state: 'needs_you' })],
      }),
    );
    const { w, router } = await mountPage(true);
    const side = () => w.find('[data-pane="day"]');
    // Today is selected to begin with.
    expect(side().text()).toContain('Today');
    expect(side().text()).toContain('Nothing scheduled on this day');
    await w.find('[data-day="2026-11-20"]').trigger('click');
    await flushPromises();
    expect(w.find('[data-day="2026-11-20"]').attributes('aria-pressed')).toBe('true');
    expect(side().text()).toContain('Friday 20 November');
    expect(side().text()).toContain('Water plants');
    await w.find('[data-day="2026-11-10"]').trigger('click');
    await flushPromises();
    expect(side().find('.status-chip').text()).toBe('needed you');
    await side().find('.agenda-row').trigger('click');
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('calendar-job'));
  });

  it('Month on phones shows dots; tapping a day shows its entries below and scrolls to them', async () => {
    stubApi(
      response({
        occurrences: [
          ...Array.from({ length: 6 }, (_, i) => ({
            job_id: 'j1',
            at: at(2026, 11, 25, 8 + i),
            kind: 'repeat' as const,
          })),
        ],
      }),
    );
    localStorage.setItem('cronbot.calendar.view', 'month');
    const scrolled = recordScrolls();
    const { w } = await mountPage(false);
    const cell = w.find('[data-day="2026-11-25"]');
    expect(cell.findAll('[data-test="day-dot"]')).toHaveLength(4);
    expect(cell.find('[data-test="day-entry"]').exists()).toBe(false);
    expect(cell.attributes('aria-label')).toBe('Wednesday 25 November, 6 entries');
    await cell.trigger('click');
    await flushPromises();
    const below = w.find('[data-pane="day"]');
    expect(below.text()).toContain('Wednesday 25 November');
    expect(below.findAll('.agenda-row')).toHaveLength(6);
    expect(scrolled.map((s) => s.day)).toEqual(['2026-11-25']);
  });

  it('agenda day headers read Today, Tomorrow, then a long date', async () => {
    stubApi(
      response({
        occurrences: [
          { job_id: 'j1', at: at(2026, 11, 17), kind: 'repeat' },
          { job_id: 'j1', at: at(2026, 11, 15, 18), kind: 'once' },
          { job_id: 'j1', at: at(2026, 11, 16), kind: 'retry' },
        ],
      }),
    );
    const { w } = await mountPage(false);
    expect(w.findAll('[data-test="agenda-day-heading"]').map((d) => d.text())).toEqual([
      'Today',
      'Tomorrow',
      'Tuesday 17 November',
    ]);
    // Each row: the time, the job, and what kind of entry it is in words.
    const rows = w.findAll('.agenda-row');
    expect(rows[0]!.text()).toContain('6:00pm');
    expect(rows[0]!.text()).toContain('Water plants');
    expect(rows[0]!.text()).toContain('Runs once');
    expect(rows[1]!.text()).toContain('Retry');
    expect(rows[2]!.text()).toContain('Repeats');
  });

  it('agenda opens scrolled to today, or the next day with entries', async () => {
    stubApi(
      response({
        occurrences: [
          { job_id: 'j1', at: at(2026, 11, 10), kind: 'repeat' },
          { job_id: 'j1', at: at(2026, 11, 20), kind: 'repeat' },
        ],
      }),
    );
    const scrolled = recordScrolls();
    const { w } = await mountPage(false);
    expect(w.findAll('.agenda-row')).toHaveLength(2);
    expect(scrolled).toEqual([{ day: '2026-11-20', block: 'start' }]);
    // A poll does not scroll again.
    window.dispatchEvent(new Event('focus'));
    await flushPromises();
    expect(scrolled).toHaveLength(1);
  });

  it('a past run in the agenda carries its status chip; a legacy one reads imported', async () => {
    stubApi(
      response({
        runs: [
          run({ id: 'a', started_at: at(2026, 11, 10, 9), state: 'needs_you' }),
          run({ id: 'b', started_at: at(2026, 11, 11, 9), state: 'needs_you', legacy: true }),
        ],
      }),
    );
    const { w } = await mountPage(false);
    const chips = w.findAll('.agenda-row .status-chip');
    expect(chips.map((c) => c.text())).toEqual(['needed you', 'imported']);
    expect(chips[1]!.classes()).toContain('status-neutral');
  });

  it('opens the job from an agenda row by route name', async () => {
    stubApi(response({ occurrences: [{ job_id: 'j1', at: at(2026, 11, 20), kind: 'once' }] }));
    const { w, router } = await mountPage(false);
    expect(w.find('.agenda-row').text()).toContain('Water plants');
    await w.find('.agenda-row').trigger('click');
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('calendar-job'));
    expect(router.currentRoute.value.params.id).toBe('j1');
    expect(router.currentRoute.value.path).toBe('/calendar/jobs/j1');
  });

  it('the agenda day heading and the Upcoming group header share one style class', async () => {
    stubApi(response({ occurrences: [{ job_id: 'j1', at: at(2026, 11, 20), kind: 'once' }] }));
    const { w } = await mountPage(false);
    expect(w.find('[data-test="agenda-day-heading"]').classes()).toContain('cb-group-header');
  });

  it('a failed load says so in a banner with Retry', async () => {
    const calendar = vi.spyOn(api, 'calendar').mockRejectedValue(new Error('daemon unreachable'));
    vi.spyOn(api, 'listJobs').mockResolvedValue({ jobs: [], now: '', warnings: [] } as never);
    const { w } = await mountPage(true);
    const banner = w.find('[data-test="calendar-error"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain("Couldn't load the calendar");
    expect(banner.text()).toContain('daemon unreachable');
    calendar.mockResolvedValue(response());
    await banner.find('button').trigger('click');
    await flushPromises();
    expect(w.find('[data-test="calendar-error"]').exists()).toBe(false);
  });

  it('a lapsed session still goes to sign-in', async () => {
    vi.spyOn(api, 'calendar').mockRejectedValue(new ApiError(401, 'unauthorized', 'Sign in'));
    vi.spyOn(api, 'listJobs').mockResolvedValue({ jobs: [], now: '', warnings: [] } as never);
    const { w, router } = await mountPage(true);
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('signed-out'));
    expect(w.find('[data-test="calendar-error"]').exists()).toBe(false);
  });
});

describe('MonthGrid', () => {
  const label = () => 'Water plants';
  const mountGrid = (byDay: Map<string, unknown[]>, props: Record<string, unknown> = {}) =>
    mount(MonthGrid, {
      props: { month: { year: 2026, month: 11 }, byDay: byDay as never, label, ...props },
      global: { plugins: [Quasar] },
    });
  const e = (kind: string, state?: string, hour = 9) => ({
    at: at(2026, 11, 12, hour),
    job_id: 'j1',
    kind,
    state,
  });

  it('a cell shows the short time form, so its label keeps the room', () => {
    const local = (h: number, m: number) => new Date(2026, 10, 12, h, m).toISOString();
    expect(cellTime(local(1, 30))).toBe('1:30a');
    expect(cellTime(local(19, 30))).toBe('7:30p');
    expect(cellTime(local(12, 0))).toBe('12:00p');
    const w = mountGrid(new Map([['2026-11-12', [e('repeat', undefined, 19)]]]));
    const entry = w.find('[data-day="2026-11-12"] [data-test="day-entry"]');
    expect(entry.find('time').text()).toBe('7:00p');
    // The full time stays in the hover title.
    expect(entry.attributes('title')).toBe('7:00pm Water plants, repeats');
  });

  it('a wide cell is labelled with its day and what it holds, in words', () => {
    const w = mountGrid(
      new Map([['2026-11-12', [e('run', 'failed', 8), e('repeat', undefined, 19)]]]),
    );
    expect(w.find('[data-day="2026-11-12"]').attributes('aria-label')).toBe(
      'Thursday 12 November, 2 entries: 8:00am Water plants, failed; 7:00pm Water plants, repeats',
    );
    expect(w.find('[data-day="2026-11-14"]').attributes('aria-label')).toBe(
      'Saturday 14 November, nothing scheduled',
    );
  });

  it('a cell with 5 entries shows 3 and +2 more', () => {
    const entries = Array.from({ length: 5 }, (_, i) => e('repeat', undefined, 8 + i));
    const w = mountGrid(new Map([['2026-11-12', entries]]));
    const cell = w.find('[data-day="2026-11-12"]');
    expect(cell.findAll('[data-test="day-entry"]')).toHaveLength(3);
    expect(cell.find('[data-test="day-more"]').text()).toBe('+2 more');
  });

  it('past runs are tinted by state and future occurrences by kind', () => {
    const w = mountGrid(
      new Map([
        ['2026-11-12', [e('run', 'nothing'), e('run', 'needs_you')]],
        ['2026-11-13', [e('repeat'), e('once'), e('retry')]],
      ]),
    );
    const looks = (day: string) =>
      w
        .findAll(`[data-day="${day}"] [data-test="day-entry"]`)
        .map((p) => [
          p.classes().find((c) => c.startsWith('status-')),
          p.classes().includes('is-planned'),
        ]);
    expect(looks('2026-11-12')).toEqual([
      ['status-quiet', false],
      ['status-attention', false],
    ]);
    expect(looks('2026-11-13')).toEqual([
      ['status-accent', true],
      ['status-accent', true],
      ['status-neutral', true],
    ]);
    // The status or kind is in words too, not colour alone.
    const titles = w
      .findAll('[data-day="2026-11-13"] [data-test="day-entry"]')
      .map((p) => p.attributes('title'));
    expect(titles).toEqual([
      '9:00am Water plants, repeats',
      '9:00am Water plants, runs once',
      '9:00am Water plants, retry',
    ]);
  });

  it('a running run does not look like a repeating job', () => {
    const w = mountGrid(
      new Map([
        ['2026-11-12', [e('run', 'running')]],
        ['2026-11-13', [e('repeat')]],
      ]),
    );
    const look = (day: string) => w.find(`[data-day="${day}"] [data-test="day-entry"]`).classes();
    expect(look('2026-11-12')).not.toContain('is-planned');
    expect(look('2026-11-13')).toContain('is-planned');
    expect(look('2026-11-12').sort()).not.toEqual(look('2026-11-13').sort());
  });

  it('a legacy run never takes the attention colour', () => {
    const w = mountGrid(new Map([['2026-11-12', [e('run', 'needs_you')]]]), {
      isLegacy: () => true,
    });
    const entry = w.find('[data-day="2026-11-12"] [data-test="day-entry"]');
    expect(entry.classes()).toContain('status-neutral');
    expect(entry.attributes('title')).toContain('imported');
  });

  it('compact cells show up to four dots and say what they hold', () => {
    const entries = Array.from({ length: 5 }, (_, i) => e('repeat', undefined, 8 + i));
    const w = mountGrid(
      new Map([
        ['2026-11-12', entries],
        ['2026-11-13', [e('run', 'nothing')]],
      ]),
      { compact: true },
    );
    expect(w.findAll('[data-day="2026-11-12"] [data-test="day-dot"]')).toHaveLength(4);
    expect(w.find('[data-day="2026-11-12"]').attributes('aria-label')).toBe(
      'Thursday 12 November, 5 entries',
    );
    expect(w.find('[data-day="2026-11-13"]').attributes('aria-label')).toBe(
      'Friday 13 November, 1 entry',
    );
    expect(w.find('[data-day="2026-11-14"]').attributes('aria-label')).toBe(
      'Saturday 14 November, nothing scheduled',
    );
  });

  it('marks today and the selected day, and emits the day tapped', async () => {
    const w = mountGrid(new Map(), { selected: '2026-11-20' });
    expect(w.find('[data-day="2026-11-15"]').attributes('aria-current')).toBe('date');
    expect(w.find('[data-day="2026-11-20"]').attributes('aria-pressed')).toBe('true');
    expect(w.find('[data-day="2026-11-21"]').attributes('aria-pressed')).toBe('false');
    await w.find('[data-day="2026-11-21"]').trigger('click');
    expect(w.emitted('select')).toEqual([['2026-11-21']]);
  });
});
