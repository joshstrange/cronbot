<template>
  <div class="form-page">
    <PageHeader :title="editId ? 'Edit job' : 'New job'" :back="backTo" />

    <div class="form-page__body">
      <p v-if="!editId" class="cb-caption form-page__ask" data-test="ask-link">
        Rather just say it?
        <router-link :to="{ name: 'ask' }">Ask instead</router-link>, and an agent fills this in.
      </p>
      <div v-if="formError" class="cb-callout status-danger" role="alert" data-test="form-error">
        <q-icon name="error_outline" size="18px" class="cb-callout__icon" aria-hidden="true" />
        <span>{{ formError }}</span>
      </div>

      <ErrorBanner
        v-if="loadError"
        message="Couldn't load the form."
        :detail="loadError"
        data-test="load-error"
        @retry="loadForm"
      />

      <div v-else-if="!opts" class="form-skeleton" aria-busy="true" aria-label="Loading the form">
        <q-skeleton v-for="n in 5" :key="n" type="rect" height="56px" />
      </div>

      <template v-if="opts">
        <section class="form-section" data-section="what" aria-labelledby="form-what">
          <h2 id="form-what" class="cb-section form-section__title" data-test="section-title">
            What
          </h2>
          <div data-field="label">
            <q-input
              v-model="form.label"
              outlined
              label="Label"
              hint="Optional: a short name, made from the text when empty"
              :error="!!errors.label"
              :error-message="errors.label"
            />
          </div>
          <div data-field="text">
            <q-input
              v-model="form.text"
              type="textarea"
              autogrow
              outlined
              label="What to check"
              :error="!!errors.text"
              :error-message="errors.text"
            />
          </div>
          <div data-field="context">
            <q-input
              v-model="form.context"
              type="textarea"
              autogrow
              outlined
              label="Context for a cold agent"
              hint="Optional: what an agent starting from nothing needs to know"
              :error="!!errors.context"
              :error-message="errors.context"
            />
          </div>
        </section>

        <section class="form-section" data-section="when" aria-labelledby="form-when">
          <h2 id="form-when" class="cb-section form-section__title" data-test="section-title">
            When
          </h2>
          <PresetChips :preset="form.preset" :every="every(form)" @pick="pickPreset" />

          <div data-field="start">
            <div class="form-row form-row--start">
              <q-input
                :model-value="form.date ?? ''"
                type="date"
                outlined
                stack-label
                label="First run date"
                :error="!!errors.start"
                hide-bottom-space
                @update:model-value="pickDate"
              />
              <q-input
                :model-value="form.time"
                type="time"
                outlined
                stack-label
                label="Time"
                :error="!!errors.start"
                hide-bottom-space
                @update:model-value="pickTime"
              />
            </div>
            <p v-if="errors.start" class="field-error">{{ errors.start }}</p>
            <p v-else-if="tzNote" class="cb-caption field-note">{{ tzNote }}</p>
          </div>

          <div data-field="tz">
            <q-input
              v-model="form.tz"
              outlined
              label="Time zone"
              hint="An IANA name, e.g. America/New_York"
              :error="!!errors.tz"
              :error-message="errors.tz"
            />
          </div>

          <SegmentedControl
            v-model="form.repeats"
            :options="REPEAT_OPTIONS"
            label="Repeat"
            spread
            data-test="repeat-toggle"
          />

          <div v-if="form.repeats" data-field="every" class="form-row form-row--every">
            <q-input
              v-model.number="form.everyN"
              type="number"
              min="1"
              outlined
              label="Every"
              :error="!!errors.every"
              :error-message="errors.every"
            />
            <q-select
              v-model="form.everyUnit"
              outlined
              emit-value
              map-options
              label="Unit"
              :options="UNIT_OPTIONS"
              hint="At least 1 hour"
            />
          </div>

          <div v-if="form.repeats" data-field="until">
            <q-input
              v-model="form.until"
              type="date"
              outlined
              stack-label
              clearable
              label="Until (optional)"
              :error="!!errors.until"
              :error-message="errors.until"
            />
          </div>

          <NextRunsPreview
            :next="preview?.next ?? []"
            :warnings="otherWarnings"
            :rephased="preview?.rephased ?? null"
            :loading="previewLoading"
            :hint="previewHint"
          />
        </section>

        <section class="form-section" data-section="where" aria-labelledby="form-where">
          <h2 id="form-where" class="cb-section form-section__title" data-test="section-title">
            Where
          </h2>
          <div data-field="agent">
            <q-select
              v-model="form.agent"
              outlined
              emit-value
              map-options
              label="Agent"
              :options="agentOptions"
              :error="!!errors.agent"
              :error-message="errors.agent"
            />
          </div>
          <div data-field="cwd">
            <q-select
              v-model="form.cwd"
              outlined
              emit-value
              map-options
              label="Folder"
              :options="folderOptions"
              :error="!!errors.cwd"
              :error-message="errors.cwd"
            >
              <template #option="scope">
                <q-item v-bind="scope.itemProps">
                  <q-item-section>
                    <q-item-label>{{ scope.opt.label }}</q-item-label>
                    <q-item-label caption>{{ scope.opt.caption }}</q-item-label>
                  </q-item-section>
                </q-item>
              </template>
            </q-select>
            <div
              v-for="w in cwdWarnings"
              :key="w.message"
              class="cb-callout status-attention form-callout"
              role="status"
              data-test="cwd-warning"
            >
              <q-icon
                name="warning_amber"
                size="18px"
                class="cb-callout__icon"
                aria-hidden="true"
              />
              <span>{{ w.message }}</span>
            </div>
          </div>
          <div data-field="workspace">
            <q-select
              v-model="form.workspace"
              outlined
              emit-value
              map-options
              label="Workspace"
              :options="workspaceOptions"
              :hint="opts.workspaces_status === 'ok' ? undefined : opts.workspaces_status"
              :error="!!errors.workspace"
              :error-message="errors.workspace"
            />
          </div>
        </section>

        <section class="form-section" data-section="advanced">
          <h2 class="cb-section form-section__title">
            <button
              type="button"
              class="disclosure"
              :class="{ 'is-open': advancedOpen }"
              :aria-expanded="advancedOpen"
              aria-controls="form-advanced"
              @click="advancedOpen = !advancedOpen"
            >
              <span data-test="section-title">Advanced</span>
              <q-icon name="expand_more" size="22px" class="disclosure__icon" aria-hidden="true" />
            </button>
          </h2>
          <div v-show="advancedOpen" id="form-advanced" class="form-section__body">
            <div data-field="permission_mode">
              <q-select
                v-model="form.permission_mode"
                outlined
                emit-value
                map-options
                label="Permission mode"
                hint="As strict as the agent's own setting, or stricter"
                :options="permissionOptions"
                :error="!!errors.permission_mode"
                :error-message="errors.permission_mode"
              />
            </div>
          </div>
        </section>
      </template>
    </div>

    <div class="form-footer" data-test="form-footer">
      <div class="form-footer__inner">
        <p
          v-if="saveHint"
          id="save-hint"
          class="cb-caption form-footer__hint"
          data-test="save-hint"
        >
          {{ saveHint }}
        </p>
        <div class="form-footer__actions">
          <q-btn flat no-caps label="Cancel" class="form-footer__btn" @click="leave" />
          <q-btn
            color="primary"
            unelevated
            no-caps
            label="Save"
            class="form-footer__btn"
            :loading="saving"
            :disable="!canSave"
            :aria-describedby="saveHint ? 'save-hint' : undefined"
            @click="save"
          />
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ApiError } from '@cronbot/client';
import type {
  AgentName,
  CreateJob,
  EditJob,
  Job,
  Options,
  PermissionMode,
  Preset,
  PreviewResponse,
  Warning,
} from '@cronbot/protocol';
import { Notify } from 'quasar';
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router';
import NextRunsPreview from '../components/NextRunsPreview.vue';
import PresetChips from '../components/PresetChips.vue';
import ErrorBanner from '../components/ui/ErrorBanner.vue';
import PageHeader from '../components/ui/PageHeader.vue';
import SegmentedControl from '../components/ui/SegmentedControl.vue';
import { api } from '../api';
import { agentName } from '../format';
import { useOptionsStore } from '../stores/options';
import { useSessionStore } from '../stores/session';

type Unit = 'm' | 'h' | 'd' | 'w' | 'mo' | 'y';

/** Everything the form edits. Times stay strings: the server resolves them in the job's tz. */
interface FormState {
  text: string;
  context: string;
  repeats: boolean;
  preset: Preset | null;
  /** `YYYY-MM-DD`, a wall-clock date in the job's tz. */
  date: string | null;
  /** `HH:MM` in the job's tz. */
  time: string;
  everyN: number;
  everyUnit: Unit;
  /** `YYYY-MM-DD`; empty or null for none. */
  until: string | null;
  cwd: string | null;
  agent: AgentName;
  /** '' is the agent's default. */
  permission_mode: PermissionMode | '';
  workspace: string;
  label: string;
  tz: string;
}

/** Where a server error is shown. `start` covers `at` and `preset`. */
type Field =
  | 'text'
  | 'context'
  | 'start'
  | 'every'
  | 'until'
  | 'cwd'
  | 'agent'
  | 'permission_mode'
  | 'workspace'
  | 'label'
  | 'tz';

const UNIT_OPTIONS: Array<{ label: string; value: Unit }> = [
  { label: 'minutes', value: 'm' },
  { label: 'hours', value: 'h' },
  { label: 'days', value: 'd' },
  { label: 'weeks', value: 'w' },
  { label: 'months', value: 'mo' },
  { label: 'years', value: 'y' },
];

const EVERY_RE = /^(\d+)(mo|m|h|d|w|y)$/;
const DEBOUNCE_MS = 400;
const AGENTS: readonly AgentName[] = ['claude', 'codex'];
/** Fields inside the collapsed Advanced section: an error in one opens it. */
const ADVANCED: readonly Field[] = ['permission_mode'];

const route = useRoute();
const router = useRouter();
const session = useSessionStore();
const optionsStore = useOptionsStore();

const editId = route.name === 'job-edit' ? String(route.params.id) : null;
/** Leaving an edit goes back to the job; leaving a new job goes back to Upcoming. */
const jobRoute = ['calendar-job', 'activity-job'].includes(String(route.query.from))
  ? String(route.query.from)
  : 'job';
const backTo: RouteLocationRaw = editId
  ? { name: jobRoute, params: { id: editId } }
  : { name: 'upcoming' };
const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;

const opts = ref<Options | null>(null);
const original = ref<Job | null>(null);
const form = reactive<FormState>({
  text: '',
  context: '',
  repeats: false,
  preset: null,
  date: null,
  time: '09:00',
  everyN: 1,
  everyUnit: 'd',
  until: '',
  cwd: null,
  agent: 'claude',
  permission_mode: '',
  workspace: '',
  label: '',
  tz: '',
});
/** The form as loaded; an edit sends only what differs from it. */
let initial: FormState | null = null;

const preview = ref<PreviewResponse | null>(null);
const previewLoading = ref(false);
const errors = ref<Partial<Record<Field, string>>>({});
const formError = ref<string | null>(null);
const saving = ref(false);
const advancedOpen = ref(false);

// --- loading ------------------------------------------------------------------

function blank(o: Options): FormState {
  return {
    ...form,
    time: `${String(o.defaults.hour).padStart(2, '0')}:00`,
    cwd: o.defaults.cwd,
    agent: o.defaults.agent,
    workspace: o.defaults.workspace,
    tz: o.host_tz,
  };
}

function fromJob(job: Job, o: Options): FormState {
  // The naive due is already the job's wall clock; splitting it is not time math.
  const every = job.every ? EVERY_RE.exec(job.every) : null;
  return {
    text: job.text,
    context: job.context ?? '',
    repeats: job.every !== null,
    preset: null,
    date: job.due.slice(0, 10),
    time: job.due.slice(11, 16),
    everyN: every ? Number(every[1]) : 1,
    everyUnit: every ? (every[2] as Unit) : 'd',
    until: job.until?.slice(0, 10) ?? '',
    cwd: job.cwd,
    agent: job.agent ?? o.defaults.agent,
    permission_mode: job.permission_mode ?? '',
    workspace: job.workspace,
    label: job.label,
    tz: job.tz,
  };
}

let timer: ReturnType<typeof setTimeout> | undefined;
let seq = 0;

/** A failed load of the form's options or the job, shown with Retry instead of the form. */
const loadError = ref<string | null>(null);

const REPEAT_OPTIONS = [
  { label: 'Once', value: false },
  { label: 'Repeats', value: true },
] as const;

async function loadForm(): Promise<void> {
  loadError.value = null;
  try {
    const o = await optionsStore.load();
    if (editId) {
      const { job } = await api.getJob(editId);
      original.value = job;
      Object.assign(form, fromJob(job, o));
    } else {
      Object.assign(form, blank(o));
    }
    initial = { ...form };
    opts.value = o;
    schedulePreview();
  } catch (e) {
    // A lapsed session goes to sign-in; anything else is a banner with Retry, never a skeleton
    // that waits forever.
    if (e instanceof ApiError && e.status === 401) session.handleError(e);
    else loadError.value = e instanceof Error ? e.message : String(e);
  }
}

onMounted(loadForm);

onUnmounted(() => {
  clearTimeout(timer);
  seq += 1;
});

// --- choices ------------------------------------------------------------------

function every(f: FormState): string | null {
  return f.repeats ? `${f.everyN}${f.everyUnit}` : null;
}

function pickPreset(choice: { preset: Preset; every: string | null }): void {
  form.preset = choice.preset;
  form.date = null;
  const m = choice.every ? EVERY_RE.exec(choice.every) : null;
  if (m) {
    form.repeats = true;
    form.everyN = Number(m[1]);
    form.everyUnit = m[2] as Unit;
  }
}

/** From the date input: `YYYY-MM-DD`, or empty when cleared. */
function pickDate(value: string | number | null): void {
  const date = typeof value === 'string' && value ? value : null;
  form.date = date;
  if (date) form.preset = null;
}

/** From the time input: `HH:MM`, or empty while half typed. */
function pickTime(value: string | number | null): void {
  if (typeof value !== 'string' || !value) return;
  form.time = value;
  if (form.date) form.preset = null;
}

const jobTz = computed(() => form.tz.trim() || opts.value?.host_tz || browserTz);
const tzNote = computed(() => (jobTz.value !== browserTz ? `Times are in ${jobTz.value}` : null));

const folderOptions = computed(() => {
  const o = opts.value;
  if (!o) return [];
  const list = o.cwds[form.agent].map((c) => ({
    label: c.display,
    value: c.path,
    caption: c.parent,
  }));
  // An existing job's folder that this agent doesn't trust stays choosable, with the warning.
  const kept = original.value?.cwd;
  if (kept && form.cwd === kept && !list.some((c) => c.value === kept)) {
    list.unshift({ label: kept, value: kept, caption: 'not a trusted folder' });
  }
  return list;
});

const agentOptions = computed(() =>
  AGENTS.map((a) => ({
    label: a === opts.value?.defaults.agent ? `${agentName(a)} (default)` : agentName(a),
    value: a,
  })),
);

const permissionOptions = computed(() => {
  const o = opts.value;
  if (!o) return [];
  return [
    { label: `Agent default (${o.default_permission_mode[form.agent]})`, value: '' },
    ...o.permission_modes[form.agent].map((m) => ({ label: m, value: m })),
  ];
});

const workspaceOptions = computed(() => {
  const o = opts.value;
  if (!o) return [];
  const list = o.workspaces.map((w) => ({
    label: w.default ? `${w.label} (default)` : w.label,
    value: w.label,
  }));
  if (form.workspace && !list.some((w) => w.value === form.workspace)) {
    list.unshift({ label: form.workspace, value: form.workspace });
  }
  return list;
});

// Another agent has its own trusted folders and its own permission scale.
watch(
  () => form.agent,
  (agent) => {
    const o = opts.value;
    if (!o) return;
    const paths = o.cwds[agent].map((c) => c.path);
    if (form.cwd !== original.value?.cwd && !paths.includes(form.cwd ?? '')) {
      form.cwd = paths[0] ?? null;
    }
    if (form.permission_mode && !o.permission_modes[agent].includes(form.permission_mode)) {
      form.permission_mode = '';
    }
  },
);

// --- request bodies -------------------------------------------------------------

function at(f: FormState): string | undefined {
  return f.date ? `${f.date}T${f.time}` : undefined;
}

/** POST /v1/jobs: exactly one of `preset` or `at`, and only what differs from the defaults. */
function createBody(): CreateJob {
  const o = opts.value as Options;
  const body: CreateJob = { text: form.text };
  if (form.preset) body.preset = form.preset;
  else if (form.date) body.at = at(form);
  if (form.context.trim()) body.context = form.context;
  const ev = every(form);
  if (ev) {
    body.every = ev;
    if (form.until) body.until = form.until;
  }
  if (form.cwd) body.cwd = form.cwd;
  if (form.agent !== o.defaults.agent) body.agent = form.agent;
  if (form.permission_mode) body.permission_mode = form.permission_mode;
  if (form.workspace && form.workspace !== o.defaults.workspace) body.workspace = form.workspace;
  if (form.label.trim()) body.label = form.label.trim();
  if (form.tz.trim() && form.tz.trim() !== o.host_tz) body.tz = form.tz.trim();
  return body;
}

/** PATCH /v1/jobs/:id: only the fields that changed; `null` clears one. */
function editPatch(): EditJob {
  const a = initial as FormState;
  const f = form;
  const p: EditJob = {};
  if (f.text !== a.text) p.text = f.text;
  if (f.context !== a.context) p.context = f.context.trim() ? f.context : null;
  if (f.preset) p.preset = f.preset;
  else if (f.date && (f.date !== a.date || f.time !== a.time)) p.at = at(f);
  const ev = every(f);
  if (ev !== every(a)) p.every = ev;
  // Switching to Once needs no `until`: the server drops it with the repeat.
  if (ev && (f.until || '') !== (a.until || '')) p.until = f.until || null;
  if (f.cwd && f.cwd !== a.cwd) p.cwd = f.cwd;
  if (f.agent !== a.agent) p.agent = f.agent;
  if (f.permission_mode !== a.permission_mode) p.permission_mode = f.permission_mode || null;
  if (f.workspace !== a.workspace) p.workspace = f.workspace || null;
  if (f.label.trim() !== a.label.trim()) p.label = f.label.trim() || null;
  if (f.tz.trim() !== a.tz.trim()) p.tz = f.tz.trim() || null;
  return p;
}

const hasStart = computed(() => Boolean(form.preset || form.date));

/** Why Save is disabled, in words; null when the form can be saved (or is loading or saving). */
const saveHint = computed(() => {
  if (!opts.value || saving.value) return null;
  if (!form.text.trim()) return 'Write what to check to save.';
  if (editId) return Object.keys(editPatch()).length > 0 ? null : 'Change something to save.';
  return hasStart.value ? null : 'Pick a first run to save.';
});

const canSave = computed(() => !!opts.value && !saving.value && saveHint.value === null);

// --- preview ------------------------------------------------------------------

const previewHint = computed(() => {
  if (editId || (form.text.trim() && hasStart.value)) return null;
  return 'Write what to check and pick a first run to see the next runs.';
});

function previewRequest(): (() => Promise<PreviewResponse>) | null {
  if (!opts.value) return null;
  if (editId) {
    const job = original.value as Job;
    const patch = editPatch();
    // An empty patch is "nothing to edit" to the server. Restating the folder changes nothing
    // and still returns the job's next runs and its trust warning.
    const body: EditJob = Object.keys(patch).length ? patch : { cwd: job.cwd };
    return () => api.previewEdit(job.id, body);
  }
  if (!form.text.trim() || !hasStart.value) return null;
  const body = createBody();
  return () => api.previewJob(body);
}

function schedulePreview(): void {
  clearTimeout(timer);
  timer = setTimeout(() => void runPreview(), DEBOUNCE_MS);
}

async function runPreview(): Promise<void> {
  const mine = ++seq;
  const request = previewRequest();
  if (!request) {
    preview.value = null;
    previewLoading.value = false;
    clearErrors();
    return;
  }
  previewLoading.value = true;
  try {
    const res = await request();
    if (mine !== seq) return;
    preview.value = res;
    clearErrors();
  } catch (e) {
    if (mine !== seq) return;
    preview.value = null;
    showError(e);
  } finally {
    if (mine === seq) previewLoading.value = false;
  }
}

watch(form, () => {
  if (opts.value) schedulePreview();
});

const cwdWarnings = computed<Warning[]>(
  () => preview.value?.warnings.filter((w) => w.code === 'cwd_untrusted') ?? [],
);
const otherWarnings = computed<Warning[]>(
  () => preview.value?.warnings.filter((w) => w.code !== 'cwd_untrusted') ?? [],
);

// --- errors ---------------------------------------------------------------------

/** The field a 400 names: its message starts with it (`every: …`, `--cwd …`, `text is …`). */
function fieldOf(message: string): Field | null {
  const word = /^(?:--)?([a-z_-]+)/.exec(message)?.[1]?.replace(/-/g, '_');
  switch (word) {
    case 'at':
    case 'preset':
      return 'start';
    case 'text':
    case 'context':
    case 'every':
    case 'until':
    case 'cwd':
    case 'agent':
    case 'permission_mode':
    case 'workspace':
    case 'label':
    case 'tz':
      return word;
  }
  if (/^unknown preset/.test(message)) return 'start';
  if (/^(unknown timezone|invalid time zone)/.test(message)) return 'tz';
  if (/permission mode/.test(message)) return 'permission_mode';
  if (/^unknown agent/.test(message)) return 'agent';
  return null;
}

function clearErrors(): void {
  errors.value = {};
  formError.value = null;
}

function showError(e: unknown): void {
  if (e instanceof ApiError && e.status === 400) {
    const field = fieldOf(e.message);
    errors.value = field ? { [field]: e.message } : {};
    formError.value = field ? null : e.message;
    if (field && ADVANCED.includes(field)) advancedOpen.value = true;
    return;
  }
  session.handleError(e);
}

// --- save -----------------------------------------------------------------------

async function save(): Promise<void> {
  if (!canSave.value) return;
  clearTimeout(timer);
  seq += 1;
  // No preview request is current any more; its `finally` will skip the reset.
  previewLoading.value = false;
  saving.value = true;
  try {
    const res = editId ? await api.editJob(editId, editPatch()) : await api.createJob(createBody());
    // Includes an edit's "re-phased" note.
    for (const w of res.warnings) {
      Notify.create({ type: w.code === 'cwd_untrusted' ? 'warning' : 'info', message: w.message });
    }
    await router.push({ name: editId ? jobRoute : 'job', params: { id: res.job.id } });
  } catch (e) {
    showError(e);
  } finally {
    saving.value = false;
  }
}

function leave(): void {
  void router.push(backTo);
}
</script>

<style scoped>
/* The page fills the page area so the footer sits at its bottom even when the form is short. */
.form-page {
  display: flex;
  flex-direction: column;
  min-height: 100%;
  background: var(--cb-surface);
}
.form-page__body {
  display: flex;
  flex-direction: column;
  gap: 32px;
  flex: 1;
  width: 100%;
  max-width: calc(640px + 32px);
  padding: 16px 16px 32px;
}

.form-page__ask {
  margin: 0;
}

.form-section,
.form-section__body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.form-section__title {
  margin: 0;
}

.form-row {
  display: grid;
  gap: 12px;
  align-items: start;
}
.form-row--start {
  grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
}
.form-row--every {
  grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);
}

.field-error,
.field-note {
  margin: 4px 12px 0;
}
.field-error {
  color: var(--cb-danger);
  font-size: 13px;
  line-height: 18px;
}

/* A folder warning sits just under its field. */
.form-callout {
  margin-top: 8px;
}

.disclosure {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 44px;
  margin: -11px 0;
  padding: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.disclosure__icon {
  color: var(--cb-muted);
  transition: transform 160ms ease;
}
.disclosure.is-open .disclosure__icon {
  transform: rotate(180deg);
}

.form-skeleton {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* Cancel and Save stay in reach at the bottom of the page area. The footer takes no
   env(safe-area-inset-bottom) of its own: on phones the shell's bottom bar is always below the
   page area (MainLayout: `v-if="!wide"`, grid rows `minmax(0, 1fr) auto`) and already pads for
   the safe area, so padding here would double it. A job-form test guards that layout. */
.form-footer {
  position: sticky;
  bottom: 0;
  z-index: 3;
  border-top: 1px solid var(--cb-line);
  background: var(--cb-surface);
}
.form-footer__inner {
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: calc(640px + 32px);
  padding: 8px 16px;
}
.form-footer__hint {
  flex: 1;
  min-width: 0;
  margin: 0;
}
.form-footer__actions {
  display: flex;
  gap: 8px;
  margin-left: auto;
}
.form-footer__btn {
  min-height: 44px;
  padding: 0 16px;
}

@media (min-width: 1024px) {
  .form-page__body {
    max-width: calc(640px + 48px);
    padding: 24px 24px 40px;
  }
  .form-footer__inner {
    max-width: calc(640px + 48px);
    padding: 10px 24px;
  }
}
</style>
