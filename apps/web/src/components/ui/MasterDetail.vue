<template>
  <div
    ref="root"
    class="master-detail"
    :class="wide ? 'master-detail--wide' : 'master-detail--phone'"
    data-test="master-detail"
  >
    <!-- Kept mounted while a detail covers it on a phone, so the list keeps its place. -->
    <section v-show="wide || !detailOpen" class="master-detail__pane" data-pane="list">
      <slot name="list" />
    </section>
    <section
      v-if="wide || detailOpen"
      class="master-detail__pane master-detail__pane--detail"
      :class="{ 'is-entering': !wide && detailOpen }"
      data-pane="detail"
    >
      <slot v-if="detailOpen" name="detail" />
      <EmptyState
        v-else
        icon="touch_app"
        :text="emptyText ?? 'Choose a job to see its schedule and runs'"
      />
    </section>
  </div>
</template>

<script setup lang="ts">
import { useQuasar } from 'quasar';
import { computed, nextTick, ref, watch } from 'vue';
import EmptyState from './EmptyState.vue';

const props = defineProps<{
  detailOpen: boolean;
  /** What the empty detail pane says on wide screens. */
  emptyText?: string;
}>();

const $q = useQuasar();
/** Quasar's md breakpoint: 1024 px and up shows both panes. */
const wide = computed(() => $q.screen.gt.sm);

// On a phone the page area is the one scroll container, shared by list and detail. Remember where
// the list was when a detail opens over it, start the detail at its top, and go back on close.
const root = ref<HTMLElement | null>(null);
let listScrollTop = 0;

function scroller(): HTMLElement | null {
  return root.value?.closest<HTMLElement>('[data-scroll-root]') ?? null;
}

watch(
  () => props.detailOpen,
  async (open) => {
    if (wide.value) return;
    const el = scroller();
    if (!el) return;
    if (open) listScrollTop = el.scrollTop;
    await nextTick();
    el.scrollTop = open ? 0 : listScrollTop;
  },
  { flush: 'pre' },
);
</script>

<style scoped>
.master-detail--phone .master-detail__pane--detail.is-entering {
  animation: cb-pane-in 180ms cubic-bezier(0.2, 0, 0, 1);
}

/* Wide: fills the page area exactly; each pane scrolls on its own. */
.master-detail--wide {
  position: absolute;
  inset: 0;
  display: flex;
  overflow: hidden;
}
.master-detail--wide .master-detail__pane {
  position: relative;
  overflow-y: auto;
  overscroll-behavior: contain;
  background: var(--cb-surface);
}
.master-detail--wide .master-detail__pane[data-pane='list'] {
  flex: none;
  width: 400px;
  border-right: 1px solid var(--cb-line);
}
.master-detail--wide .master-detail__pane--detail {
  flex: 1;
  min-width: 0;
}
.master-detail--wide .master-detail__pane--detail > .empty-state {
  min-height: 100%;
}

@keyframes cb-pane-in {
  from {
    transform: translateX(24px);
    opacity: 0;
  }
}
</style>
