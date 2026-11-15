<template>
  <span
    v-if="look"
    class="status-dot"
    :class="`status-${look.token}`"
    role="img"
    :aria-label="look.label"
    :title="look.label"
  />
</template>

<script setup lang="ts">
import type { RunState } from '@cronbot/protocol';
import { computed } from 'vue';
import { STATUS } from '../../outcomes';
import { runStatus } from '../../runs';

const props = defineProps<{ state: RunState | null; legacy?: boolean }>();

const look = computed(() =>
  props.state ? STATUS[runStatus(props.state, props.legacy ?? false)] : null,
);
</script>

<style scoped>
.status-dot {
  display: inline-block;
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--cb-status);
  /* A ring in the status tint keeps a small dot visible on raised and selected rows. */
  box-shadow: 0 0 0 3px var(--cb-status-tint);
}
</style>
