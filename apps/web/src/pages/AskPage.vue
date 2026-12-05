<template>
  <div class="ask-page">
    <PageHeader title="Ask" :back="{ name: 'upcoming' }" />

    <div class="ask-page__body">
      <template v-if="sent">
        <div class="cb-callout status-quiet" role="status" data-test="ask-sent">
          <q-icon name="check_circle" size="18px" class="cb-callout__icon" aria-hidden="true" />
          <span>
            An agent is scheduling it now. It shows in Upcoming when it's done. If it has a
            question, its tab opens in Herdr.
          </span>
        </div>
        <blockquote class="ask-page__quote" data-test="ask-text">{{ sent.text }}</blockquote>
        <div class="ask-page__actions">
          <q-btn
            flat
            no-caps
            color="primary"
            label="Watch it"
            class="cb-btn"
            :to="{ name: 'job', params: { id: sent.id } }"
            data-test="ask-watch"
          />
          <q-btn
            unelevated
            no-caps
            color="primary"
            label="Ask another"
            class="cb-btn"
            data-test="ask-another"
            @click="another"
          />
        </div>
      </template>

      <template v-else>
        <p class="cb-caption ask-page__lede">
          Say what to follow up on and when, the way you'd tell Claude. An agent works out the time,
          the folder and the context, and schedules it.
        </p>

        <div v-if="error" class="cb-callout status-danger" role="alert" data-test="ask-error">
          <q-icon name="error_outline" size="18px" class="cb-callout__icon" aria-hidden="true" />
          <span>{{ error }}</span>
        </div>

        <q-input
          v-model="text"
          type="textarea"
          autogrow
          outlined
          autofocus
          label="What should cronbot follow up on?"
          placeholder="Check whether the nightly build in cronbot went green, tomorrow at 9"
          input-class="ask-page__input"
          data-test="ask-input"
          @keydown.enter.meta.prevent="send"
          @keydown.enter.ctrl.prevent="send"
        />

        <div class="ask-page__actions">
          <q-btn
            flat
            no-caps
            label="Use the form instead"
            class="cb-btn"
            :to="{ name: 'job-new' }"
            data-test="ask-form"
          />
          <q-btn
            unelevated
            no-caps
            color="primary"
            label="Send"
            icon-right="send"
            class="cb-btn"
            :loading="sending"
            :disable="!text.trim()"
            data-test="ask-send"
            @click="send"
          />
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ApiError } from '@cronbot/client';
import { ref } from 'vue';
import PageHeader from '../components/ui/PageHeader.vue';
import { api } from '../api';
import { notifyWarnings } from '../notify';

const text = ref('');
const sending = ref(false);
const error = ref<string | null>(null);
/** The ask just sent: its job id and the words, shown back. */
const sent = ref<{ id: string; text: string } | null>(null);

async function send(): Promise<void> {
  const words = text.value.trim();
  if (!words || sending.value) return;
  sending.value = true;
  error.value = null;
  try {
    const res = await api.ask({ text: words, origin: { tool: 'web' } });
    notifyWarnings(res.warnings);
    sent.value = { id: res.job.id, text: words };
    text.value = '';
  } catch (e) {
    error.value = e instanceof ApiError || e instanceof Error ? e.message : String(e);
  } finally {
    sending.value = false;
  }
}

function another(): void {
  sent.value = null;
}
</script>

<style scoped>
.ask-page {
  display: flex;
  flex-direction: column;
  min-height: 100%;
  background: var(--cb-surface);
}
.ask-page__body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 100%;
  max-width: calc(640px + 32px);
  padding: 16px 16px 32px;
}
.ask-page__lede {
  margin: 0;
}
.ask-page__quote {
  margin: 0;
  padding: 8px 12px;
  border-left: 3px solid var(--cb-line);
  white-space: pre-wrap;
}
.ask-page__actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
:deep(.ask-page__input) {
  min-height: 96px;
}
</style>
