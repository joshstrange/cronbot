<template>
  <span v-if="look" class="status-chip" :class="`status-${look.token}`">{{ look.label }}</span>
</template>

<script setup lang="ts">
import type { RunState } from '@cronbot/protocol';
import { computed } from 'vue';
import { STATUS } from '../../outcomes';
import { runStatus } from '../../runs';

const props = defineProps<{ state: RunState | null; legacy?: boolean }>();

// No run yet: no chip.
const look = computed(() =>
  props.state ? STATUS[runStatus(props.state, props.legacy ?? false)] : null,
);
</script>

<style scoped>
.status-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  height: 22px;
  padding: 0 9px 0 8px;
  border-radius: 999px;
  background: var(--cb-status-tint);
  /* The status colour pulled a quarter towards the body text: legible on its own tint in both themes. */
  color: color-mix(in srgb, var(--cb-status) 78%, var(--cb-text));
  font-size: 12.5px;
  line-height: 18px;
  font-weight: 560;
  white-space: nowrap;
}
.status-chip::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--cb-status);
}
</style>
