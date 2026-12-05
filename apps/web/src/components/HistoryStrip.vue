<template>
  <!-- Oldest on the left, newest on the right. -->
  <div v-if="states.length" class="history-strip" role="img" :aria-label="summary">
    <span
      v-for="(cell, i) in cells"
      :key="i"
      class="cell"
      :class="`status-${cell.token}`"
      :data-state="cell.state"
      :title="cell.label"
    />
  </div>
  <p v-else class="history-strip history-strip--empty cb-caption">No runs yet.</p>
</template>

<script setup lang="ts">
import type { RunState } from '@cronbot/protocol';
import { computed } from 'vue';
import { STATUS } from '../outcomes';

const props = defineProps<{
  /** The most recent outcomes, newest first, as `jobRunsSummary` returns them. */
  states: RunState[];
}>();

const cells = computed(() => props.states.map((state) => ({ state, ...STATUS[state] })).reverse());
const summary = computed(
  () =>
    `Last ${props.states.length} runs, oldest first: ${cells.value.map((c) => c.label).join(', ')}`,
);
</script>

<style scoped>
.history-strip {
  display: flex;
  align-items: center;
  gap: 2px;
  min-height: 20px;
  margin: 0;
}
.cell {
  flex: none;
  width: 8px;
  height: 20px;
  border-radius: 2px;
  background: var(--cb-status);
}
</style>
