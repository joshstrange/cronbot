<template>
  <!-- A yes-or-no question in the shared dialog style. A destructive action's button is danger. -->
  <q-dialog
    :model-value="state.open"
    @update:model-value="(open: boolean) => open || answer(false)"
    @hide="answer(false)"
  >
    <q-card class="cb-dialog confirm-dialog">
      <q-card-section class="cb-dialog__head">
        <h2 class="cb-dialog__title">{{ state.title }}</h2>
        <p class="cb-dialog__body">{{ state.message }}</p>
      </q-card-section>
      <q-card-actions align="right" class="cb-dialog__actions">
        <q-btn flat no-caps label="Cancel" class="confirm-cancel" @click="answer(false)" />
        <q-btn
          unelevated
          no-caps
          :color="state.danger ? undefined : 'primary'"
          :label="state.ok"
          class="confirm-ok"
          :class="{ 'cb-btn-danger': state.danger }"
          @click="answer(true)"
        />
      </q-card-actions>
    </q-card>
  </q-dialog>
</template>

<script setup lang="ts">
import type { ConfirmState } from '../../composables/useConfirm';

defineProps<{ state: ConfirmState }>();
const emit = defineEmits<{ answer: [yes: boolean] }>();

function answer(yes: boolean): void {
  emit('answer', yes);
}
</script>
