<template>
  <!-- Rendered inside Upcoming or Activity (master-detail), so a plain block, not a q-page. -->
  <div ref="root" class="job-page">
    <PageHeader :title="job ? job.label : `Job ${id}`" :back="{ name: parent.route }" in-pane />

    <div class="job-page__body">
      <div v-if="loadError" class="job-page__error" role="alert" data-test="load-error">
        <span>Couldn't load this job. {{ loadError }}</span>
        <q-btn flat no-caps color="primary" label="Retry" @click="retry" />
      </div>

      <EmptyState
        v-if="missing"
        icon="search_off"
        text="This job no longer exists."
        data-test="gone"
      >
        <q-btn
          flat
          no-caps
          color="primary"
          :label="`Back to ${parent.label}`"
          :to="{ name: parent.route }"
        />
      </EmptyState>

      <!-- First load with nothing cached: the shape of the page, never a blank pane. -->
      <div v-else-if="!job" class="job-page__skeleton" aria-label="Loading the job">
        <q-skeleton type="text" width="70%" />
        <q-skeleton type="text" width="45%" />
        <q-skeleton type="rect" height="40px" class="q-mt-md" />
      </div>

      <template v-if="job">
        <p class="job-text">{{ job.text }}</p>
        <p class="job-schedule" data-test="schedule">{{ schedule }}</p>

        <!-- Actions -->
        <div class="job-actions">
          <q-btn
            unelevated
            color="primary"
            label="Run now"
            class="run-now"
            :loading="busy"
            :disable="job.status === 'awaiting_approval'"
            @click="runNow"
          />
          <q-btn
            outline
            label="Snooze"
            class="snooze"
            :disable="busy || job.status !== 'pending'"
            @click="snoozing = true"
          />
          <q-btn outline label="Edit" class="edit" :to="{ name: 'job-edit', params: { id } }" />
          <q-btn outline icon="more_horiz" aria-label="More actions" class="more">
            <q-menu anchor="bottom right" self="top right">
              <q-list class="job-menu">
                <q-item
                  clickable
                  v-close-popup
                  class="run-quietly"
                  :disable="job.status === 'awaiting_approval'"
                  @click="runQuietly"
                >
                  <q-item-section>Run quietly</q-item-section>
                </q-item>
                <q-item
                  clickable
                  v-close-popup
                  class="mark-done"
                  :disable="job.status === 'done'"
                  @click="markDone"
                >
                  <q-item-section>Mark done</q-item-section>
                </q-item>
                <q-separator />
                <q-item clickable v-close-popup class="delete is-danger" @click="remove">
                  <q-item-section>Delete</q-item-section>
                </q-item>
              </q-list>
            </q-menu>
          </q-btn>
        </div>

        <!-- Details -->
        <section class="job-section">
          <h2 class="cb-section job-section__title">Details</h2>
          <dl class="job-details">
            <div v-for="row in details" :key="row.label" :data-meta="row.label">
              <dt>{{ row.label }}</dt>
              <dd v-if="row.label === 'Folder'" class="job-details__folder">
                <span class="folder-path" dir="rtl"
                  ><bdi>{{ row.value }}</bdi
                  ><q-tooltip>{{ row.value }}</q-tooltip></span
                >
                <span v-if="row.warn" class="tag status-attention">{{ row.warn }}</span>
              </dd>
              <dd v-else>{{ row.value }}</dd>
            </div>
          </dl>
        </section>

        <!-- History -->
        <section class="job-section">
          <h2 class="cb-section job-section__title">History</h2>
          <HistoryStrip :states="summary?.last ?? []" :legacy="stripLegacy" class="job-strip" />

          <div v-if="neededYou.length" class="run-group" data-history="needed-you">
            <h3 class="run-group__title cb-caption">Needed you</h3>
            <RunRow v-for="run in neededYou" :key="run.id" :run="run" />
          </div>

          <div v-if="quiet.length || moreQuietCount > 0" class="run-group" data-history="quiet">
            <h3 class="run-group__title cb-caption">Quiet</h3>
            <RunRow v-if="latestQuiet" :run="latestQuiet" />
            <template v-if="showAllQuiet">
              <RunRow v-for="run in quiet.slice(1)" :key="run.id" :run="run" />
            </template>
            <q-btn
              v-else-if="moreQuietCount > 0"
              flat
              no-caps
              color="primary"
              class="show-quiet run-group__more"
              :label="`Show ${moreQuietCount} more quiet runs`"
              @click="showAllQuiet = true"
            />
          </div>

          <!-- Snoozed, failed, degraded, skipped, running and imported runs: a failure is never hidden. -->
          <div v-if="otherRuns.length" class="run-group" data-history="other">
            <h3 class="run-group__title cb-caption">Other runs</h3>
            <RunRow v-for="run in otherRuns" :key="run.id" :run="run" />
          </div>

          <q-btn
            v-if="nextBefore && (showAllQuiet || moreQuietCount === 0)"
            flat
            no-caps
            color="primary"
            class="older run-group__more"
            label="Load older runs"
            :loading="loadingOlder"
            @click="loadOlder"
          />
        </section>
      </template>
    </div>

    <SnoozeDialog v-if="job" v-model="snoozing" :tz="job.tz" @snooze="snooze" />

    <!-- One confirm for Run now, Mark done and Delete. -->
    <q-dialog v-model="confirming.open" @hide="answer(false)">
      <q-card class="confirm-dialog">
        <q-card-section class="confirm-dialog__head">
          <h2 class="confirm-dialog__title">{{ confirming.title }}</h2>
          <p class="confirm-dialog__body">{{ confirming.message }}</p>
        </q-card-section>
        <q-card-actions align="right" class="confirm-dialog__actions">
          <q-btn flat label="Cancel" class="confirm-cancel" @click="answer(false)" />
          <q-btn
            unelevated
            :color="confirming.danger ? undefined : 'primary'"
            :label="confirming.ok"
            class="confirm-ok"
            :class="{ 'is-danger-fill': confirming.danger }"
            @click="answer(true)"
          />
        </q-card-actions>
      </q-card>
    </q-dialog>
  </div>
</template>

<script setup lang="ts">
import { ApiError } from '@cronbot/client';
import type { Job, Options, Run, RunState, RunSummary, SnoozeNext } from '@cronbot/protocol';
import { computed, inject, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '../api';
import HistoryStrip from '../components/HistoryStrip.vue';
import SnoozeDialog from '../components/SnoozeDialog.vue';
import EmptyState from '../components/ui/EmptyState.vue';
import PageHeader from '../components/ui/PageHeader.vue';
import RunRow from '../components/ui/RunRow.vue';
import { usePolling } from '../composables/usePolling';
import { formatWhen } from '../format';
import { notify, notifyWarnings } from '../notify';
import { scheduleSentence } from '../schedule';
import { REFRESH_JOBS, useJobsStore } from '../stores/jobs';
import { useSessionStore } from '../stores/session';

/** Runs per history page. */
const PAGE = 50;
const NEEDED_YOU: readonly RunState[] = ['needs_you', 'no_report'];

const route = useRoute();
const router = useRouter();
const jobsStore = useJobsStore();
/** Upcoming's list refresh when this page is its right pane; absent under Activity. */
const refreshJobs = inject(REFRESH_JOBS, null);
const root = ref<HTMLElement | null>(null);

const id = computed(() => String(route.params.id));
/** The page this job opened from: back (phone) and close (wide) return to it. */
const parent = computed(() =>
  route.name === 'activity-job'
    ? { route: 'activity', label: 'Activity' }
    : { route: 'upcoming', label: 'Upcoming' },
);

const loaded = ref<Job | null>(null);
// Upcoming's list already has the job: show it at once while the detail loads.
const missing = ref(false);
// After a 404 the store's cached copy is stale: show only the gone message.
const job = computed(() =>
  missing.value ? null : (loaded.value ?? jobsStore.byId(id.value) ?? null),
);
const summary = ref<RunSummary | null>(null);
const recent = ref<Run[]>([]);
/** Pages loaded with "Load older runs", kept across polls. */
const older = ref<Run[]>([]);
const nextBefore = ref<string | null>(null);
const loadingOlder = ref(false);
const showAllQuiet = ref(false);
const busy = ref(false);
const snoozing = ref(false);
const options = ref<Options | null>(null);
/** The last failed load other than a 404, shown above the job until a load succeeds. */
const loadError = ref<string | null>(null);

async function load(): Promise<void> {
  const ref_ = id.value;
  try {
    const [res, sum, page] = await Promise.all([
      api.getJob(ref_),
      api.jobRunsSummary(ref_),
      api.runsPage({ job: ref_, limit: PAGE }),
    ]);
    if (ref_ !== id.value) return; // the pane moved to another job meanwhile
    loaded.value = res.job;
    missing.value = false;
    loadError.value = null;
    summary.value = sum;
    recent.value = page.runs;
    if (!older.value.length) nextBefore.value = page.next_before ?? null;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      loaded.value = null;
      missing.value = true;
      loadError.value = null;
      return;
    }
    throw e;
  }
}

// A lapsed session goes to sign-in; any other failure is a banner with Retry, not a toast a poll
// would repeat every few seconds.
function onLoadError(e: unknown): void {
  if (e instanceof ApiError && e.status === 401) {
    useSessionStore().handleError(e);
    return;
  }
  loadError.value = e instanceof Error ? e.message : String(e);
}

const { refresh } = usePolling(load, undefined, { onError: onLoadError });

function retry(): void {
  refresh().catch(onLoadError);
}

onMounted(() => {
  api.options().then(
    (o) => {
      options.value = o;
    },
    (e: unknown) => useSessionStore().handleError(e),
  );
});

// The right pane reuses this page when another job is picked. Leaving the job route also changes
// the params before this page unmounts: that is not a new job.
watch(id, () => {
  if (route.name !== 'job' && route.name !== 'activity-job') return;
  loaded.value = null;
  missing.value = false;
  loadError.value = null;
  summary.value = null;
  recent.value = [];
  older.value = [];
  nextBefore.value = null;
  showAllQuiet.value = false;
  // Beside the list the pane scrolls on its own: another job starts at its top.
  const pane = root.value?.closest<HTMLElement>('[data-pane="detail"]');
  if (pane) pane.scrollTop = 0;
  refresh().catch(onLoadError);
});

const schedule = computed(() =>
  job.value ? scheduleSentence(job.value, jobsStore.now ?? new Date().toISOString()) : '',
);

// ── History ────────────────────────────────────────────────────────────────

const runs = computed(() => {
  const seen = new Set(recent.value.map((r) => r.id));
  return [...recent.value, ...older.value.filter((r) => !seen.has(r.id))];
});
// An imported run says nothing about whether the job needed you or was quiet: it goes with the
// other runs, never under Needed you.
const neededYou = computed(() =>
  runs.value.filter((r) => !r.legacy && NEEDED_YOU.includes(r.state)),
);
const quiet = computed(() => runs.value.filter((r) => !r.legacy && r.state === 'nothing'));
const latestQuiet = computed(() => quiet.value[0] ?? null);
const otherRuns = computed(() =>
  runs.value.filter((r) => r.legacy || (r.state !== 'nothing' && !NEEDED_YOU.includes(r.state))),
);
/** All quiet runs, counting those not loaded yet. */
const quietTotal = computed(() => Math.max(summary.value?.counts.nothing ?? 0, quiet.value.length));
/** Quiet runs beyond the one shown (the latest, when it is loaded). */
const moreQuietCount = computed(() => quietTotal.value - Math.min(1, quiet.value.length));

/**
 * Which strip cells are imported runs. The summary's states and the first page of runs come newest
 * first in the same order, so a cell is matched to the loaded run at its index.
 */
const stripLegacy = computed(() =>
  (summary.value?.last ?? []).map((state, i) => {
    const r = recent.value[i];
    return !!r && r.state === state && r.legacy;
  }),
);

async function loadOlder(): Promise<void> {
  if (!nextBefore.value) return;
  loadingOlder.value = true;
  try {
    const page = await api.runsPage({ job: id.value, before: nextBefore.value, limit: PAGE });
    older.value = [...older.value, ...page.runs];
    nextBefore.value = page.next_before ?? null;
  } catch (e) {
    useSessionStore().handleError(e);
  } finally {
    loadingOlder.value = false;
  }
}

// Expanding the quiet runs pulls the next page when the loaded ones are not all of them.
watch(showAllQuiet, (all) => {
  if (all && quiet.value.length < quietTotal.value && nextBefore.value) void loadOlder();
});

// ── Details ────────────────────────────────────────────────────────────────

const FOLDER_WARN = { missing: 'Missing', untrusted: 'Not trusted' } as const;

const details = computed(() => {
  const j = job.value;
  if (!j) return [];
  const agent = j.agent ?? options.value?.defaults.agent ?? null;
  const agentMode = agent ? options.value?.default_permission_mode?.[agent] : undefined;
  const mode = j.permission_mode ?? agentMode ?? 'default';
  const created = formatWhen(j.created_at, new Date().toISOString());
  const rows: { label: string; value: string; warn?: string }[] = [
    {
      label: 'Agent',
      value: agent ? `${agent}${j.agent === null ? ' (default)' : ''}` : 'The default agent',
    },
    {
      label: 'Permission mode',
      value: `${mode}${j.permission_mode === null ? " (the agent's default)" : ''}`,
    },
    {
      label: 'Folder',
      value: j.cwd,
      ...(!j.derived.cwd_exists
        ? { warn: FOLDER_WARN.missing }
        : !j.derived.cwd_trusted
          ? { warn: FOLDER_WARN.untrusted }
          : {}),
    },
    { label: 'Workspace', value: j.workspace },
    { label: 'Time zone', value: j.tz },
    { label: 'Created', value: j.origin?.tool ? `${created} via ${j.origin.tool}` : created },
  ];
  return rows;
});

// ── Actions ────────────────────────────────────────────────────────────────

const confirming = reactive({
  open: false,
  title: '',
  message: '',
  ok: 'OK',
  danger: false,
  resolve: null as ((yes: boolean) => void) | null,
});

function confirm(c: { title: string; message: string; ok: string; danger?: boolean }) {
  return new Promise<boolean>((resolve) => {
    Object.assign(confirming, { open: true, danger: false, ...c, resolve });
  });
}

function answer(yes: boolean): void {
  const resolve = confirming.resolve;
  confirming.resolve = null;
  confirming.open = false;
  resolve?.(yes);
}

/** Runs one action, then reloads this job and Upcoming's list. */
async function act(action: () => Promise<void>): Promise<void> {
  busy.value = true;
  try {
    await action();
  } catch (e) {
    // A one-off's Run now while a dispatch holds the job (a double tap, Review Focus 4).
    if (e instanceof ApiError && e.status === 409) {
      notify('warning', 'Already running');
    } else {
      useSessionStore().handleError(e);
    }
  } finally {
    busy.value = false;
  }
  await Promise.all([refresh(), refreshJobs?.()]).catch((e: unknown) =>
    useSessionStore().handleError(e),
  );
}

async function fire(opts: { quiet?: boolean; consume: boolean }, started: string): Promise<void> {
  const res = await api.fire(id.value, opts);
  notify('positive', started);
  notifyWarnings(res.warnings);
}

async function runNow(): Promise<void> {
  const j = job.value;
  if (!j) return;
  // A scheduled one-off: running it now is its run, so it would not run again later.
  if (!j.every && j.status === 'pending') {
    const yes = await confirm({
      title: 'Run it now?',
      message: 'This replaces the scheduled run.',
      ok: 'Run now',
    });
    if (!yes) return;
    await act(() => fire({ consume: true }, 'Started'));
  } else {
    await act(() => fire({ consume: false }, 'Started'));
  }
}

async function runQuietly(): Promise<void> {
  await act(() => fire({ quiet: true, consume: false }, 'Started quietly'));
}

async function snooze(body: SnoozeNext): Promise<void> {
  await act(async () => {
    const res = await api.snoozeNext(id.value, body);
    notify('positive', 'Next run snoozed');
    notifyWarnings(res.warnings);
  });
}

async function markDone(): Promise<void> {
  const yes = await confirm({
    title: 'Mark this job done?',
    message: 'It will not run again.',
    ok: 'Mark done',
  });
  if (!yes) return;
  await act(async () => {
    const res = await api.done(id.value);
    notifyWarnings(res.warnings);
  });
}

async function remove(): Promise<void> {
  const yes = await confirm({
    title: 'Delete this job?',
    message: 'It stops running and leaves your list.',
    ok: 'Delete',
    danger: true,
  });
  if (!yes) return;
  busy.value = true;
  try {
    await api.removeJob(id.value);
  } catch (e) {
    useSessionStore().handleError(e);
    return;
  } finally {
    busy.value = false;
  }
  notify('positive', 'Deleted');
  await router.push({ name: parent.value.route });
  await refreshJobs?.().catch((e: unknown) => useSessionStore().handleError(e));
}
</script>

<style scoped>
.job-page__body {
  padding: 16px 16px 32px;
}

.job-page__error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
  padding: 6px 6px 6px 14px;
  border-radius: var(--cb-radius-control);
  background: var(--cb-danger-tint);
}

.job-page__skeleton {
  max-width: 40rem;
}

.job-text {
  margin: 0;
  max-width: 44rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.job-schedule {
  margin: 8px 0 0;
  max-width: 44rem;
  color: var(--cb-muted);
  font-variant-numeric: tabular-nums;
}

/* ── Actions ─────────────────────────────────────────────────────────── */

.job-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 20px;
}
.job-actions .q-btn {
  min-height: 44px;
}
.more {
  width: 44px;
  padding: 0;
}
/* Phones: Run now takes the first row; the others share the second. */
@media (max-width: 1023.98px) {
  .run-now {
    flex: 1 1 100%;
  }
  .snooze,
  .edit {
    flex: 1 1 0;
  }
}
.job-menu {
  min-width: 180px;
  padding: 4px 0;
}
.job-menu .q-item {
  min-height: 44px;
}
.is-danger {
  color: var(--cb-danger);
}

/* ── Sections ────────────────────────────────────────────────────────── */

.job-section {
  margin-top: 28px;
}
.job-section__title {
  margin: 0 0 10px;
}

.job-details {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  column-gap: 24px;
  row-gap: 8px;
  margin: 0;
}
.job-details > div {
  display: contents;
}
.job-details dt {
  color: var(--cb-muted);
}
.job-details dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}
.job-details__folder {
  display: flex;
  align-items: center;
  gap: 8px;
}
/* Long paths lose their start, not their end: the folder's own name stays in view. */
.folder-path {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
}
.tag {
  flex: none;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--cb-status-tint);
  color: color-mix(in srgb, var(--cb-status) 78%, var(--cb-text));
  font-size: 12.5px;
  line-height: 20px;
  font-weight: 560;
}

/* ── History ─────────────────────────────────────────────────────────── */

.job-strip {
  margin-bottom: 4px;
}
/* Runs run edge to edge of the pane, as list rows do. */
.run-group {
  margin: 16px -16px 0;
}
.run-group__title {
  margin: 0;
  padding: 0 16px 6px;
  border-bottom: 1px solid var(--cb-line);
  font-weight: 550;
}
.run-group__more {
  min-height: 44px;
  margin: 4px 0 0 4px;
}

/* ── Confirm ─────────────────────────────────────────────────────────── */

.confirm-dialog {
  width: 360px;
  max-width: calc(100vw - 32px);
}
.confirm-dialog__head {
  padding: 20px 20px 8px;
}
.confirm-dialog__title {
  margin: 0;
  font-size: 18px;
  line-height: 24px;
  font-weight: 650;
}
.confirm-dialog__body {
  margin: 6px 0 0;
  color: var(--cb-muted);
}
.confirm-dialog__actions {
  padding: 8px 12px 12px;
}
.is-danger-fill {
  background: var(--cb-danger);
  color: var(--cb-on-accent);
}

@media (min-width: 1024px) {
  .job-page__body {
    padding: 20px 24px 40px;
  }
  .run-group {
    margin-left: -24px;
    margin-right: -24px;
  }
  .run-group__title {
    padding-left: 24px;
    padding-right: 24px;
  }
}
</style>
