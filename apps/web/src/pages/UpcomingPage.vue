<template>
  <!-- /jobs/:id is a nested route: beside the list at ≥ 1024 px, in its place on phones. -->
  <MasterDetail :detail-open="jobOpen" class="upcoming">
    <template #list>
      <PageHeader title="Upcoming">
        <template #actions>
          <q-btn
            v-if="wide"
            flat
            no-caps
            color="primary"
            icon="chat_bubble_outline"
            label="Ask"
            class="cb-btn"
            :to="{ name: 'ask' }"
            data-test="ask"
          />
          <q-btn
            v-else
            flat
            round
            icon="chat_bubble_outline"
            aria-label="Ask"
            class="upcoming__ask"
            :to="{ name: 'ask' }"
            data-test="ask"
          />
          <q-btn
            v-if="wide"
            unelevated
            color="primary"
            icon="add"
            label="Add job"
            class="cb-btn"
            :to="{ name: 'job-new' }"
            data-test="add-job"
          />
          <q-btn
            v-else
            flat
            round
            icon="add"
            aria-label="Add job"
            class="upcoming__add"
            :to="{ name: 'job-new' }"
            data-test="add-job"
          />
        </template>
      </PageHeader>

      <ErrorBanner
        v-if="loadError"
        message="Couldn't load your jobs."
        :detail="loadError"
        class="upcoming__error"
        data-test="load-error"
        @retry="retry"
      />

      <div class="upcoming__filter">
        <q-input
          v-model="filter"
          dense
          outlined
          clearable
          placeholder="Filter jobs"
          aria-label="Filter jobs"
          class="cb-field-44"
          data-test="job-filter"
        >
          <template #prepend><q-icon name="search" size="20px" /></template>
        </q-input>
      </div>

      <router-link
        v-if="waitingCount > 0"
        :to="{ name: 'activity' }"
        class="waiting-banner status-attention"
        data-test="waiting-banner"
      >
        <q-icon name="notifications_active" size="20px" class="waiting-banner__icon" />
        <span class="waiting-banner__text">{{ waitingText }}</span>
        <q-icon name="chevron_right" size="20px" class="waiting-banner__chevron" />
      </router-link>

      <!-- First load: the shape of the list, never a blank pane (and never under an error). -->
      <div v-if="!loaded && !loadError" class="upcoming__skeleton" aria-label="Loading jobs">
        <div v-for="i in 4" :key="i" class="upcoming__skeleton-row">
          <q-skeleton type="text" width="4rem" />
          <div class="upcoming__skeleton-main">
            <q-skeleton type="text" width="50%" />
            <q-skeleton type="text" width="80%" />
          </div>
        </div>
      </div>

      <!-- An empty list only says so when the load worked: under an error it would mislead. -->
      <template v-else-if="loaded && !loadError">
        <EmptyState
          v-if="jobs.jobs.length === 0"
          icon="event_available"
          text="Nothing scheduled yet."
        >
          <q-btn
            flat
            no-caps
            color="primary"
            label="Add a job"
            class="cb-btn"
            :to="{ name: 'job-new' }"
          />
        </EmptyState>
        <EmptyState
          v-else-if="!anyShown"
          icon="search_off"
          :text="`No jobs match “${query}”.`"
          data-test="no-match"
        />
      </template>

      <template v-for="name in DAY_GROUPS" :key="name">
        <section v-if="groups[name].length" class="day-group" :data-group="name">
          <h2 class="day-group__header cb-section cb-group-header">{{ name }}</h2>
          <JobRow v-for="job in groups[name]" :key="job.id" v-bind="rowProps(job, name)" />
        </section>
      </template>

      <!-- Jobs that will not fire on their own: collapsed at the bottom. -->
      <section
        v-if="groups['Not scheduled'].length"
        class="day-group day-group--unscheduled"
        data-group="Not scheduled"
      >
        <h2 class="day-group__header cb-section cb-group-header">
          <button
            type="button"
            class="day-group__toggle"
            :aria-expanded="unscheduledOpen"
            :aria-disabled="filtering ? 'true' : undefined"
            :disabled="filtering"
            :title="filtering ? 'Clear the filter to collapse this group' : undefined"
            aria-controls="upcoming-unscheduled"
            data-test="not-scheduled-toggle"
            @click="toggleUnscheduled"
          >
            <span>Not scheduled ({{ groups['Not scheduled'].length }})</span>
            <q-icon
              name="expand_more"
              size="20px"
              class="day-group__chevron"
              :class="{ 'is-open': unscheduledOpen }"
            />
          </button>
        </h2>
        <!-- A filter searches here too: its matches show without opening the group. -->
        <div v-show="unscheduledOpen" id="upcoming-unscheduled">
          <JobRow
            v-for="job in groups['Not scheduled']"
            :key="job.id"
            v-bind="rowProps(job, 'Not scheduled')"
          />
        </div>
      </section>
    </template>

    <template #detail>
      <router-view />
    </template>
  </MasterDetail>
</template>

<script setup lang="ts">
import { ApiError } from '@cronbot/client';
import type { AgentName, Job } from '@cronbot/protocol';
import { useQuasar } from 'quasar';
import { computed, onMounted, provide, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api';
import JobRow from '../components/JobRow.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import ErrorBanner from '../components/ui/ErrorBanner.vue';
import MasterDetail from '../components/ui/MasterDetail.vue';
import PageHeader from '../components/ui/PageHeader.vue';
import { usePolling } from '../composables/usePolling';
import { useActivityStore } from '../stores/activity';
import { REFRESH_JOBS, useJobsStore, type JobGroup } from '../stores/jobs';
import { useSessionStore } from '../stores/session';

const DAY_GROUPS = ['Today', 'Tomorrow', 'This week', 'Later'] as const;

const $q = useQuasar();
const route = useRoute();
const jobs = useJobsStore();
const activity = useActivityStore();
const wide = computed(() => $q.screen.gt.sm);
const jobOpen = computed(() => route.name === 'job');

const loaded = ref(false);
/** The last failed load, shown above the list until a load succeeds. */
const loadError = ref<string | null>(null);

// A lapsed session goes to sign-in; any other failure is a banner with Retry, not a toast a poll
// would repeat every few seconds.
function onLoadError(e: unknown): void {
  if (e instanceof ApiError && e.status === 401) {
    useSessionStore().handleError(e);
    return;
  }
  loadError.value = e instanceof Error ? e.message : String(e);
}

const { refresh } = usePolling(
  async () => {
    await jobs.load();
    loaded.value = true;
    loadError.value = null;
  },
  undefined,
  { onError: onLoadError },
);
// The job detail in the right pane refreshes this list after an action.
provide(REFRESH_JOBS, refresh);

function retry(): void {
  refresh().catch(onLoadError);
}

const now = computed(() => jobs.now ?? new Date().toISOString());

// ── Filter ─────────────────────────────────────────────────────────────────

const filter = ref<string | null>('');
const query = computed(() => (filter.value ?? '').trim());

function matches(job: Job, q: string): boolean {
  return job.label.toLowerCase().includes(q) || job.text.toLowerCase().includes(q);
}

/** The day groups, narrowed by the filter (label or text, ignoring case). */
const groups = computed((): Record<JobGroup, Job[]> => {
  const all = jobs.groups(now.value);
  const q = query.value.toLowerCase();
  if (!q) return all;
  const out = { ...all };
  for (const name of Object.keys(out) as JobGroup[]) {
    out[name] = out[name].filter((j) => matches(j, q));
  }
  return out;
});
const anyShown = computed(() => Object.values(groups.value).some((g) => g.length > 0));

const showUnscheduled = ref(false);
/** Open when chosen, and while a filter is active so its matches there are not hidden. */
const filtering = computed(() => query.value !== '');
const unscheduledOpen = computed(() => showUnscheduled.value || filtering.value);

function toggleUnscheduled(): void {
  if (!filtering.value) showUnscheduled.value = !showUnscheduled.value;
}

// ── Waiting ────────────────────────────────────────────────────────────────

/** The shell polls the waiting list for the navigation badge; the banner reads the same list. */
const waitingCount = computed(() => activity.waiting.length);
const waitingText = computed(() =>
  waitingCount.value === 1
    ? '1 run is waiting on you'
    : `${waitingCount.value} runs are waiting on you`,
);

// ── Rows ───────────────────────────────────────────────────────────────────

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

/**
 * Under Today and Tomorrow the group heading names the day, so the time column does not repeat it
 * (Today still names an overdue job's day). This week and Later name each row's day.
 */
const SHOW_DAY: Record<JobGroup, boolean | undefined> = {
  Today: undefined,
  Tomorrow: false,
  'This week': true,
  Later: true,
  'Not scheduled': undefined,
};

function rowProps(job: Job, group: JobGroup) {
  return {
    job,
    now: now.value,
    showDay: SHOW_DAY[group],
    lastOutcome: jobs.lastOutcome[job.id] ?? null,
    defaultAgent: defaultAgent.value,
    to: { name: 'job', params: { id: job.id } },
    active: wide.value && jobOpen.value && route.params.id === job.id,
  };
}
</script>

<style scoped>
.upcoming__ask {
  width: 44px;
  height: 44px;
  color: var(--cb-accent);
}
.upcoming__add {
  width: 44px;
  height: 44px;
  margin-right: -10px;
  color: var(--cb-accent);
}

.upcoming__error {
  margin: 12px var(--cb-gutter) 0;
}

.upcoming__filter {
  padding: 12px 16px 4px;
}

.waiting-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 48px;
  margin: 8px 16px 4px;
  padding: 0 12px 0 14px;
  border-radius: var(--cb-radius-control);
  background: var(--cb-status-tint);
  color: var(--cb-text);
  font-weight: 550;
  text-decoration: none;
  transition: background-color 120ms ease;
}
.waiting-banner:hover {
  background: color-mix(in srgb, var(--cb-status) 18%, var(--cb-surface));
}
.waiting-banner__icon {
  color: var(--cb-status);
}
.waiting-banner__text {
  flex: 1;
}
.waiting-banner__chevron {
  color: var(--cb-muted);
}

.upcoming__skeleton {
  padding: 8px 16px;
}
.upcoming__skeleton-row {
  display: flex;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--cb-line);
}
.upcoming__skeleton-main {
  flex: 1;
}

.day-group {
  margin-top: 8px;
}
.day-group--unscheduled .day-group__header {
  padding: 0;
}
.day-group__toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 44px;
  padding: 0 12px 0 16px;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.day-group__toggle:disabled {
  cursor: default;
}
.day-group__toggle:hover:not(:disabled) {
  color: var(--cb-text);
}
.day-group__toggle:focus-visible {
  outline-offset: -2px;
}
.day-group__chevron {
  transition: transform 160ms ease;
}
.day-group__chevron.is-open {
  transform: rotate(180deg);
}

/* Room below the last row. */
.day-group:last-of-type {
  padding-bottom: 24px;
}

@media (min-width: 1024px) {
  .upcoming__filter {
    padding-left: 24px;
    padding-right: 24px;
  }
  .waiting-banner {
    margin-left: 24px;
    margin-right: 24px;
  }
  .upcoming__skeleton {
    padding-left: 24px;
    padding-right: 24px;
  }
  .day-group__header {
    padding-left: 24px;
  }
  .day-group__toggle {
    padding-left: 24px;
  }
}
</style>
