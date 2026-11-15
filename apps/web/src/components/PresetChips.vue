<template>
  <div class="row q-gutter-xs">
    <q-chip
      v-for="c in CHIPS"
      :key="c.label"
      clickable
      :outline="!isSelected(c)"
      :color="isSelected(c) ? 'primary' : undefined"
      :text-color="isSelected(c) ? 'white' : undefined"
      :icon="c.every ? 'repeat' : 'schedule'"
      @click="emit('pick', { preset: c.preset, every: c.every ?? null })"
    >
      {{ c.label }}
    </q-chip>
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
