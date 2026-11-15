<template>
  <header class="page-header" :class="{ 'page-header--pane': closes }">
    <q-btn
      v-if="back && !closes"
      flat
      round
      icon="arrow_back"
      aria-label="Back"
      class="page-header__nav"
      :to="back"
    />
    <div class="page-header__titles">
      <h1 class="cb-title page-header__title">{{ title }}</h1>
      <p v-if="subtitle" class="cb-caption page-header__subtitle">{{ subtitle }}</p>
    </div>
    <div v-if="$slots.actions" class="page-header__actions"><slot name="actions" /></div>
    <q-btn
      v-if="back && closes"
      flat
      round
      icon="close"
      aria-label="Close"
      class="page-header__nav"
      :to="back"
    />
  </header>
</template>

<script setup lang="ts">
import { useQuasar } from 'quasar';
import { computed } from 'vue';
import type { RouteLocationRaw } from 'vue-router';

const props = defineProps<{
  title: string;
  subtitle?: string;
  /** Where leaving goes: a back arrow, or a close button inside a wide detail pane. */
  back?: RouteLocationRaw;
  /** The header tops a detail pane, beside the list on wide screens. */
  inPane?: boolean;
}>();

const $q = useQuasar();
/** Beside the list a pane closes; alone on a phone it goes back. */
const closes = computed(() => !!props.inPane && $q.screen.gt.sm);
</script>

<style scoped>
.page-header {
  position: sticky;
  top: 0;
  z-index: 3;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: var(--cb-page-header-h);
  padding: 10px 16px;
  padding-top: max(10px, env(safe-area-inset-top));
  background: var(--cb-surface);
  box-shadow: 0 1px 0 var(--cb-line);
}
.page-header__titles {
  flex: 1;
  min-width: 0;
}
.page-header__title {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.page-header__subtitle {
  margin: 2px 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.page-header__actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
.page-header__nav {
  flex: none;
  width: 44px;
  height: 44px;
  color: var(--cb-muted);
}
.page-header__nav:hover {
  color: var(--cb-text);
}
/* The arrow sits on the title's optical edge. */
.page-header__nav:first-child {
  margin-left: -10px;
}
.page-header__nav:last-child {
  margin-right: -10px;
}
@media (min-width: 1024px) {
  .page-header {
    padding-left: 24px;
    padding-right: 24px;
  }
}
</style>
