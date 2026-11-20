<template>
  <!-- A page of its own, a sibling of the job pages: Back returns to where you came from. -->
  <div class="conversation-page">
    <PageHeader :title="jobLabel">
      <template #actions>
        <q-btn
          flat
          no-caps
          label="Back"
          icon="arrow_back"
          class="cb-btn"
          data-test="back"
          @click="goBack"
        />
      </template>
    </PageHeader>

    <ErrorBanner
      v-if="loadError"
      message="Couldn't load this conversation."
      :detail="loadError"
      class="conversation-page__error"
      data-test="load-error"
      @retry="load"
    />

    <div class="conversation-page__body">
      <div v-if="run" class="conversation-page__meta">
        <StatusChip :state="run.state" :legacy="run.legacy" />
        <time class="cb-caption" :datetime="run.started_at">{{ when(run.started_at) }}</time>
      </div>

      <div
        v-if="!loaded && !loadError"
        class="conversation-page__skeleton"
        aria-label="Loading the conversation"
      >
        <q-skeleton type="text" width="70%" />
        <q-skeleton type="text" width="45%" />
      </div>

      <p v-else-if="loaded && !conversation" class="conversation-page__reason" data-test="reason">
        {{ reason ?? 'This run has no conversation to show.' }}
      </p>

      <template v-else-if="conversation">
        <details v-if="conversation.brief" class="cv-details" data-test="brief">
          <summary>Brief</summary>
          <pre class="cv-pre">{{ conversation.brief }}</pre>
        </details>

        <template v-for="(item, i) in conversation.items" :key="i">
          <!-- eslint-disable-next-line vue/no-v-html -- renderMarkdown never emits raw HTML -->
          <div
            v-if="item.kind === 'message' && item.role === 'agent'"
            class="cv-message cv-prose"
            v-html="renderMarkdown(item.text)"
          />
          <p v-else-if="item.kind === 'message'" class="cv-message cv-user">{{ item.text }}</p>
          <details
            v-else
            class="cv-details"
            :class="{ 'is-error': item.is_error }"
            data-test="step"
          >
            <summary>{{ item.title }}</summary>
            <pre v-if="item.input" class="cv-pre cv-pre--input">{{ item.input }}</pre>
            <pre v-if="item.output" class="cv-pre">{{ item.output }}</pre>
            <p v-if="item.output_truncated" class="cb-caption">Output cut at 16,384 characters</p>
          </details>
        </template>

        <!-- An ended run may still be closing (or a shown one still open): Refresh is always offered. -->
        <div v-if="!conversation.complete" class="conversation-page__end" data-test="end">
          <span>{{ ended ? 'The conversation ends here' : 'Still running' }}</span>
          <q-btn
            flat
            no-caps
            color="primary"
            label="Refresh"
            class="cb-btn"
            :loading="refreshing"
            @click="load"
          />
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { Conversation, Run } from '@cronbot/protocol';
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api';
import ErrorBanner from '../components/ui/ErrorBanner.vue';
import PageHeader from '../components/ui/PageHeader.vue';
import StatusChip from '../components/ui/StatusChip.vue';
import { formatWhen } from '../format';
import { renderMarkdown } from '../markdown';

const route = useRoute();
const router = useRouter();
const id = String(route.params.id);

const run = ref<Run | null>(null);
const jobLabel = ref('Conversation');
const conversation = ref<Conversation | null>(null);
const reason = ref<string | null>(null);
const loaded = ref(false);
const refreshing = ref(false);
const loadError = ref<string | null>(null);

const ended = computed(() => run.value?.ended_at != null);

/** Back to where you came from; with no history (a pasted link) it goes to Activity. */
function goBack(): void {
  if (window.history.state?.back) router.back();
  else void router.push('/activity');
}

function when(iso: string): string {
  return formatWhen(iso, new Date().toISOString());
}

async function load(): Promise<void> {
  refreshing.value = true;
  loadError.value = null;
  try {
    const [detail, res] = await Promise.all([api.getRunDetail(id), api.getRunConversation(id)]);
    run.value = detail.run;
    conversation.value = res.conversation;
    reason.value = res.reason;
    loaded.value = true;
    try {
      jobLabel.value = (await api.getJob(detail.run.job_id)).job.label;
    } catch {
      // The label is a nicety: the page reads fine without it.
    }
  } catch (e) {
    loadError.value = e instanceof Error ? e.message : String(e);
  } finally {
    refreshing.value = false;
  }
}

onMounted(load);
</script>

<style scoped>
.conversation-page__body {
  padding: 8px 16px 32px;
  max-width: 48rem;
  overflow-wrap: anywhere;
}
.conversation-page__error {
  margin: 12px 16px 0;
}
.conversation-page__meta {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 0;
}
.conversation-page__reason {
  color: var(--cb-muted);
  margin: 16px 0;
}
.conversation-page__end {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--cb-line);
  color: var(--cb-muted);
}
.cv-message {
  margin: 12px 0;
}
.cv-user {
  color: var(--cb-muted);
  white-space: pre-wrap;
}
.cv-prose :deep(p) {
  margin: 0 0 8px;
}
.cv-prose :deep(pre),
.cv-prose :deep(code) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 13px;
}
.cv-prose :deep(a) {
  color: var(--cb-accent);
}
.cv-details {
  margin-top: 4px;
}
/* The same disclosure as "Technical details" in a run row. */
.cv-details summary {
  display: flex;
  align-items: center;
  min-height: 44px;
  color: var(--cb-muted);
  font-size: 13px;
  cursor: pointer;
  list-style: none;
  overflow-wrap: anywhere;
}
.cv-details summary::-webkit-details-marker {
  display: none;
}
.cv-details summary::after {
  content: '';
  flex: none;
  width: 6px;
  height: 6px;
  margin: -3px 0 0 8px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(45deg);
  transition: transform 160ms ease;
}
.cv-details[open] summary::after {
  margin-top: 3px;
  transform: rotate(-135deg);
}
.cv-details summary:hover {
  color: var(--cb-text);
}
.cv-details.is-error summary {
  color: var(--cb-danger);
}
.cv-pre {
  margin: 0 0 8px;
  padding: 8px 10px;
  background: var(--cb-raised);
  border-radius: 6px;
  font-size: 13px;
  line-height: 20px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.cv-pre--input {
  font-size: 12px;
  color: var(--cb-muted);
}
</style>
