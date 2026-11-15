<template>
  <!-- Oldest on the left, newest on the right. -->
  <div class="history-strip row no-wrap items-center" role="img" :aria-label="summary">
    <span
      v-for="(state, i) in oldestFirst"
      :key="i"
      class="cell"
      :class="`bg-${LOOKS[state].color}`"
      :data-state="state"
      :title="LOOKS[state].label"
    />
    <span v-if="!states.length" class="text-caption text-grey">No runs yet.</span>
  </div>
</template>

<script setup lang="ts">
import type { RunState } from '@cronbot/protocol';
import { computed } from 'vue';

/** The most recent outcomes, newest first, as `jobRunsSummary` returns them. */
const props = defineProps<{ states: RunState[] }>();

// The same words and colours as OutcomeChip.
const LOOKS: Record<RunState, { label: string; color: string }> = {
  nothing: { label: 'quiet', color: 'green' },
  needs_you: { label: 'needed you', color: 'orange' },
  snoozed: { label: 'snoozed', color: 'grey' },
  no_report: { label: 'no report', color: 'red' },
  degraded: { label: 'degraded', color: 'red' },
  failed: { label: 'failed', color: 'red' },
  skipped: { label: 'skipped', color: 'grey' },
  running: { label: 'running', color: 'blue' },
};

const oldestFirst = computed(() => [...props.states].reverse());
const summary = computed(
  () =>
    `Last ${props.states.length} runs: ${oldestFirst.value.map((s) => LOOKS[s].label).join(', ')}`,
);
</script>

<style scoped>
.history-strip {
  gap: 2px;
  min-height: 18px;
}
.cell {
  width: 8px;
  height: 18px;
  border-radius: 2px;
}
</style>
