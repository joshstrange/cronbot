<template>
  <q-chip v-if="look" dense square :color="look.color" text-color="white" :label="look.label" />
</template>

<script setup lang="ts">
import type { RunState } from '@cronbot/protocol';
import { computed } from 'vue';
import { OUTCOMES } from '../outcomes';

const props = defineProps<{ state: RunState | null }>();

// No run yet: no chip.
const look = computed(() => (props.state ? OUTCOMES[props.state] : null));
</script>
