<template>
  <div class="segmented" :class="{ 'segmented--spread': spread }" role="group" :aria-label="label">
    <button
      v-for="o in options"
      :key="String(o.value)"
      type="button"
      class="segmented__option"
      :aria-pressed="modelValue === o.value ? 'true' : 'false'"
      @click="emit('update:modelValue', o.value)"
    >
      {{ o.label }}
    </button>
  </div>
</template>

<script setup lang="ts" generic="T extends string | number | boolean">
// One choice of a few: the chosen option sits raised on a recessed track.
defineProps<{
  modelValue: T;
  options: ReadonlyArray<{ label: string; value: T }>;
  /** What the choice is about, for screen readers ("View", "Repeat"). */
  label: string;
  /** Fill the row, the options sharing it equally. */
  spread?: boolean;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: T] }>();
</script>

<style scoped>
/* Each option is a full 44 px target; the track's inset is drawn as a ring in the track colour. */
.segmented {
  display: inline-flex;
  border-radius: var(--cb-radius-control);
  background: var(--cb-raised);
}
.segmented--spread {
  display: flex;
}
.segmented__option {
  min-width: 68px;
  min-height: 44px;
  margin: 0;
  padding: 0 14px;
  border: 0;
  border-radius: var(--cb-radius-control);
  background: transparent;
  color: var(--cb-muted);
  font: inherit;
  font-size: 14px;
  font-weight: 560;
  cursor: pointer;
  transition:
    background-color 120ms ease,
    color 120ms ease;
}
.segmented--spread .segmented__option {
  flex: 1;
}
.segmented__option:hover {
  color: var(--cb-text);
}
.segmented__option[aria-pressed='true'] {
  background: var(--cb-surface);
  color: var(--cb-text);
  box-shadow:
    inset 0 0 0 3px var(--cb-raised),
    inset 0 0 0 4px var(--cb-line);
}
</style>
