<template>
  <MasterDetail :detail-open="jobOpen" empty-text="Choose a job to see its schedule and runs">
    <template #list>
      <PageHeader title="Activity" />

      <div v-if="loadFailed" class="activity__banner" role="alert" data-test="load-error">
        <span>Couldn't load activity.</span>
        <q-btn flat no-caps label="Retry" data-test="retry" @click="retry" />
      </div>

      <section class="activity__section" aria-labelledby="activity-waiting">
        <h2 id="activity-waiting" class="cb-section activity__heading">Waiting on you</h2>
        <template v-if="!loaded">
          <div class="activity__skeleton" aria-label="Loading">
            <q-skeleton type="text" width="50%" />
            <q-skeleton type="text" width="70%" />
          </div>
        </template>
        <p v-else-if="!store.waiting.length" class="cb-caption activity__empty">
          Nothing is waiting on you.
        </p>
        <ul v-else class="activity__rows">
          <li
            v-for="run in store.waiting"
            :key="run.id"
            class="waiting-row"
            data-test="waiting-row"
          >
            <button type="button" class="waiting-row__open" @click="openJob(run.job_id)">
              <span class="cb-row-title waiting-row__job" data-test="waiting-job">{{
                store.jobLabel(run.job_id)
              }}</span>
              <span class="waiting-row__title">{{ describeRun(run).title }}</span>
              <span v-if="describeRun(run).detail" class="cb-caption waiting-row__detail">{{
                describeRun(run).detail
              }}</span>
              <time class="cb-caption" :datetime="run.started_at">{{
                formatWhen(run.started_at, store.now)
              }}</time>
            </button>
            <q-btn
              flat
              no-caps
              label="Dismiss"
              class="waiting-row__dismiss"
              data-test="dismiss"
              @click="dismiss(run.id)"
            />
          </li>
        </ul>
      </section>

      <section
        v-if="store.running.length"
        class="activity__section"
        aria-labelledby="activity-running"
      >
        <h2 id="activity-running" class="cb-section activity__heading">Running now</h2>
        <div data-test="running-list">
          <RunRow
            v-for="run in store.running"
            :key="run.id"
            :run="run"
            :job-label="store.jobLabel(run.job_id)"
            :job-to="jobTo(run.job_id)"
            data-test="running-row"
          />
        </div>
      </section>

      <section class="activity__section" aria-labelledby="activity-history">
        <h2 id="activity-history" class="cb-section activity__heading">History</h2>
        <div class="activity__filters">
          <div class="activity__chips" role="group" aria-label="Outcome" data-test="state-filter">
            <button
              v-for="s in STATES"
              :key="s"
              type="button"
              class="filter-chip"
              :class="{ 'is-on': store.states.includes(s) }"
              :aria-pressed="store.states.includes(s)"
              :data-state="s"
              @click="toggleState(s)"
            >
              {{ STATUS[s].label }}
            </button>
          </div>
          <q-select
            v-model="store.job"
            :options="jobOptions"
            emit-value
            map-options
            clearable
            dense
            outlined
            label="Job"
            class="activity__job-filter"
            data-test="job-filter"
            @update:model-value="refresh().catch(handleError)"
          />
        </div>
        <template v-if="!loaded">
          <div class="activity__skeleton" aria-label="Loading">
            <q-skeleton v-for="n in 3" :key="n" type="text" />
          </div>
        </template>
        <EmptyState v-else-if="!store.feed.length" icon="history" text="No runs." />
        <div v-else>
          <RunRow
            v-for="run in store.feed"
            :key="run.id"
            :run="run"
            :job-label="store.jobLabel(run.job_id)"
            :job-to="jobTo(run.job_id)"
            data-test="feed-row"
          />
        </div>
        <div v-if="store.nextBefore" class="activity__more">
          <q-btn
            flat
            no-caps
            label="Load more"
            data-test="load-more"
            @click="store.loadMore().catch(handleError)"
          />
        </div>
      </section>
    </template>
    <!-- /jobs/:id as a nested route, in the detail pane. -->
    <template #detail>
      <router-view />
    </template>
  </MasterDetail>
</template>

<script setup lang="ts">
import { RunStateSchema } from '@cronbot/protocol';
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import EmptyState from '../components/ui/EmptyState.vue';
import MasterDetail from '../components/ui/MasterDetail.vue';
import PageHeader from '../components/ui/PageHeader.vue';
import RunRow from '../components/ui/RunRow.vue';
import { usePolling } from '../composables/usePolling';
import { formatWhen } from '../format';
import { STATUS } from '../outcomes';
import { describeRun } from '../runs';
import { useActivityStore } from '../stores/activity';
import { useSessionStore } from '../stores/session';

const STATES = RunStateSchema.options;

const route = useRoute();
const router = useRouter();
const store = useActivityStore();
const handleError = (e: unknown) => useSessionStore().handleError(e);

const loaded = ref(false);
const loadFailed = ref(false);
const { refresh } = usePolling(async () => {
  try {
    await store.load();
    loadFailed.value = false;
  } catch (e) {
    loadFailed.value = true;
    throw e;
  } finally {
    loaded.value = true;
  }
});
const jobOpen = computed(() => route.name === 'activity-job');
const jobOptions = computed(() => store.jobs.map((j) => ({ label: j.label, value: j.id })));

const jobTo = (id: string) => ({ name: 'activity-job', params: { id } });
function openJob(id: string): void {
  router.push(jobTo(id)).catch(() => undefined);
}

function retry(): void {
  refresh().catch(handleError);
}

function toggleState(s: string): void {
  store.states = store.states.includes(s)
    ? store.states.filter((x) => x !== s)
    : [...store.states, s];
  refresh().catch(handleError);
}

function dismiss(id: string): void {
  store
    .dismiss(id)
    .then(() => refresh())
    .catch(handleError);
}
</script>

<style scoped>
.activity__section {
  padding: 12px 16px 8px;
}
.activity__heading {
  margin: 0 0 8px;
}
.activity__empty {
  margin: 0;
  padding: 4px 0 8px;
}
.activity__skeleton {
  display: grid;
  gap: 10px;
  padding: 4px 0 8px;
}
.activity__banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 16px;
  background: var(--cb-danger-tint);
  color: var(--cb-text);
}
.activity__rows {
  margin: 0 -16px;
  padding: 0;
  list-style: none;
}
.waiting-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 8px 0 0;
  border-bottom: 1px solid var(--cb-line);
}
.waiting-row__open {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  flex: 1;
  min-width: 0;
  min-height: 56px;
  padding: 10px 0 10px 16px;
  border: 0;
  background: none;
  font-family: inherit;
  text-align: left;
  color: var(--cb-text);
  cursor: pointer;
}
.waiting-row__open:hover {
  background: var(--cb-raised);
}
.waiting-row__job {
  color: var(--cb-text);
}
.waiting-row__title {
  overflow-wrap: anywhere;
}
.waiting-row__detail {
  overflow-wrap: anywhere;
}
.waiting-row__dismiss {
  flex: none;
  min-height: 44px;
  min-width: 44px;
}
.activity__filters {
  display: grid;
  gap: 10px;
  margin-bottom: 8px;
}
.activity__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.filter-chip {
  min-height: 44px;
  padding: 0 14px;
  border: 1px solid var(--cb-line);
  border-radius: 999px;
  background: var(--cb-surface);
  color: var(--cb-text);
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
}
.filter-chip.is-on {
  background: var(--cb-accent-tint);
  border-color: var(--cb-accent);
}
.activity__job-filter {
  max-width: 20rem;
}
.activity__more {
  display: flex;
  justify-content: center;
  padding: 12px 0;
}
.activity__section > div > :deep(.run-row) {
  margin: 0 -16px;
}
</style>
