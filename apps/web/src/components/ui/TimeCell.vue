<template>
  <div class="time-cell">
    <time class="cb-time" :datetime="at">{{ formatTime(at) }}</time>
    <span v-if="!sameDay" class="cb-caption">{{ formatDay(at) }}</span>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { formatDay, formatTime } from '../../format';

const props = defineProps<{
  /** The instant to show. */
  at: string;
  /** The clock to compare with: the day shows only when `at` falls on another local day. */
  now: string;
}>();

const sameDay = computed(
  () => new Date(props.at).toDateString() === new Date(props.now).toDateString(),
);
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
