<template>
  <q-page padding>
    <div class="row items-center q-mb-sm">
      <q-btn flat round dense icon="chevron_left" aria-label="Previous month" @click="step(-1)" />
      <div class="text-h6 col text-center">{{ title }}</div>
      <q-btn flat round dense icon="chevron_right" aria-label="Next month" @click="step(1)" />
    </div>
    <q-btn-toggle
      v-model="view"
      class="q-mb-md"
      no-caps
      dense
      :options="[
        { label: 'Both', value: 'both' },
        { label: 'Month', value: 'month' },
        { label: 'Agenda', value: 'agenda' },
      ]"
    />
    <q-linear-progress
      v-if="store.data === null"
      indeterminate
      class="q-mb-sm"
      data-test="calendar-loading"
    />
    <MonthGrid
      v-if="view !== 'agenda'"
      :month="month"
      :by-day="store.byDay"
      :selected="selected"
      @select="selectDay"
    />
    <AgendaList
      v-if="view === 'agenda' || view === 'both'"
      ref="agenda"
      class="q-mt-md"
      :by-day="store.byDay"
      :label="store.label"
    />
    <AgendaList
      v-else-if="selected"
      class="q-mt-md"
      :by-day="store.byDay"
      :label="store.label"
      :only="selected"
    />
  </q-page>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import AgendaList from '../components/AgendaList.vue';
import MonthGrid from '../components/MonthGrid.vue';
import { usePolling } from '../composables/usePolling';
import { useSessionStore } from '../stores/session';
import { useCalendarStore, type VisibleMonth } from '../stores/calendar';

type View = 'both' | 'month' | 'agenda';
const VIEW_KEY = 'cronbot.calendar.view';

function readView(): View {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    if (v === 'month' || v === 'agenda' || v === 'both') return v;
  } catch {
    // Storage blocked or unavailable: fall back to the default.
  }
  return 'both';
}

const store = useCalendarStore();
const today = new Date();
const month = ref<VisibleMonth>({ year: today.getFullYear(), month: today.getMonth() + 1 });
const view = ref<View>(readView());
const selected = ref<string | null>(null);

watch(view, (v) => {
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {
    // Not remembered; the toggle still works.
  }
});

const title = computed(() =>
  new Date(month.value.year, month.value.month - 1, 1).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  }),
);

const { refresh } = usePolling(() => store.load(month.value));

function step(delta: number): void {
  const d = new Date(month.value.year, month.value.month - 1 + delta, 1);
  month.value = { year: d.getFullYear(), month: d.getMonth() + 1 };
  selected.value = null;
  refresh().catch((e) => useSessionStore().handleError(e));
}

/** Scrolls to the day's header, or the next day that has entries. */
async function selectDay(day: string): Promise<void> {
  selected.value = day;
  if (view.value === 'month') return;
  await nextTick();
  const next = [...store.byDay.keys()].filter((k) => k >= day).sort()[0];
  if (next) document.getElementById(`agenda-day-${next}`)?.scrollIntoView?.({ block: 'start' });
}
</script>
