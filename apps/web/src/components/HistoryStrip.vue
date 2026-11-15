<template>
  <!-- Oldest on the left, newest on the right. -->
  <div class="history-strip row no-wrap items-center" role="img" :aria-label="summary">
    <span
      v-for="(state, i) in oldestFirst"
      :key="i"
      class="cell"
      :class="`bg-${OUTCOMES[state].color}`"
      :data-state="state"
      :title="OUTCOMES[state].label"
    />
    <span v-if="!states.length" class="text-caption text-grey">No runs yet.</span>
  </div>
</template>

<script setup lang="ts">
import type { RunState } from '@cronbot/protocol';
import { computed } from 'vue';
import { OUTCOMES } from '../outcomes';

/** The most recent outcomes, newest first, as `jobRunsSummary` returns them. */
const props = defineProps<{ states: RunState[] }>();

const oldestFirst = computed(() => [...props.states].reverse());
const summary = computed(
  () =>
    `Last ${props.states.length} runs: ${oldestFirst.value.map((s) => OUTCOMES[s].label).join(', ')}`,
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
