<template>
  <div class="preset-chips" role="group" aria-label="Quick picks for the first run">
    <button
      v-for="c in CHIPS"
      :key="c.label"
      type="button"
      class="preset-chip"
      :class="{ 'is-selected': isSelected(c) }"
      :aria-pressed="isSelected(c)"
      data-test="preset-chip"
      @click="emit('pick', { preset: c.preset, every: c.every ?? null })"
    >
      <q-icon :name="c.every ? 'repeat' : 'schedule'" size="16px" aria-hidden="true" />
      {{ c.label }}
    </button>
  </div>
</template>

<script setup lang="ts">
import type { Preset } from '@cronbot/protocol';

// The preset names the server resolves in the job's tz (plan ruling P2). A chip never becomes a
// time in the browser.
interface Chip {
  label: string;
  preset: Preset;
  /** Set for the repeat chips, which also set the job's interval. */
  every?: string;
}

const CHIPS: readonly Chip[] = [
  { label: 'In 1 hour', preset: 'in-1h' },
  { label: 'Tomorrow 9am', preset: 'tomorrow-9am' },
  { label: 'In 1 week', preset: 'in-1w' },
  { label: 'Every day', preset: 'next-9am', every: '1d' },
  { label: 'Every Monday', preset: 'next-monday-9am', every: '1w' },
];

const props = defineProps<{
  preset: Preset | null;
  /** The form's interval, or null for a one-off. */
  every: string | null;
}>();

const emit = defineEmits<{ pick: [choice: { preset: Preset; every: string | null }] }>();

function isSelected(c: Chip): boolean {
  return props.preset === c.preset && (c.every === undefined || c.every === props.every);
}
</script>

<style scoped>
.preset-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.preset-chip {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 14px 0 12px;
  border: 1px solid var(--cb-line);
  border-radius: 999px;
  background: var(--cb-surface);
  color: var(--cb-text);
  font: inherit;
  font-size: 14px;
  font-weight: 500;
  cursor: pointer;
  transition:
    background-color 120ms ease,
    border-color 120ms ease;
}
/* The pill looks 36 px tall; its tap target is 44 px. */
.preset-chip::after {
  content: '';
  position: absolute;
  inset: -4px 0;
}
.preset-chip .q-icon {
  color: var(--cb-muted);
}
.preset-chip:hover {
  background: var(--cb-raised);
}
.preset-chip.is-selected {
  border-color: var(--cb-accent);
  background: var(--cb-accent-tint);
  color: var(--cb-accent);
  font-weight: 600;
}
.preset-chip.is-selected .q-icon {
  color: var(--cb-accent);
}
</style>
