<template>
  <q-page class="row no-wrap">
    <!-- The list. On phones it gives way to an open job. -->
    <div v-show="wide || !jobOpen" class="col q-pa-md upcoming-list">
      <div class="text-h6">Upcoming</div>

      <div v-if="loaded && jobs.jobs.length === 0" class="text-grey q-mt-md">
        Nothing scheduled yet.
      </div>

      <template v-for="name in DAY_GROUPS" :key="name">
        <q-list v-if="groups[name].length" class="q-mt-sm" :data-group="name">
          <q-item-label header>{{ name }}</q-item-label>
          <JobRow v-for="job in groups[name]" :key="job.id" v-bind="rowProps(job)" />
        </q-list>
      </template>

      <!-- Jobs that will not fire on their own: collapsed. -->
      <q-list v-if="groups['Not scheduled'].length" class="q-mt-sm" data-group="Not scheduled">
        <q-expansion-item :label="`Not scheduled (${groups['Not scheduled'].length})`">
          <JobRow v-for="job in groups['Not scheduled']" :key="job.id" v-bind="rowProps(job)" />
        </q-expansion-item>
      </q-list>

      <q-page-sticky position="bottom-right" :offset="[18, 18]">
        <q-btn fab icon="add" color="primary" aria-label="Add a job" :to="{ name: 'job-new' }" />
      </q-page-sticky>
    </div>
    <!-- /jobs/:id as a nested route: the right pane at ≥ 1024 px, the whole page on phones. -->
    <div v-if="jobOpen" class="col">
      <router-view />
    </div>
  </q-page>
</template>

<script setup lang="ts">
import type { AgentName, Job } from '@cronbot/protocol';
import { useQuasar } from 'quasar';
import { computed, onMounted, provide, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api';
import JobRow from '../components/JobRow.vue';
import { usePolling } from '../composables/usePolling';
import { REFRESH_JOBS, useJobsStore } from '../stores/jobs';
import { useSessionStore } from '../stores/session';

const DAY_GROUPS = ['Today', 'Tomorrow', 'This week', 'Later'] as const;

const $q = useQuasar();
const route = useRoute();
const jobs = useJobsStore();
const wide = computed(() => $q.screen.gt.sm);
const jobOpen = computed(() => route.name === 'job');

const loaded = ref(false);
const { refresh } = usePolling(async () => {
  await jobs.load();
  loaded.value = true;
});
// The job detail in the right pane refreshes this list after an action.
provide(REFRESH_JOBS, refresh);

const now = computed(() => jobs.now ?? new Date().toISOString());
const groups = computed(() => jobs.groups(now.value));

// A row shows its agent only when it isn't the default. Options change rarely: read them once.
const defaultAgent = ref<AgentName | null>(null);
onMounted(() => {
  api.options().then(
    (o) => {
      defaultAgent.value = o.defaults.agent;
    },
    (e: unknown) => useSessionStore().handleError(e),
  );
});

function rowProps(job: Job) {
  return {
    job,
    now: now.value,
    lastOutcome: jobs.lastOutcome[job.id] ?? null,
    defaultAgent: defaultAgent.value,
    to: { name: 'job', params: { id: job.id } },
    active: jobOpen.value && route.params.id === job.id,
  };
}
</script>

<style scoped>
/* Room for the + button below the last row. */
.upcoming-list {
  padding-bottom: 88px;
}
</style>
