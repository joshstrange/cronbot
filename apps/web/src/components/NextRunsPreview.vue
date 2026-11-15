<template>
  <div class="q-py-sm">
    <div class="text-subtitle2">
      Next runs
      <q-spinner v-if="loading" size="1em" class="q-ml-xs" />
    </div>
    <div v-if="hint && !next.length" class="text-caption text-grey">{{ hint }}</div>
    <q-list v-else dense>
      <q-item v-for="iso in next" :key="iso" data-test="next-run" class="q-px-none">
        <q-item-section>{{ when(iso) }}</q-item-section>
      </q-item>
    </q-list>
    <div v-if="rephased" class="text-caption text-info">{{ rephased }}</div>
    <q-banner
      v-for="w in warnings"
      :key="w.code + w.message"
      dense
      rounded
      class="bg-warning text-black q-mt-xs"
      data-test="preview-warning"
    >
      {{ w.message }}
    </q-banner>
  </div>
</template>

<script setup lang="ts">
import type { Warning } from '@cronbot/protocol';
import { formatWhen } from '../format';

defineProps<{
  /** Up to three instants from the server's preview. */
  next: readonly string[];
  warnings: readonly Warning[];
  rephased?: string | null;
  loading?: boolean;
  /** Shown instead of the list when there is nothing to preview yet. */
  hint?: string | null;
}>();

/** In the browser's zone; "now" only decides the "today"/"tomorrow" wording. */
function when(iso: string): string {
  return formatWhen(iso, new Date().toISOString());
}
</script>
