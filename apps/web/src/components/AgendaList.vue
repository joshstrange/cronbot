<template>
  <div class="agenda" data-test="agenda">
    <section v-for="day in days" :key="day.key" class="agenda-day">
      <h2
        :id="`agenda-day-${day.key}`"
        class="agenda-day__heading cb-section"
        :data-day="day.key"
        data-test="agenda-day-heading"
      >
        {{ day.heading }}
      </h2>
      <ul v-if="day.entries.length" class="agenda-day__rows">
        <li v-for="(e, i) in day.entries" :key="`${e.job_id}-${e.at}-${i}`">
          <router-link
            :to="{ name: 'job', params: { id: e.job_id } }"
            class="agenda-row"
            data-test="agenda-row"
          >
            <!-- The day is the section's heading, so the time column never repeats it. -->
            <TimeCell :at="e.at" :show-day="false" />
            <span class="agenda-row__main">
              <span class="agenda-row__label cb-row-title">{{ label(e.job_id) }}</span>
              <span v-if="e.look.planned" class="cb-caption">{{ sentence(e.look.word) }}</span>
            </span>
            <StatusChip v-if="e.kind === 'run'" :state="e.state ?? null" :legacy="e.legacy" />
          </router-link>
        </li>
      </ul>
      <p v-else class="agenda-day__none cb-caption">Nothing scheduled on this day.</p>
    </section>
    <EmptyState v-if="days.length === 0" icon="event_available" text="Nothing scheduled." />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { dayHeading, entryLook } from '../calendarView';
import { localDayKey, type Entry } from '../stores/calendar';
import EmptyState from './ui/EmptyState.vue';
import StatusChip from './ui/StatusChip.vue';
import TimeCell from './ui/TimeCell.vue';

const props = defineProps<{
  byDay: Map<string, Entry[]>;
  label: (jobId: string) => string;
  /** One day only (the day chosen in Month): shown even when it has nothing. */
  only?: string | null;
  /** Whether a run entry was imported from claude-reminders. */
  isLegacy?: (e: Entry) => boolean;
}>();

const sentence = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

const days = computed(() => {
  // Recomputed whenever the data is, so "Today" moves on at midnight with the next poll.
  const today = localDayKey(new Date());
  const keys = props.only
    ? [props.only]
    : [...props.byDay.keys()].sort((a, b) => a.localeCompare(b));
  return keys.map((key) => ({
    key,
    heading: dayHeading(key, today),
    entries: (props.byDay.get(key) ?? []).map((e) => {
      const legacy = props.isLegacy?.(e) ?? false;
      return { ...e, legacy, look: entryLook(e, legacy) };
    }),
  }));
});
</script>

<style scoped>
.agenda-day__heading {
  position: sticky;
  /* Below whatever the page keeps stuck above the list. */
  top: var(--cal-sticky-top, 0px);
  z-index: 1;
  margin: 0;
  padding: 14px var(--cb-gutter) 6px;
  background: var(--cb-surface);
  scroll-margin-top: var(--cal-sticky-top, 0px);
}
.agenda-day__rows {
  margin: 0;
  padding: 0;
  list-style: none;
}
.agenda-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 56px;
  padding: 8px var(--cb-gutter);
  border-bottom: 1px solid var(--cb-line);
  color: var(--cb-text);
  text-decoration: none;
  transition: background-color 120ms ease;
}
.agenda-row:hover {
  background: var(--cb-raised);
}
.agenda-row:focus-visible {
  outline-offset: -2px;
}
.agenda-row__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}
.agenda-row__label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agenda-day__none {
  margin: 0;
  padding: 4px var(--cb-gutter) 16px;
}
</style>
