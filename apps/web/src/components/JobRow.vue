<template>
  <q-item clickable :active="active" :to="to" class="job-row">
    <q-item-section avatar>
      <span class="kind text-weight-bold" :title="job.every ? 'Repeats' : 'Once'">{{
        kindIcon(job)
      }}</span>
    </q-item-section>
    <q-item-section>
      <q-item-label lines="1">{{ job.label }}</q-item-label>
      <q-item-label caption lines="1">{{ job.text }}</q-item-label>
      <q-item-label caption class="when">{{ when }}</q-item-label>
    </q-item-section>
    <q-item-section side top class="items-end">
      <OutcomeChip :state="lastOutcome" />
      <q-badge v-if="showAgent" outline color="primary" :label="job.agent ?? ''" class="agent" />
    </q-item-section>
  </q-item>
</template>

<script setup lang="ts">
import type { AgentName, Job, RunState } from '@cronbot/protocol';
import { computed } from 'vue';
import type { RouteLocationRaw } from 'vue-router';
import { everyText, formatWhen, kindIcon } from '../format';
import OutcomeChip from './OutcomeChip.vue';

const props = defineProps<{
  job: Job;
  /** The server's clock, for "today" and "tomorrow". */
  now: string;
  lastOutcome: RunState | null;
  /** The configured default agent; null until known. */
  defaultAgent: AgentName | null;
  to: RouteLocationRaw;
  active?: boolean;
}>();

const STATUS: Record<Job['status'], string> = {
  pending: 'not scheduled',
  awaiting_approval: 'awaiting approval',
  done: 'done',
  failed: 'failed',
};

/** "today 7:30pm · every day", or the status when the job will not fire on its own. */
const when = computed(() => {
  const next = props.job.derived.next_fire_instant;
  if (props.job.status !== 'pending' || !next) {
    return props.job.derived.error ?? STATUS[props.job.status];
  }
  const at = formatWhen(next, props.now);
  return props.job.every ? `${at} · ${everyText(props.job.every)}` : at;
});

const showAgent = computed(
  () =>
    props.job.agent !== null &&
    props.defaultAgent !== null &&
    props.job.agent !== props.defaultAgent,
);
</script>

<style scoped>
.kind {
  font-size: 1.1rem;
  min-width: 1.5rem;
  text-align: center;
}
.agent {
  margin-top: 4px;
}
</style>
