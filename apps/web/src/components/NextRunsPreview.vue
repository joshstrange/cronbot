<template>
  <div class="next-runs" data-test="next-runs" aria-live="polite">
    <div class="next-runs__head">
      <span class="next-runs__title">Next runs</span>
      <q-spinner v-if="loading" size="14px" class="next-runs__spinner" />
    </div>
    <p v-if="hint && !next.length" class="cb-caption next-runs__hint">{{ hint }}</p>
    <ol v-else-if="next.length" class="next-runs__list">
      <li v-for="iso in next" :key="iso" class="next-runs__row" data-test="next-run">
        <TimeCell :at="iso" :now="now" />
      </li>
    </ol>
    <p v-if="rephased" class="cb-caption next-runs__note">{{ rephased }}</p>
    <div
      v-for="w in warnings"
      :key="w.code + w.message"
      class="callout status-attention"
      role="status"
      data-test="preview-warning"
    >
      <q-icon name="warning_amber" size="18px" class="callout__icon" aria-hidden="true" />
      <span>{{ w.message }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { Warning } from '@cronbot/protocol';
import { computed } from 'vue';
import TimeCell from './ui/TimeCell.vue';

const props = defineProps<{
  /** Up to three instants from the server's preview. */
  next: readonly string[];
  warnings: readonly Warning[];
  rephased?: string | null;
  loading?: boolean;
  /** Shown instead of the list when there is nothing to preview yet. */
  hint?: string | null;
}>();

/** Times show in the browser's zone; "now" only decides whether the day is shown. */
const now = computed(() => {
  void props.next; // a new preview reads the clock again
  return new Date().toISOString();
});
</script>

<style scoped>
.next-runs {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px;
  border: 1px solid var(--cb-line);
  border-radius: var(--cb-radius-sheet);
  background: var(--cb-bg);
}
.next-runs__head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 22px;
}
.next-runs__title {
  font-size: 13px;
  line-height: 18px;
  font-weight: 600;
  color: var(--cb-muted);
}
.next-runs__spinner {
  color: var(--cb-muted);
}
.next-runs__hint,
.next-runs__note {
  margin: 0;
}
.next-runs__list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.next-runs__row {
  padding: 6px 0;
}
.next-runs__row + .next-runs__row {
  border-top: 1px solid var(--cb-line);
}
.callout {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--cb-radius-control);
  background: var(--cb-status-tint);
  color: var(--cb-text);
  font-size: 14px;
  line-height: 20px;
}
.callout__icon {
  flex: none;
  margin-top: 1px;
  color: var(--cb-status);
}
</style>
