<template>
  <div
    ref="root"
    class="calendar"
    :class="wide ? 'calendar--wide' : 'calendar--phone'"
    :style="topHeight ? { '--cal-top-h': `${topHeight}px` } : undefined"
    data-test="calendar"
  >
    <!-- Stays at the top: stuck above the scroll on phones, above the panes on wide screens. -->
    <div ref="topArea" class="calendar__top">
      <PageHeader title="Calendar">
        <template #actions>
          <div class="segmented" role="group" aria-label="View" data-test="view-toggle">
            <button
              v-for="o in VIEWS"
              :key="o.value"
              type="button"
              class="segmented__option"
              :aria-pressed="view === o.value ? 'true' : 'false'"
              @click="choose(o.value)"
            >
              {{ o.label }}
            </button>
          </div>
        </template>
      </PageHeader>
      <div class="calendar__bar">
        <q-btn
          outline
          no-caps
          label="Today"
          class="calendar__today"
          data-test="today"
          @click="goToday"
        />
        <q-btn
          flat
          round
          icon="chevron_left"
          aria-label="Previous month"
          class="calendar__step"
          @click="step(-1)"
        />
        <q-btn
          flat
          round
          icon="chevron_right"
          aria-label="Next month"
          class="calendar__step"
          @click="step(1)"
        />
        <h2 class="calendar__month cb-section" data-test="month-title" aria-live="polite">
          {{ title }}
        </h2>
      </div>
    </div>

    <div v-if="loadError" class="calendar__error" role="alert" data-test="calendar-error">
      <q-icon name="error_outline" size="20px" class="calendar__error-icon" />
      <span class="calendar__error-text">
        <strong>Couldn't load the calendar.</strong> {{ loadError }}
      </span>
      <q-btn flat no-caps label="Retry" class="calendar__retry" @click="retry" />
    </div>

    <!-- Month: the grid, and the chosen day's entries beside it (wide) or below it (phone). -->
    <div v-if="view === 'month'" class="calendar__body calendar__body--month">
      <div class="calendar__grid-pane" data-pane="grid">
        <q-linear-progress
          v-if="loading"
          indeterminate
          class="calendar__progress"
          data-test="calendar-loading"
        />
        <MonthGrid
          :month="month"
          :by-day="store.byDay"
          :label="store.label"
          :selected="selected"
          :compact="!wide"
          :is-legacy="isLegacy"
          @select="selectDay"
        />
      </div>
      <section ref="dayPane" class="calendar__day-pane" data-pane="day" aria-label="Chosen day">
        <EmptyState v-if="!selected" icon="touch_app" text="Choose a day to see what runs on it." />
        <AgendaList
          v-else-if="store.data"
          :by-day="store.byDay"
          :label="store.label"
          :only="selected"
          :is-legacy="isLegacy"
        />
        <div v-else-if="loading" class="calendar__skeleton" aria-hidden="true">
          <q-skeleton v-for="n in 3" :key="n" type="text" class="calendar__skeleton-line" />
        </div>
      </section>
    </div>

    <!-- Agenda: every day with entries, under sticky day headings. -->
    <div v-else ref="agendaPane" class="calendar__body calendar__body--agenda" data-pane="agenda">
      <div
        v-if="loading"
        class="calendar__skeleton"
        role="status"
        aria-label="Loading the calendar"
        data-test="calendar-loading"
      >
        <q-skeleton type="text" width="96px" class="calendar__skeleton-heading" />
        <div v-for="n in 5" :key="n" class="calendar__skeleton-row">
          <q-skeleton type="text" width="56px" />
          <q-skeleton type="text" class="calendar__skeleton-line" />
        </div>
      </div>
      <AgendaList
        v-else-if="store.data"
        :by-day="store.byDay"
        :label="store.label"
        :is-legacy="isLegacy"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ApiError } from '@cronbot/client';
import { useQuasar } from 'quasar';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { monthTitle } from '../calendarView';
import AgendaList from '../components/AgendaList.vue';
import MonthGrid from '../components/MonthGrid.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import PageHeader from '../components/ui/PageHeader.vue';
import { usePolling } from '../composables/usePolling';
import { useSessionStore } from '../stores/session';
import { localDayKey, useCalendarStore, type Entry, type VisibleMonth } from '../stores/calendar';

type View = 'month' | 'agenda';
const VIEW_KEY = 'cronbot.calendar.view';
const VIEWS: ReadonlyArray<{ label: string; value: View }> = [
  { label: 'Month', value: 'month' },
  { label: 'Agenda', value: 'agenda' },
];

/** The view chosen before, if any. An old "both" counts as no choice. */
function readView(): View | null {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    if (v === 'month' || v === 'agenda') return v;
  } catch {
    // Storage blocked or unavailable: fall back to the default.
  }
  return null;
}

function currentMonth(): VisibleMonth {
  const t = new Date();
  return { year: t.getFullYear(), month: t.getMonth() + 1 };
}

const $q = useQuasar();
const store = useCalendarStore();
const session = useSessionStore();

/** Quasar's md breakpoint starts at 1024 px. */
const wide = computed(() => $q.screen.gt.sm);
const chosen = ref<View | null>(readView());
/** Until one is chosen: Agenda on phones, Month on wide screens. */
const view = computed<View>(() => chosen.value ?? (wide.value ? 'month' : 'agenda'));

const month = ref<VisibleMonth>(currentMonth());
const selected = ref<string | null>(localDayKey(new Date()));
const title = computed(() => monthTitle(month.value.year, month.value.month));

const root = ref<HTMLElement | null>(null);
const topArea = ref<HTMLElement | null>(null);
const dayPane = ref<HTMLElement | null>(null);
const agendaPane = ref<HTMLElement | null>(null);

// The agenda opens at today in the current month and at the top of any other: on first load, on
// switching to it, on a new month and on Today. A poll of the same month never moves it.
let pendingScroll = true;

/** Runs imported from claude-reminders: the store's entries do not carry the flag. */
const legacyRuns = computed(
  () =>
    new Set(
      (store.data?.runs ?? []).filter((r) => r.legacy).map((r) => `${r.job_id}@${r.started_at}`),
    ),
);
const isLegacy = (e: Entry) => e.kind === 'run' && legacyRuns.value.has(`${e.job_id}@${e.at}`);

// A failed load is a banner with Retry, not a toast every poll. A lapsed session still goes to
// sign-in through the polling's error handler.
const loadError = ref<string | null>(null);
const loading = computed(() => store.data === null && !loadError.value);

async function load(): Promise<void> {
  try {
    await store.load(month.value);
    loadError.value = null;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) throw e;
    loadError.value = e instanceof Error ? e.message : String(e);
  }
}

const { refresh } = usePolling(load);

function reload(): void {
  refresh().catch((e) => session.handleError(e));
}

function retry(): void {
  loadError.value = null;
  reload();
}

function choose(v: View): void {
  if (v === 'agenda' && view.value !== 'agenda') pendingScroll = true;
  chosen.value = v;
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {
    // Not remembered; the control still works.
  }
}

function step(delta: number): void {
  const d = new Date(month.value.year, month.value.month - 1 + delta, 1);
  month.value = { year: d.getFullYear(), month: d.getMonth() + 1 };
  selected.value = null;
  pendingScroll = true;
  reload();
}

function goToday(): void {
  const now = currentMonth();
  const moved = now.year !== month.value.year || now.month !== month.value.month;
  month.value = now;
  selected.value = localDayKey(new Date());
  pendingScroll = true;
  if (moved) reload();
  else void nextTick(settleScroll);
}

async function selectDay(day: string): Promise<void> {
  selected.value = day;
  await nextTick();
  if (wide.value) {
    // The side list is its own scroll: a new day starts at its top.
    if (dayPane.value) dayPane.value.scrollTop = 0;
    return;
  }
  // Phones: the day's entries sit below the grid; bring their heading into view.
  document.getElementById(`agenda-day-${day}`)?.scrollIntoView?.({ block: 'nearest' });
}

function settleScroll(): void {
  if (!pendingScroll || view.value !== 'agenda' || !store.data) return;
  pendingScroll = false;
  const now = currentMonth();
  if (now.year === month.value.year && now.month === month.value.month) {
    const today = localDayKey(new Date());
    const next = [...store.byDay.keys()].filter((k) => k >= today).sort()[0];
    const heading = next && document.getElementById(`agenda-day-${next}`);
    if (heading) {
      heading.scrollIntoView?.({ block: 'start' });
      return;
    }
  }
  const scroller = wide.value
    ? agendaPane.value
    : root.value?.closest<HTMLElement>('[data-scroll-root]');
  if (scroller) scroller.scrollTop = 0;
}

onMounted(settleScroll);
watch([view, () => store.data], settleScroll, { flush: 'post' });

// On phones the agenda's day headings stick just under the header and month bar. Their height
// is measured, so a safe-area inset or a larger text size never hides a heading under them.
const topHeight = ref<number | null>(null);
let topObserver: ResizeObserver | undefined;
onMounted(() => {
  if (!topArea.value || typeof ResizeObserver === 'undefined') return;
  topObserver = new ResizeObserver(() => {
    topHeight.value = topArea.value?.offsetHeight || null;
  });
  topObserver.observe(topArea.value);
});
onUnmounted(() => topObserver?.disconnect());
</script>

<style scoped>
.calendar {
  /* The day headings stick below whatever stays stuck above them. */
  --cal-bar-h: 52px;
  background: var(--cb-surface);
}

/* Phones: the page area is the one scroll; the header and month bar stay stuck at its top. */
.calendar--phone {
  --cal-sticky-top: var(--cal-top-h, calc(var(--cb-page-header-h) + var(--cal-bar-h)));
  min-height: 100%;
}
.calendar--phone .calendar__top {
  position: sticky;
  top: 0;
  z-index: 3;
}

/* Wide: the page fills the page area; the grid, the day list and the agenda each scroll. */
.calendar--wide {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.calendar--wide .calendar__top,
.calendar--wide .calendar__error {
  flex: none;
}
.calendar--wide .calendar__body {
  flex: 1;
  min-height: 0;
}

.calendar__top {
  background: var(--cb-surface);
}
.calendar__bar {
  display: flex;
  align-items: center;
  gap: 4px;
  height: var(--cal-bar-h);
  padding: 0 16px;
  background: var(--cb-surface);
  box-shadow: 0 1px 0 var(--cb-line);
}
.calendar__today {
  min-height: 44px;
  margin-right: 4px;
  padding: 0 14px;
}
.calendar__step {
  width: 44px;
  height: 44px;
  color: var(--cb-muted);
}
.calendar__step:hover {
  color: var(--cb-text);
}
.calendar__month {
  margin: 0 0 0 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Segmented control: the chosen option sits raised on a recessed track. Each option is a full
   44 px target; the track's inset is drawn as a ring in the track colour. */
.segmented {
  display: inline-flex;
  border-radius: var(--cb-radius-control);
  background: var(--cb-raised);
}
.segmented__option {
  min-width: 68px;
  min-height: 44px;
  margin: 0;
  padding: 0 14px;
  border: 0;
  border-radius: var(--cb-radius-control);
  background: transparent;
  color: var(--cb-muted);
  font: inherit;
  font-size: 14px;
  font-weight: 560;
  cursor: pointer;
  transition:
    background-color 120ms ease,
    color 120ms ease;
}
.segmented__option:hover {
  color: var(--cb-text);
}
.segmented__option[aria-pressed='true'] {
  background: var(--cb-surface);
  color: var(--cb-text);
  box-shadow:
    inset 0 0 0 3px var(--cb-raised),
    inset 0 0 0 4px var(--cb-line);
}

.calendar__error {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 8px 8px 16px;
  border-bottom: 1px solid var(--cb-line);
  background: var(--cb-danger-tint);
  color: var(--cb-text);
}
.calendar__error-icon {
  flex: none;
  color: var(--cb-danger);
}
.calendar__error-text {
  flex: 1;
  min-width: 0;
}
.calendar__retry {
  flex: none;
  min-height: 44px;
  color: var(--cb-accent);
}

.calendar__grid-pane {
  position: relative;
}
.calendar__progress {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 1;
}

/* Month, phones: the grid, then the chosen day under it. */
.calendar--phone .calendar__day-pane {
  border-top: 1px solid var(--cb-line);
  padding-bottom: 16px;
}

/* Month, wide: the grid fills the space; the chosen day is a list beside it. */
.calendar--wide .calendar__body--month {
  display: flex;
}
.calendar--wide .calendar__grid-pane {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.calendar--wide .calendar__day-pane {
  flex: none;
  width: 320px;
  overflow-y: auto;
  overscroll-behavior: contain;
  border-left: 1px solid var(--cb-line);
}
@media (min-width: 1280px) {
  .calendar--wide .calendar__day-pane {
    width: 360px;
  }
}

/* Agenda, wide: one column of readable width in its own scroll. */
.calendar--wide .calendar__body--agenda {
  overflow-y: auto;
  overscroll-behavior: contain;
}
.calendar--wide .calendar__body--agenda > .agenda,
.calendar--wide .calendar__body--agenda > .calendar__skeleton {
  max-width: 760px;
  margin: 0 auto;
}

.calendar__skeleton {
  padding: 14px 16px;
}
.calendar__skeleton-heading {
  margin-bottom: 8px;
}
.calendar__skeleton-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 56px;
  border-bottom: 1px solid var(--cb-line);
}
.calendar__skeleton-line {
  flex: 1;
}
</style>
