<template>
  <q-dialog :model-value="modelValue" @update:model-value="emit('update:modelValue', $event)">
    <q-card class="snooze-dialog" style="min-width: 300px">
      <q-card-section>
        <div class="text-h6">Snooze the next run</div>
        <div class="text-caption text-grey-7">Only the next run moves. The schedule stays.</div>
        <div v-if="otherZone" class="text-caption q-mt-xs zone-note">Times are in {{ tz }}</div>
      </q-card-section>

      <q-list>
        <q-item
          v-for="p in PRESETS"
          :key="p.preset"
          clickable
          v-close-popup
          :data-preset="p.preset"
          @click="emit('snooze', { preset: p.preset })"
        >
          <q-item-section>{{ p.label }}</q-item-section>
        </q-item>
        <q-item clickable data-preset="custom" @click="custom = !custom">
          <q-item-section>Custom…</q-item-section>
        </q-item>
      </q-list>

      <q-card-section v-if="custom" class="q-gutter-sm">
        <q-input v-model="date" type="date" label="Date" dense outlined stack-label />
        <q-input v-model="time" type="time" label="Time" dense outlined stack-label />
      </q-card-section>

      <q-card-actions align="right">
        <q-btn flat label="Cancel" v-close-popup />
        <q-btn
          v-if="custom"
          flat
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
  { preset: 'tomorrow-9am', label: 'Tomorrow 9am' },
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
