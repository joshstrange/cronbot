<template>
  <div class="month-grid">
    <div v-for="d in WEEKDAYS" :key="d" class="head text-caption text-grey">{{ d }}</div>
    <div
      v-for="cell in cells"
      :key="cell.key"
      class="cell"
      :class="{ outside: !cell.inMonth, selected: cell.key === selected }"
      :data-day="cell.key"
      @click="emit('select', cell.key)"
    >
      <div class="num text-caption">{{ cell.num }}</div>
      <span
        v-for="(e, i) in cell.shown"
        :key="i"
        class="pill"
        :class="`bg-${pillColor(e)}`"
        :title="e.kind"
      />
      <span v-if="cell.more > 0" class="more text-caption">+{{ cell.more }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { RunState } from '@cronbot/protocol';
import { computed } from 'vue';
import { gridRange, localDayKey, type Entry, type VisibleMonth } from '../stores/calendar';

const MAX_PILLS = 3;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const props = defineProps<{
  month: VisibleMonth;
  byDay: Map<string, Entry[]>;
  selected?: string | null;
}>();
const emit = defineEmits<{ select: [day: string] }>();

const RUN_COLOURS: Partial<Record<RunState, string>> = {
  nothing: 'green',
  needs_you: 'orange',
  running: 'blue',
  no_report: 'red',
  degraded: 'red',
  failed: 'red',
};
const KIND_COLOURS = { repeat: 'blue', once: 'purple', retry: 'grey' } as const;

/** Past runs colour by state (quiet green, needed you orange), future occurrences by kind. */
function pillColor(e: Entry): string {
  if (e.kind === 'run') return (e.state && RUN_COLOURS[e.state]) || 'grey';
  return KIND_COLOURS[e.kind];
}

const cells = computed(() => {
  const { from, to } = gridRange(props.month);
  const out = [];
  const [fy, fm, fd] = from.split('-').map(Number) as [number, number, number];
  for (let d = new Date(fy, fm - 1, fd); localDayKey(d) <= to; d.setDate(d.getDate() + 1)) {
    const key = localDayKey(d);
    const entries = props.byDay.get(key) ?? [];
    out.push({
      key,
      num: d.getDate(),
      inMonth: d.getMonth() === props.month.month - 1,
      shown: entries.slice(0, MAX_PILLS),
      more: Math.max(0, entries.length - MAX_PILLS),
    });
  }
  return out;
});
</script>

<style scoped>
.month-grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 2px;
}
.head {
  text-align: center;
}
.cell {
  min-height: 64px;
  padding: 2px;
  border: 1px solid rgba(128, 128, 128, 0.25);
  border-radius: 4px;
  cursor: pointer;
}
.cell.outside {
  opacity: 0.45;
}
.cell.selected {
  border-color: var(--q-primary);
}
.pill {
  display: block;
  height: 6px;
  margin: 2px 0;
  border-radius: 3px;
}
</style>
