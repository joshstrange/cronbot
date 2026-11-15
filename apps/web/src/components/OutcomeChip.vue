<template>
  <!-- Kept until every page renders StatusChip itself. -->
  <StatusChip :state="state" />
</template>

<script setup lang="ts">
import type { RunState } from '@cronbot/protocol';
import StatusChip from './ui/StatusChip.vue';

defineProps<{ state: RunState | null }>();
</script>
