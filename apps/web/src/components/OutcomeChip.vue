<template>
  <q-chip v-if="look" dense square :color="look.color" text-color="white" :label="look.label" />
</template>

<script setup lang="ts">
import type { RunState } from '@cronbot/protocol';
import { computed } from 'vue';

const props = defineProps<{ state: RunState | null }>();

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

// No run yet: no chip.
const look = computed(() => (props.state ? LOOKS[props.state] : null));
</script>
