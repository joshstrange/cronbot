<template>
  <q-item clickable class="run-item column" :data-run="run.id" @click="toggle">
    <div class="row no-wrap items-center q-gutter-x-sm">
      <OutcomeChip :state="run.state" />
      <span class="text-caption">{{ when(run.started_at) }}</span>
      <span v-if="run.reason" class="col ellipsis text-grey-7">{{ run.reason }}</span>
    </div>

    <div v-if="open" class="run-detail q-mt-sm q-pl-sm" @click.stop>
      <q-spinner v-if="!detail" size="sm" />
      <dl v-else class="q-ma-none">
        <template v-if="detail.run.reason">
          <dt>Reason</dt>
          <dd>{{ detail.run.reason }}</dd>
        </template>
        <template v-if="detail.run.summary">
          <dt>Summary</dt>
          <dd class="summary">{{ detail.run.summary }}</dd>
        </template>
        <dt>Started</dt>
        <dd>{{ when(detail.run.started_at) }}</dd>
        <dt>Ended</dt>
        <dd>{{ detail.run.ended_at ? when(detail.run.ended_at) : 'still running' }}</dd>
        <template v-if="detail.run.promoted_at">
          <dt>Promoted</dt>
          <dd>{{ when(detail.run.promoted_at) }}</dd>
        </template>
        <template v-if="detail.resume_command">
          <dt>Resume</dt>
          <dd class="row no-wrap items-center">
            <code class="col resume">{{ detail.resume_command }}</code>
            <q-btn
              flat
              dense
              round
              icon="content_copy"
              aria-label="Copy resume command"
              @click="copy(detail.resume_command)"
            />
          </dd>
        </template>
      </dl>
    </div>
  </q-item>
</template>

<script setup lang="ts">
import type { Run, RunResponse } from '@cronbot/protocol';
import { ref } from 'vue';
import { api } from '../api';
import { formatWhen } from '../format';
import { notify } from '../notify';
import { useSessionStore } from '../stores/session';
import OutcomeChip from './OutcomeChip.vue';

const props = defineProps<{ run: Run }>();

const open = ref(false);
const detail = ref<RunResponse | null>(null);

function when(iso: string): string {
  return formatWhen(iso, new Date().toISOString());
}

async function toggle(): Promise<void> {
  open.value = !open.value;
  if (!open.value || detail.value) return;
  try {
    detail.value = await api.getRunDetail(props.run.id);
  } catch (e) {
    open.value = false;
    useSessionStore().handleError(e);
  }
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    notify('positive', 'Copied', 1500);
  } catch {
    // Plain HTTP on a tailnet address is not a secure context, so there may be no clipboard.
    notify('warning', 'Copy is not available here; select the text.');
  }
}
</script>

<style scoped>
.run-detail dt {
  font-weight: 500;
  font-size: 0.75rem;
  opacity: 0.7;
}
.run-detail dd {
  margin: 0 0 6px 0;
}
.summary {
  white-space: pre-wrap;
}
.resume {
  word-break: break-all;
  font-size: 0.8rem;
}
</style>
