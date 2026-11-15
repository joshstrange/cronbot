<template>
  <MasterDetail :detail-open="jobOpen" empty-text="Choose a job to see its schedule and runs.">
    <template #list>
      <PageHeader title="Activity" />

      <ErrorBanner
        v-if="loadError"
        message="Couldn't load activity."
        :detail="loadError"
        class="activity__error"
        data-test="load-error"
        @retry="retry"
      />

      <section class="activity__section" aria-labelledby="activity-waiting">
        <h2 id="activity-waiting" class="cb-section activity__heading">Waiting on you</h2>
        <template v-if="!loaded && !loadError">
          <div class="activity__skeleton" aria-label="Loading">
            <q-skeleton type="text" width="50%" />
            <q-skeleton type="text" width="70%" />
          </div>
        </template>
        <ul v-if="waitingRows.length" class="activity__rows">
          <li
            v-for="{ run, described } in waitingRows"
            :key="run.id"
            class="waiting-row"
            data-test="waiting-row"
          >
            <button type="button" class="waiting-row__open" @click="openJob(run.job_id)">
              <span class="cb-row-title waiting-row__job" data-test="waiting-job">{{
                store.jobLabel(run.job_id)
              }}</span>
              <span class="waiting-row__title">{{ described.title }}</span>
              <span v-if="described.detail" class="cb-caption waiting-row__detail">{{
                described.detail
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
        <!-- Only a load that worked can say nothing is waiting: after a failure it may not be true. -->
        <p v-else-if="loaded && !loadError" class="cb-caption activity__empty">
          Nothing is waiting on you.
        </p>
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
          <!-- One row that scrolls sideways on a phone, rather than two rows of chips. -->
          <div
            class="activity__chips cb-chip-scroller"
            role="group"
            aria-label="Outcome"
            data-test="state-filter"
          >
            <button
              v-for="s in STATES"
              :key="s"
              type="button"
              class="cb-toggle-chip"
              :aria-pressed="store.states.includes(s) ? 'true' : 'false'"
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
            class="activity__job-filter cb-field-44"
            data-test="job-filter"
            @update:model-value="refresh().catch(onLoadError)"
          />
        </div>
        <template v-if="!loaded && !loadError">
          <div class="activity__skeleton" aria-label="Loading">
            <q-skeleton v-for="n in 3" :key="n" type="text" />
          </div>
        </template>
        <div v-if="store.feed.length">
          <RunRow
            v-for="run in store.feed"
            :key="run.id"
            :run="run"
            :job-label="store.jobLabel(run.job_id)"
            :job-to="jobTo(run.job_id)"
            data-test="feed-row"
          />
        </div>
        <EmptyState v-else-if="loaded && !loadError" icon="history" text="No runs." />
        <div v-if="store.nextBefore" class="activity__more">
          <q-btn
            flat
            no-caps
            color="primary"
            label="Load more"
            class="cb-btn"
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
import { ApiError } from '@cronbot/client';
import { RunStateSchema } from '@cronbot/protocol';
import { computed, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import EmptyState from '../components/ui/EmptyState.vue';
import ErrorBanner from '../components/ui/ErrorBanner.vue';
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

/** A load has succeeded: only then may the page say nothing is waiting, or that there are no runs. */
const loaded = ref(false);
/** The last failed load, shown above the page until a load succeeds. */
const loadError = ref<string | null>(null);

// A lapsed session goes to sign-in; any other failure is a banner with Retry, not a toast a poll
// would repeat every few seconds.
function onLoadError(e: unknown): void {
  if (e instanceof ApiError && e.status === 401) {
    handleError(e);
    return;
  }
  loadError.value = e instanceof Error ? e.message : String(e);
}

const { refresh } = usePolling(
  async () => {
    await store.load();
    loaded.value = true;
    loadError.value = null;
  },
  undefined,
  { onError: onLoadError },
);

/** Each waiting run with its description, worked out once per row. */
const waitingRows = computed(() =>
  store.waiting.map((run) => ({ run, described: describeRun(run) })),
);
const jobOpen = computed(() => route.name === 'activity-job');
const jobOptions = computed(() => store.jobs.map((j) => ({ label: j.label, value: j.id })));

const jobTo = (id: string) => ({ name: 'activity-job', params: { id } });
function openJob(id: string): void {
  router.push(jobTo(id)).catch(() => undefined);
}

function retry(): void {
  refresh().catch(onLoadError);
}

function toggleState(s: string): void {
  store.states = store.states.includes(s)
    ? store.states.filter((x) => x !== s)
    : [...store.states, s];
  refresh().catch(onLoadError);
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
  padding: 12px var(--cb-gutter) 8px;
}
.activity__error {
  margin: 12px var(--cb-gutter) 0;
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
.activity__rows {
  margin: 0 calc(-1 * var(--cb-gutter));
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
  padding: 10px 0 10px var(--cb-gutter);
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
/* A long summary is clamped to two lines, as RunRow clamps it. */
.waiting-row__title {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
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
.activity__job-filter {
  max-width: 20rem;
}
.activity__more {
  display: flex;
  justify-content: center;
  padding: 12px 0;
}
.activity__section > div > :deep(.run-row) {
  margin: 0 calc(-1 * var(--cb-gutter));
}
</style>
