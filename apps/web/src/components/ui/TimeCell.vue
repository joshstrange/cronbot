<template>
  <div class="time-cell">
    <time class="cb-time" :datetime="at">{{ formatTime(at) }}</time>
    <span v-if="dayShown" class="cb-caption">{{ formatDay(at) }}</span>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { formatDay, formatTime } from '../../format';

const props = withDefaults(
  defineProps<{
    /** The instant to show. */
    at: string;
    /** The clock to compare with: by default the day shows only when `at` is another local day. */
    now?: string | undefined;
    /**
     * Whether to show the day under the time. Unset: only when `at` falls on another local day than
     * `now`. A list whose group heading already names the day sets it explicitly.
     */
    showDay?: boolean | undefined;
  }>(),
  // Unset, not false: Vue would otherwise cast a missing boolean prop to false.
  { now: undefined, showDay: undefined },
);

const dayShown = computed(() => {
  if (props.showDay !== undefined) return props.showDay;
  const now = props.now ?? new Date().toISOString();
  return new Date(props.at).toDateString() !== new Date(now).toDateString();
});
</script>

<style scoped>
.time-cell {
  display: flex;
  flex-direction: column;
  flex: none;
  min-width: 5rem;
}
.time-cell .cb-caption {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.cb-time {
  white-space: nowrap;
}
</style>
