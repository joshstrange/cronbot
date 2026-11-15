<template>
  <q-list separator>
    <template v-for="day in days" :key="day.key">
      <q-item-label header :id="`agenda-day-${day.key}`" :data-day="day.key">
        {{ formatDay(day.entries[0]!.at) }}
      </q-item-label>
      <q-item
        v-for="(e, i) in day.entries"
        :key="`${e.job_id}-${e.at}-${i}`"
        clickable
        class="agenda-row"
        @click="router.push({ name: 'job', params: { id: e.job_id } })"
      >
        <q-item-section side>{{ formatTime(e.at) }}</q-item-section>
        <q-item-section side>{{ e.kind === 'once' ? '1' : '↻' }}</q-item-section>
        <q-item-section>{{ label(e.job_id) }}</q-item-section>
        <q-item-section v-if="e.kind === 'run'" side>
          <OutcomeChip :state="e.state ?? null" />
        </q-item-section>
      </q-item>
    </template>
    <q-item v-if="days.length === 0"><q-item-section>Nothing scheduled.</q-item-section></q-item>
  </q-list>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { formatDay, formatTime } from '../format';
import type { Entry } from '../stores/calendar';
import OutcomeChip from './OutcomeChip.vue';

const props = defineProps<{
  byDay: Map<string, Entry[]>;
  label: (jobId: string) => string;
  /** Restrict to these day keys (Month view lists one day). */
  only?: string | null;
}>();

const router = useRouter();

const days = computed(() =>
  [...props.byDay.entries()]
    .filter(([key]) => !props.only || key === props.only)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, entries]) => ({ key, entries })),
);
</script>
