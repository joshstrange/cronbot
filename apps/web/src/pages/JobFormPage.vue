<template>
  <q-page padding>
    <div class="job-form q-mx-auto">
      <div class="row items-center q-mb-md">
        <q-btn flat round dense icon="arrow_back" aria-label="Back" @click="leave" />
        <div class="text-h6 q-ml-sm">{{ editId ? 'Edit job' : 'Add job' }}</div>
      </div>

      <q-banner
        v-if="formError"
        rounded
        class="bg-negative text-white q-mb-md"
        data-test="form-error"
      >
        {{ formError }}
      </q-banner>

      <div v-if="!opts" class="row justify-center q-pa-lg">
        <q-spinner size="2em" />
      </div>

      <div v-else class="column q-gutter-md">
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

        <q-btn-toggle
          v-model="form.repeats"
          spread
          no-caps
          toggle-color="primary"
          :options="[
            { label: 'Once', value: false },
            { label: 'Repeats', value: true },
          ]"
        />

        <PresetChips :preset="form.preset" :every="every(form)" @pick="pickPreset" />

        <div data-field="start">
          <div class="text-subtitle2">First run</div>
          <div v-if="tzNote" class="text-caption text-grey q-mb-xs">{{ tzNote }}</div>
          <div class="row q-gutter-sm">
            <q-date
              :model-value="form.date"
              mask="YYYY-MM-DD"
              minimal
              flat
              bordered
              @update:model-value="pickDate"
            />
            <q-time
              :model-value="form.time"
              mask="HH:mm"
              flat
              bordered
              @update:model-value="pickTime"
            />
          </div>
          <div v-if="errors.start" class="text-negative text-caption q-mt-xs">
            {{ errors.start }}
          </div>
        </div>

        <div v-if="form.repeats" data-field="every" class="row q-col-gutter-sm items-start">
          <q-input
            v-model.number="form.everyN"
            class="col-4"
            type="number"
            min="1"
            outlined
            label="Every"
            :error="!!errors.every"
            :error-message="errors.every"
          />
          <q-select
            v-model="form.everyUnit"
            class="col"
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

        <div>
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
          <q-banner
            v-for="w in cwdWarnings"
            :key="w.message"
            dense
            rounded
            class="bg-warning text-black q-mt-xs"
            data-test="cwd-warning"
          >
            {{ w.message }}
          </q-banner>
        </div>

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

        <q-select
          v-model="form.permission_mode"
          outlined
          emit-value
          map-options
          label="Permission mode"
          :options="permissionOptions"
          :error="!!errors.permission_mode"
          :error-message="errors.permission_mode"
        />

        <q-expansion-item v-model="advancedOpen" label="Advanced" dense-toggle>
          <div class="column q-gutter-md q-pt-sm">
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
            <q-input
              v-model="form.label"
              outlined
              label="Label"
              hint="Optional: a short name, made from the text when empty"
              :error="!!errors.label"
              :error-message="errors.label"
            />
            <q-input
              v-model="form.tz"
              outlined
              label="Time zone"
              hint="An IANA name, e.g. America/New_York"
              :error="!!errors.tz"
              :error-message="errors.tz"
            />
          </div>
        </q-expansion-item>

        <div class="row justify-end q-gutter-sm">
          <q-btn flat no-caps label="Cancel" @click="leave" />
          <q-btn
            color="primary"
            no-caps
            label="Save"
            :loading="saving"
            :disable="!canSave"
            @click="save"
          />
        </div>
      </div>
    </div>
  </q-page>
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
import { useRoute, useRouter } from 'vue-router';
import NextRunsPreview from '../components/NextRunsPreview.vue';
import PresetChips from '../components/PresetChips.vue';
import { api } from '../api';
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
const AGENT_TITLES: Record<AgentName, string> = { claude: 'Claude Code', codex: 'Codex' };
const ADVANCED: readonly Field[] = ['workspace', 'label', 'tz'];

const route = useRoute();
const router = useRouter();
const session = useSessionStore();
const optionsStore = useOptionsStore();

const editId = route.name === 'job-edit' ? String(route.params.id) : null;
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

onMounted(async () => {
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
    session.handleError(e);
  }
});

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

function pickDate(date: string | null): void {
  form.date = date;
  if (date) form.preset = null;
}

function pickTime(time: string | null): void {
  if (!time) return;
  form.time = time;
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
    label: a === opts.value?.defaults.agent ? `${AGENT_TITLES[a]} (default)` : AGENT_TITLES[a],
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

const canSave = computed(() => {
  if (!opts.value || saving.value) return false;
  if (editId) return Object.keys(editPatch()).length > 0;
  return form.text.trim() !== '' && hasStart.value;
});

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
    await router.push({ name: 'job', params: { id: res.job.id } });
  } catch (e) {
    showError(e);
  } finally {
    saving.value = false;
  }
}

function leave(): void {
  void router.push(editId ? { name: 'job', params: { id: editId } } : { name: 'upcoming' });
}
</script>

<style scoped>
.job-form {
  max-width: 640px;
}
</style>
