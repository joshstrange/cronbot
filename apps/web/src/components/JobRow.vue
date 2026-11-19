<template>
  <router-link
    class="job-row"
    :class="{ 'is-active': active }"
    :to="to"
    :data-job="job.id"
    :aria-current="active ? 'true' : undefined"
  >
    <TimeCell v-if="next" :at="next" :now="now" :show-day="showDay" />
    <div v-else-if="cantSchedule" class="job-row__state cb-caption" data-test="cant-schedule">
      Can't schedule
    </div>
    <div v-else class="job-row__state cb-caption">{{ STATE[job.status] }}</div>

    <div class="job-row__main">
      <div class="job-row__title">
        <span class="cb-row-title job-row__label">{{ job.label }}</span>
        <q-icon
          v-if="job.every"
          name="repeat"
          size="16px"
          class="job-row__repeat"
          role="img"
          :aria-label="`Repeats ${everyText(job.every)}`"
          data-test="repeats"
        />
        <span v-if="showAgent" class="job-row__agent">{{ agentName(job.agent ?? '') }}</span>
      </div>
      <div v-if="cantSchedule" class="cb-caption job-row__text" data-test="schedule-error">
        {{ job.derived.error }}
      </div>
      <div class="cb-caption job-row__text">{{ job.text }}</div>
    </div>

    <!-- The last outcome: a dot carrying its word as its label. The column stays when there is none. -->
    <span class="job-row__outcome"><StatusDot :state="lastOutcome" :legacy="lastLegacy" /></span>
  </router-link>
</template>

<script setup lang="ts">
import type { AgentName, Job, RunState } from '@cronbot/protocol';
import { computed } from 'vue';
import type { RouteLocationRaw } from 'vue-router';
import { agentName, everyText } from '../format';
import StatusDot from './ui/StatusDot.vue';
import TimeCell from './ui/TimeCell.vue';

const props = withDefaults(
  defineProps<{
    job: Job;
    /** The server's clock, for "today". */
    now: string;
    lastOutcome: RunState | null;
    /** The last run was imported from claude-reminders: it reads as imported, never as needing you. */
    lastLegacy?: boolean;
    /** Whether the time column names the day; unset, only when it is not today. */
    showDay?: boolean | undefined;
    /** The configured default agent; null until known. */
    defaultAgent: AgentName | null;
    to: RouteLocationRaw;
    /** The job open beside the list. */
    active?: boolean;
  }>(),
  { lastLegacy: false, showDay: undefined, active: false },
);

/** What sits in the time column of a job that will not run on its own. */
const STATE: Record<Job['status'], string> = {
  pending: 'Not scheduled',
  awaiting_approval: 'Awaiting approval',
  done: 'Done',
  failed: 'Failed',
};

/** The next run, only for a job that will run on its own. */
const next = computed(() =>
  props.job.status === 'pending' ? (props.job.derived.next_fire_instant ?? null) : null,
);

/** A pending job with no next run and an error from the server: it cannot be scheduled. */
const cantSchedule = computed(
  () => props.job.status === 'pending' && !next.value && !!props.job.derived.error,
);

const showAgent = computed(
  () =>
    props.job.agent !== null &&
    props.defaultAgent !== null &&
    props.job.agent !== props.defaultAgent,
);
</script>

<style scoped>
.job-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-height: 64px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--cb-line);
  color: var(--cb-text);
  text-decoration: none;
  transition: background-color 120ms ease;
  -webkit-tap-highlight-color: transparent;
}
.job-row:hover {
  background: var(--cb-raised);
}
.job-row:focus-visible {
  outline-offset: -2px;
}
/* Selected beside the list (wide screens only: on a phone the list is hidden while a job is open). */
.job-row.is-active {
  background: var(--cb-raised);
  box-shadow: inset 3px 0 0 var(--cb-accent);
}
.job-row__state {
  flex: none;
  width: 5rem;
  padding-top: 2px;
}
.job-row__main {
  flex: 1;
  min-width: 0;
}
.job-row__title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.job-row__label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.job-row__repeat {
  flex: none;
  color: var(--cb-muted);
}
.job-row__agent {
  flex: none;
  padding: 0 7px;
  border: 1px solid var(--cb-line);
  border-radius: 999px;
  color: var(--cb-muted);
  font-size: 12px;
  line-height: 18px;
}
.job-row__text {
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.job-row__outcome {
  display: flex;
  justify-content: center;
  flex: none;
  width: 14px;
  padding-top: 7px;
}
@media (min-width: 1024px) {
  .job-row {
    padding-left: 24px;
    padding-right: 20px;
  }
}
</style>
