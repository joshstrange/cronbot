<template>
  <q-dialog :model-value="modelValue" @update:model-value="emit('update:modelValue', $event)">
    <q-card class="snooze-dialog cb-dialog">
      <q-card-section class="cb-dialog__head">
        <h2 class="cb-dialog__title">Snooze the next run</h2>
        <p class="cb-dialog__body">Only the next run moves. The schedule stays.</p>
        <p v-if="otherZone" class="cb-caption zone-note">Times are in {{ tz }}</p>
      </q-card-section>

      <div class="snooze-dialog__options">
        <button
          v-for="p in PRESETS"
          :key="p.preset"
          v-close-popup
          type="button"
          class="snooze-dialog__option"
          :data-preset="p.preset"
          @click="emit('snooze', { preset: p.preset })"
        >
          {{ p.label }}
        </button>
        <button
          type="button"
          class="snooze-dialog__option"
          :aria-expanded="custom"
          data-preset="custom"
          @click="custom = !custom"
        >
          <span>Pick a date and time</span>
          <q-icon
            name="expand_more"
            size="20px"
            class="snooze-dialog__chevron"
            :class="{ 'is-open': custom }"
          />
        </button>
      </div>

      <q-card-section v-if="custom" class="snooze-dialog__custom">
        <q-input
          v-model="date"
          type="date"
          label="Date"
          dense
          outlined
          stack-label
          class="cb-field-44"
        />
        <q-input
          v-model="time"
          type="time"
          label="Time"
          dense
          outlined
          stack-label
          class="cb-field-44"
        />
      </q-card-section>

      <q-card-actions align="right" class="cb-dialog__actions">
        <q-btn flat no-caps label="Cancel" class="snooze-cancel" v-close-popup />
        <q-btn
          v-if="custom"
          unelevated
          no-caps
          color="primary"
          label="Snooze"
          class="custom-snooze"
          :disable="!date || !time"
          @click="snoozeCustom"
        />
      </q-card-actions>
    </q-card>
  </q-dialog>
</template>

<script setup lang="ts">
import type { Preset, SnoozeNext } from '@cronbot/protocol';
import { computed, ref, watch } from 'vue';

const props = defineProps<{
  modelValue: boolean;
  /** The job's zone. Presets and the custom time are read in it by the server. */
  tz: string;
}>();
const emit = defineEmits<{
  'update:modelValue': [open: boolean];
  snooze: [body: SnoozeNext];
}>();

const PRESETS: readonly { preset: Preset; label: string }[] = [
  { preset: 'in-1h', label: 'In 1 hour' },
  { preset: 'in-3h', label: 'In 3 hours' },
  { preset: 'tomorrow-9am', label: 'Tomorrow at 9am' },
  { preset: 'in-1w', label: 'In 1 week' },
];

const custom = ref(false);
const date = ref('');
const time = ref('');

const otherZone = computed(() => Intl.DateTimeFormat().resolvedOptions().timeZone !== props.tz);

watch(
  () => props.modelValue,
  (open) => {
    if (open) custom.value = false;
  },
);

/** A wall clock in the job's zone, `YYYY-MM-DDTHH:MM`: the server resolves it, not the browser. */
function snoozeCustom(): void {
  emit('snooze', { at: `${date.value}T${time.value.slice(0, 5)}` });
  emit('update:modelValue', false);
}
</script>

<style scoped>
/* The dialog's frame, head and actions are the shared .cb-dialog style (app.scss). */
.zone-note {
  margin: 6px 0 0;
}
.snooze-dialog__options {
  display: flex;
  flex-direction: column;
  padding: 4px 8px;
}
.snooze-dialog__option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 44px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--cb-radius-control);
  background: none;
  color: var(--cb-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.snooze-dialog__option:hover {
  background: var(--cb-raised);
}
.snooze-dialog__chevron {
  color: var(--cb-muted);
  transition: transform 160ms ease;
}
.snooze-dialog__chevron.is-open {
  transform: rotate(180deg);
}
.snooze-dialog__custom {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  padding: 8px 20px 4px;
}
</style>
