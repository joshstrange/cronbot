<template>
  <div class="month-grid" :class="{ 'month-grid--compact': compact }">
    <div class="month-grid__head" aria-hidden="true">
      <span v-for="d in WEEKDAYS" :key="d" class="month-grid__weekday">{{ d }}</span>
    </div>
    <div class="month-grid__days" :style="{ '--weeks': cells.length / 7 }">
      <button
        v-for="cell in cells"
        :key="cell.key"
        type="button"
        class="cell"
        :class="{ 'is-outside': !cell.inMonth, 'is-today': cell.isToday }"
        :data-day="cell.key"
        :aria-pressed="cell.key === selected ? 'true' : 'false'"
        :aria-current="cell.isToday ? 'date' : undefined"
        :aria-label="compact ? cell.summary : cell.fullSummary"
        @click="emit('select', cell.key)"
      >
        <span class="cell__num">{{ cell.num }}</span>

        <!-- Phones: a dot per entry, up to four; the label says what the day holds. -->
        <span v-if="compact" class="cell__dots">
          <span
            v-for="(e, i) in cell.entries.slice(0, MAX_DOTS)"
            :key="i"
            class="cell__dot"
            :class="[`status-${e.look.token}`, { 'is-planned': e.look.planned }]"
            data-test="day-dot"
          />
        </span>

        <!-- Wide: up to three entries as text, then how many more. -->
        <template v-else>
          <span
            v-for="(e, i) in cell.entries.slice(0, MAX_ENTRIES)"
            :key="i"
            class="cell__entry"
            :class="[`status-${e.look.token}`, { 'is-planned': e.look.planned }]"
            :title="`${e.fullTime} ${e.label}, ${e.look.word}`"
            data-test="day-entry"
          >
            <time class="cell__time" :datetime="e.at">{{ e.time }}</time> {{ e.label }}
          </span>
          <span v-if="cell.entries.length > MAX_ENTRIES" class="cell__more" data-test="day-more"
            >+{{ cell.entries.length - MAX_ENTRIES }} more</span
          >
        </template>
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { cellTime, entryLook, longDay } from '../calendarView';
import { formatTime } from '../format';
import { gridRange, localDayKey, type Entry, type VisibleMonth } from '../stores/calendar';

const MAX_ENTRIES = 3;
const MAX_DOTS = 4;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const props = defineProps<{
  month: VisibleMonth;
  byDay: Map<string, Entry[]>;
  label: (jobId: string) => string;
  selected?: string | null;
  /** Phones: dots instead of text. */
  compact?: boolean;
  /** Whether a run entry was imported from claude-reminders. */
  isLegacy?: (e: Entry) => boolean;
}>();
const emit = defineEmits<{ select: [day: string] }>();

function summary(key: string, count: number): string {
  const what = count === 0 ? 'nothing scheduled' : count === 1 ? '1 entry' : `${count} entries`;
  return `${longDay(key)}, ${what}`;
}

const cells = computed(() => {
  const { from, to } = gridRange(props.month);
  const today = localDayKey(new Date());
  const out = [];
  const [fy, fm, fd] = from.split('-').map(Number) as [number, number, number];
  for (let d = new Date(fy, fm - 1, fd); localDayKey(d) <= to; d.setDate(d.getDate() + 1)) {
    const key = localDayKey(d);
    const entries = (props.byDay.get(key) ?? []).map((e) => ({
      at: e.at,
      time: cellTime(e.at),
      fullTime: formatTime(e.at),
      label: props.label(e.job_id),
      look: entryLook(e, props.isLegacy?.(e) ?? false),
    }));
    out.push({
      key,
      num: d.getDate(),
      inMonth: d.getMonth() === props.month.month - 1,
      isToday: key === today,
      entries,
      summary: summary(key, entries.length),
      // Wide cells show their entries as text, which the button's label would hide: say them too.
      fullSummary: entries.length
        ? `${summary(key, entries.length)}: ${entries
            .map((e) => `${e.fullTime} ${e.label}, ${e.look.word}`)
            .join('; ')}`
        : summary(key, 0),
    });
  }
  return out;
});
</script>

<style scoped>
.month-grid {
  display: flex;
  flex-direction: column;
  min-height: 100%;
}
.month-grid__head,
.month-grid__days {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
}
.month-grid__weekday {
  padding: 6px 8px;
  font-size: 12px;
  line-height: 16px;
  font-weight: 550;
  color: var(--cb-muted);
}
.month-grid__days {
  flex: 1;
  grid-template-rows: repeat(var(--weeks), minmax(112px, 1fr));
  border-top: 1px solid var(--cb-line);
}

/* A day: one button, so a tap anywhere on it selects the day. */
.cell {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 2px;
  min-width: 0;
  min-height: 44px;
  margin: 0;
  padding: 4px 4px 6px;
  border: 0;
  border-right: 1px solid var(--cb-line);
  border-bottom: 1px solid var(--cb-line);
  border-radius: 0;
  background: var(--cb-surface);
  color: var(--cb-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.cell:nth-child(7n) {
  border-right: 0;
}
.cell:hover {
  background: var(--cb-raised);
}
.cell:focus-visible {
  outline-offset: -2px;
}
.cell[aria-pressed='true'] {
  background: var(--cb-raised);
  box-shadow: inset 0 0 0 2px var(--cb-accent);
}

.cell__num {
  display: grid;
  place-items: center;
  align-self: flex-start;
  min-width: 24px;
  height: 24px;
  padding: 0 4px;
  border-radius: 999px;
  font-size: 13px;
  line-height: 18px;
  font-weight: 550;
  font-variant-numeric: tabular-nums;
}
.cell.is-outside .cell__num {
  color: var(--cb-muted);
  font-weight: 400;
}
.cell.is-today .cell__num {
  background: var(--cb-accent);
  color: var(--cb-on-accent);
  font-weight: 650;
}

/* Wide: entries as text. A run that happened is filled with its status tint; a planned one is
   outlined in its kind's colour. */
.cell__entry {
  display: block;
  overflow: hidden;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--cb-status-tint);
  color: color-mix(in srgb, var(--cb-status) 78%, var(--cb-text));
  font-size: 12.5px;
  line-height: 18px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.cell__entry.is-planned {
  background: transparent;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--cb-status) 45%, var(--cb-surface));
  color: var(--cb-text);
}
.cell__time {
  font-weight: 600;
}
.cell.is-outside .cell__entry {
  opacity: 0.7;
}
.cell__more {
  padding: 0 6px;
  font-size: 12.5px;
  line-height: 18px;
  font-weight: 550;
  color: var(--cb-muted);
}

/* Phones: a compact grid of dots. */
.month-grid--compact .month-grid__weekday {
  padding: 6px 0;
  text-align: center;
}
.month-grid--compact .month-grid__days {
  grid-template-rows: none;
  grid-auto-rows: minmax(52px, auto);
}
.month-grid--compact .cell {
  align-items: center;
  gap: 4px;
  padding: 4px 2px 6px;
}
.month-grid--compact .cell__num {
  align-self: center;
}
.cell__dots {
  display: flex;
  justify-content: center;
  gap: 3px;
  min-height: 6px;
}
.cell__dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--cb-status);
}
.cell__dot.is-planned {
  background: transparent;
  box-shadow: inset 0 0 0 1.5px var(--cb-status);
}
</style>
