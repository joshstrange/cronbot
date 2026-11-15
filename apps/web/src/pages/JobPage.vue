<template>
  <!-- Rendered inside Upcoming or Activity (master-detail), so a plain block, not a q-page. -->
  <div class="q-pa-md job-page">
    <div class="row no-wrap items-center">
      <span v-if="job" class="kind text-weight-bold q-mr-sm">{{ kindIcon(job) }}</span>
      <div class="col text-h6 ellipsis">{{ job ? job.label : `Job ${id}` }}</div>
      <q-btn flat round icon="close" aria-label="Close" :to="{ name: parentRoute }" />
    </div>

    <div v-if="missing" class="q-mt-md" data-test="gone">
      <div class="text-grey">This job no longer exists.</div>
      <q-btn
        flat
        no-caps
        color="primary"
        class="q-mt-sm"
        label="Back to Upcoming"
        :to="{ name: 'upcoming' }"
      />
    </div>

    <template v-if="job">
      <div class="q-mt-xs job-text">{{ job.text }}</div>

      <!-- Actions -->
      <div class="row q-gutter-sm q-mt-md items-center actions">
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
        <q-btn flat round icon="more_horiz" aria-label="More actions" class="more">
          <q-menu>
            <q-list style="min-width: 160px">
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
              <q-item clickable v-close-popup class="delete text-negative" @click="remove">
                <q-item-section>Delete</q-item-section>
              </q-item>
            </q-list>
          </q-menu>
        </q-btn>
      </div>

      <!-- Meta -->
      <q-list dense class="q-mt-md meta">
        <q-item v-for="row in meta" :key="row.label" :data-meta="row.label">
          <q-item-section class="meta-label">{{ row.label }}</q-item-section>
          <q-item-section>
            <span>
              {{ row.value }}
              <q-badge v-if="row.warn" color="warning" text-color="black" :label="row.warn" />
            </span>
          </q-item-section>
        </q-item>
      </q-list>

      <!-- History -->
      <div class="text-subtitle1 q-mt-lg">History</div>
      <HistoryStrip :states="summary?.last ?? []" class="q-mt-xs" />

      <q-list v-if="neededYou.length" class="q-mt-md" data-history="needed-you">
        <q-item-label header>Needed you</q-item-label>
        <RunItem v-for="run in neededYou" :key="run.id" :run="run" />
      </q-list>

      <q-list v-if="quiet.length || moreQuietCount > 0" class="q-mt-md" data-history="quiet">
        <q-item-label header>Quiet</q-item-label>
        <RunItem v-if="latestQuiet" :run="latestQuiet" />
        <template v-if="showAllQuiet">
          <RunItem v-for="run in quiet.slice(1)" :key="run.id" :run="run" />
        </template>
        <q-item v-else-if="moreQuietCount > 0">
          <q-btn
            flat
            dense
            no-caps
            color="primary"
            class="show-quiet"
            :label="`Show ${moreQuietCount} more quiet runs`"
            @click="showAllQuiet = true"
          />
        </q-item>
      </q-list>

      <!-- Snoozed, failed, degraded, skipped and running runs, so a failure is never hidden. -->
      <q-list v-if="otherRuns.length" class="q-mt-md" data-history="other">
        <q-item-label header>Other runs</q-item-label>
        <RunItem v-for="run in otherRuns" :key="run.id" :run="run" />
      </q-list>

      <q-btn
        v-if="nextBefore && (showAllQuiet || moreQuietCount === 0)"
        flat
        dense
        no-caps
        color="primary"
        class="q-mt-sm older"
        label="Load older runs"
        :loading="loadingOlder"
        @click="loadOlder"
      />
    </template>

    <SnoozeDialog v-if="job" v-model="snoozing" :tz="job.tz" @snooze="snooze" />

    <!-- One confirm for Run now, Mark done and Delete. -->
    <q-dialog v-model="confirming.open" @hide="answer(false)">
      <q-card class="confirm-dialog">
        <q-card-section>{{ confirming.message }}</q-card-section>
        <q-card-actions align="right">
          <q-btn flat label="Cancel" class="confirm-cancel" @click="answer(false)" />
          <q-btn
            flat
            :color="confirming.danger ? 'negative' : 'primary'"
            :label="confirming.ok"
            class="confirm-ok"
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
import RunItem from '../components/RunItem.vue';
import SnoozeDialog from '../components/SnoozeDialog.vue';
import { usePolling } from '../composables/usePolling';
import { everyText, formatWhen, kindIcon } from '../format';
import { notify, notifyWarnings } from '../notify';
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

const id = computed(() => String(route.params.id));
const parentRoute = computed(() => (route.name === 'activity-job' ? 'activity' : 'upcoming'));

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
    summary.value = sum;
    recent.value = page.runs;
    if (!older.value.length) nextBefore.value = page.next_before ?? null;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) {
      loaded.value = null;
      missing.value = true;
      return;
    }
    throw e;
  }
}

const { refresh } = usePolling(load);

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
  summary.value = null;
  recent.value = [];
  older.value = [];
  nextBefore.value = null;
  showAllQuiet.value = false;
  refresh().catch((e: unknown) => useSessionStore().handleError(e));
});

const runs = computed(() => {
  const seen = new Set(recent.value.map((r) => r.id));
  return [...recent.value, ...older.value.filter((r) => !seen.has(r.id))];
});
const neededYou = computed(() => runs.value.filter((r) => NEEDED_YOU.includes(r.state)));
const quiet = computed(() => runs.value.filter((r) => r.state === 'nothing'));
const latestQuiet = computed(() => quiet.value[0] ?? null);
const otherRuns = computed(() =>
  runs.value.filter((r) => r.state !== 'nothing' && !NEEDED_YOU.includes(r.state)),
);
/** All quiet runs, counting those not loaded yet. */
const quietTotal = computed(() => Math.max(summary.value?.counts.nothing ?? 0, quiet.value.length));
/** Quiet runs beyond the one shown (the latest, when it is loaded). */
const moreQuietCount = computed(() => quietTotal.value - Math.min(1, quiet.value.length));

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

const meta = computed(() => {
  const j = job.value;
  if (!j) return [];
  const agent = j.agent ?? options.value?.defaults.agent ?? null;
  const mode =
    j.permission_mode ?? (agent && options.value?.default_permission_mode[agent]) ?? 'default';
  const next = j.derived.next_fire_instant;
  const rows: { label: string; value: string; warn?: string }[] = [
    {
      label: 'Schedule',
      value: j.every ? `${everyText(j.every)}${j.until ? `, until ${j.until}` : ''}` : 'once',
    },
    {
      label: 'Next run',
      value:
        j.status === 'pending' && next
          ? formatWhen(next, new Date().toISOString())
          : (j.derived.error ?? j.status.replace('_', ' ')),
    },
    {
      label: 'Agent',
      value: `${agent ?? 'default agent'} · ${mode}${j.agent === null ? ' (default)' : ''}`,
    },
    {
      label: 'Folder',
      value: j.cwd,
      ...(!j.derived.cwd_exists
        ? { warn: 'missing' }
        : !j.derived.cwd_trusted
          ? { warn: 'not trusted' }
          : {}),
    },
    { label: 'Workspace', value: j.workspace },
    {
      label: 'Created from',
      value: `${j.origin?.tool ?? 'unknown'}, ${formatWhen(j.created_at, new Date().toISOString())}`,
    },
  ];
  return rows;
});

// ── Actions ────────────────────────────────────────────────────────────────

const confirming = reactive({
  open: false,
  message: '',
  ok: 'OK',
  danger: false,
  resolve: null as ((yes: boolean) => void) | null,
});

function confirm(message: string, ok: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    Object.assign(confirming, { open: true, message, ok, danger, resolve });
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
    if (!(await confirm('This replaces the scheduled run.', 'Run now'))) return;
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
  if (!(await confirm('Mark this job done? It will not run again.', 'Mark done'))) return;
  await act(async () => {
    const res = await api.done(id.value);
    notifyWarnings(res.warnings);
  });
}

async function remove(): Promise<void> {
  if (!(await confirm('Delete this job?', 'Delete', true))) return;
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
  await router.push({ name: 'upcoming' });
  await refreshJobs?.().catch((e: unknown) => useSessionStore().handleError(e));
}
</script>

<style scoped>
.kind {
  font-size: 1.2rem;
}
.job-text {
  white-space: pre-wrap;
}
.meta-label {
  max-width: 120px;
  opacity: 0.7;
}
</style>
