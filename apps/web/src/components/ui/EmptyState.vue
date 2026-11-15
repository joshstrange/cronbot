<template>
  <div class="empty-state">
    <span class="empty-state__icon" aria-hidden="true"><q-icon :name="icon" size="24px" /></span>
    <p class="empty-state__text">{{ text }}</p>
    <div v-if="$slots.default" class="empty-state__action"><slot /></div>
  </div>
</template>

<script setup lang="ts">
defineProps<{
  /** A material-icons name. */
  icon: string;
  /** One sentence. */
  text: string;
}>();
</script>

<style scoped>
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 48px 24px;
  text-align: center;
}
.empty-state__icon {
  display: grid;
  place-items: center;
  width: 52px;
  height: 52px;
  border-radius: 50%;
  background: var(--cb-raised);
  color: var(--cb-muted);
}
.empty-state__text {
  margin: 0;
  max-width: 26rem;
  color: var(--cb-muted);
}
.empty-state__action {
  margin-top: 4px;
}
</style>
