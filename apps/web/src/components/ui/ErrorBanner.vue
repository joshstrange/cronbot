<template>
  <div class="error-banner status-danger" role="alert">
    <!-- A failed load: what failed, why, and a Retry. The page places it at the top of its pane. -->
    <q-icon name="error_outline" size="20px" class="error-banner__icon" aria-hidden="true" />
    <span class="error-banner__text">
      <strong>{{ message }}</strong>
      <template v-if="detail"> {{ detail }}</template>
    </span>
    <q-btn
      flat
      no-caps
      label="Retry"
      class="error-banner__retry cb-btn"
      data-test="retry"
      @click="emit('retry')"
    />
  </div>
</template>

<script setup lang="ts">
defineProps<{
  /** One sentence saying what failed, e.g. "Couldn't load your jobs." */
  message: string;
  /** Why, when known: the error's own message. */
  detail?: string | null | undefined;
}>();
const emit = defineEmits<{ retry: [] }>();
</script>

<style scoped>
.error-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 4px 0 14px;
  min-height: 52px;
  border-radius: var(--cb-radius-control);
  background: var(--cb-status-tint);
  color: var(--cb-text);
}
.error-banner__icon {
  flex: none;
  color: var(--cb-status);
}
.error-banner__text {
  flex: 1;
  min-width: 0;
  padding: 8px 0;
  overflow-wrap: anywhere;
}
.error-banner__text strong {
  font-weight: 600;
}
.error-banner__retry {
  flex: none;
  color: var(--cb-accent);
}
</style>
