<template>
  <q-page>
    <PageHeader title="Settings" />

    <div class="settings">
      <section class="settings__section" data-test="daemon-section">
        <div class="settings__head">
          <h2 class="cb-section" data-test="section-title">Daemon</h2>
          <q-btn
            flat
            no-caps
            icon="refresh"
            label="Refresh"
            class="settings__btn"
            :loading="doctorLoading"
            data-test="doctor-refresh"
            @click="loadDoctor"
          />
        </div>

        <ErrorBanner
          v-if="doctorError"
          message="Couldn't check the daemon."
          :detail="doctorError"
          class="settings__banner"
          data-test="doctor-error"
          @retry="loadDoctor"
        />

        <div v-if="doctor" class="settings__card">
          <div class="settings__status" data-test="daemon">
            <span
              class="settings__dot"
              :class="ticking ? 'status-quiet' : 'status-danger'"
              aria-hidden="true"
            />
            <div>
              <div class="cb-row-title">{{ ticking ? 'Ticking' : 'Not ticking' }}</div>
              <div class="cb-caption">
                Last tick:
                {{
                  doctor.daemon.tick_started_at
                    ? formatWhen(doctor.daemon.tick_started_at, nowIso)
                    : 'never'
                }}
              </div>
            </div>
          </div>
          <div v-if="doctor.daemon.http_error" class="settings__error" data-test="http-error">
            HTTP server: {{ doctor.daemon.http_error }}
          </div>
          <div v-if="doctor.daemon.tick_error" class="settings__error">
            Tick error: {{ doctor.daemon.tick_error }}
          </div>
          <div v-if="doctor.daemon.watchdog_fired_at" class="settings__error" data-test="watchdog">
            Watchdog fired {{ formatWhen(doctor.daemon.watchdog_fired_at, nowIso) }}
            <span v-if="doctor.daemon.watchdog_reason">: {{ doctor.daemon.watchdog_reason }}</span>
          </div>
          <ul class="settings__rows">
            <li v-for="c in doctor.checks" :key="c.name" class="settings__row" data-test="check">
              <q-icon
                :name="ICONS[c.level].name"
                size="22px"
                class="settings__check-icon"
                :class="`status-${ICONS[c.level].token}`"
                role="img"
                :aria-label="ICONS[c.level].label"
                :data-level="c.level"
                data-test="check-icon"
              />
              <div class="settings__grow">
                <div class="cb-row-title" data-test="check-title">{{ checkTitle(c.name) }}</div>
                <div class="cb-caption settings__wrap">{{ c.detail }}</div>
              </div>
            </li>
          </ul>
        </div>
        <div v-else-if="doctorLoading && !doctorError" class="settings__card" aria-busy="true">
          <q-skeleton type="text" width="40%" />
          <q-skeleton type="text" />
          <q-skeleton type="text" width="70%" />
        </div>
      </section>

      <section class="settings__section">
        <h2 class="cb-section" data-test="section-title">Devices</h2>
        <ErrorBanner
          v-if="sessionsError"
          message="Couldn't load your devices."
          :detail="sessionsError"
          class="settings__banner"
          data-test="devices-error"
          @retry="retry"
        />
        <div
          v-if="sessions === null && !sessionsError"
          class="settings__card"
          aria-busy="true"
          aria-label="Loading devices"
        >
          <q-skeleton type="text" width="40%" />
          <q-skeleton type="text" width="60%" />
        </div>
        <ul v-else-if="sessions" class="settings__card settings__rows">
          <li v-for="s in sessions" :key="s.id" class="settings__row" data-test="device">
            <div class="settings__grow">
              <div class="cb-row-title">
                {{ s.label }}
                <span v-if="s.current" class="settings__pill" data-test="current">This device</span>
              </div>
              <div class="cb-caption">Signed in {{ formatWhen(s.created_at, nowIso) }}</div>
              <div class="cb-caption">Last seen {{ formatWhen(s.last_seen_at, nowIso) }}</div>
            </div>
            <q-btn
              flat
              no-caps
              label="Revoke"
              :aria-label="`Revoke ${s.label}`"
              class="settings__btn settings__revoke"
              data-test="revoke"
              @click="revoke(s)"
            />
          </li>
        </ul>
      </section>

      <section v-if="options || optionsError" class="settings__section">
        <h2 class="cb-section" data-test="section-title">Agents and folders</h2>
        <ErrorBanner
          v-if="optionsError"
          message="Couldn't load agents and folders."
          :detail="optionsError"
          class="settings__banner"
          data-test="options-error"
          @retry="retry"
        />
        <div v-if="options" class="settings__card">
          <div
            v-for="agent in agents"
            :key="agent"
            class="settings__agent"
            :data-test="`agent-${agent}`"
          >
            <div class="cb-row-title">{{ agent }}</div>
            <div class="cb-caption">
              Permission modes, strictest first: {{ options.permission_modes[agent].join(', ') }}.
              Default: {{ options.default_permission_mode[agent] }}.
            </div>
            <div v-if="!options.cwds[agent].length" class="cb-caption">No trusted folders.</div>
            <ul v-else class="settings__folders">
              <li v-for="c in options.cwds[agent]" :key="c.path" :title="c.path">
                {{ c.display }}
              </li>
            </ul>
          </div>
        </div>
      </section>

      <section v-if="options" class="settings__section">
        <!-- Native disclosure: closed by default, keyboard and screen reader friendly. -->
        <details class="settings__card settings__config" data-test="config">
          <summary class="settings__summary">
            <h2 class="cb-section" data-test="section-title">Config</h2>
            <q-icon name="expand_more" size="22px" class="settings__chevron" aria-hidden="true" />
          </summary>
          <dl class="settings__dl">
            <dt>Default workspace</dt>
            <dd>{{ options.defaults.workspace }}</dd>
            <dt>Default agent</dt>
            <dd>{{ options.defaults.agent }}</dd>
            <dt>Default folder</dt>
            <dd>{{ options.defaults.cwd ?? 'none' }}</dd>
            <dt>Default hour</dt>
            <dd>{{ options.defaults.hour }}</dd>
            <dt>Host timezone</dt>
            <dd>{{ options.host_tz }}</dd>
          </dl>
          <p class="cb-caption">Read-only. Settings live in <code>config.toml</code>.</p>
        </details>
      </section>
    </div>

    <ConfirmDialog :state="confirming" @answer="answer" />
  </q-page>
</template>

<script setup lang="ts">
import { ApiError } from '@cronbot/client';
import type { DoctorResponse, Options, UiSession } from '@cronbot/protocol';
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../api';
import ConfirmDialog from '../components/ui/ConfirmDialog.vue';
import ErrorBanner from '../components/ui/ErrorBanner.vue';
import PageHeader from '../components/ui/PageHeader.vue';
import { useConfirm } from '../composables/useConfirm';
import { usePolling } from '../composables/usePolling';
import { checkTitle } from '../doctor';
import { formatWhen } from '../format';
import { useSessionStore } from '../stores/session';

// Every check says its result in words (the label) as well as in colour.
const ICONS = {
  ok: { name: 'check_circle', token: 'quiet', label: 'Pass' },
  warn: { name: 'warning', token: 'attention', label: 'Warning' },
  FAIL: { name: 'error', token: 'danger', label: 'Fail' },
} as const;

/** The heartbeat is stale after three minutes: the same rule as the shell's status. */
const STALE_MS = 180_000;

const router = useRouter();
/** Null until the first load. */
const sessions = ref<UiSession[] | null>(null);
const doctor = ref<DoctorResponse | null>(null);
// Settings reads options itself rather than sharing another screen's store.
const options = ref<Options | null>(null);
const nowIso = ref(new Date().toISOString());
// When the doctor response arrived; the daemon's tick age is judged at that moment.
const doctorAt = ref(Date.now());

/** Whatever agents the server offers modes for. */
const agents = computed(
  () =>
    Object.keys(options.value?.permission_modes ?? {}) as Array<keyof Options['permission_modes']>,
);

/** Each section's last failed load, shown as a banner in that section until a load succeeds. */
const sessionsError = ref<string | null>(null);
const optionsError = ref<string | null>(null);
const doctorError = ref<string | null>(null);

/**
 * A lapsed session goes to sign-in; any other failure is the section's banner with Retry, not a
 * toast a poll would repeat every few seconds.
 */
function sectionError(set: (message: string) => void): (e: unknown) => void {
  return (e) => {
    if (e instanceof ApiError && e.status === 401) {
      useSessionStore().handleError(e);
      return;
    }
    set(e instanceof Error ? e.message : String(e));
  };
}

// Each section loads on its own: one failing call never hides the others.
// Devices and options poll; doctor runs subprocesses (hc, launchctl, systemctl) on the
// host, so it loads once on open and again only on Refresh.
const { refresh } = usePolling(async () => {
  await Promise.all([
    api.sessions().then(
      (s) => {
        sessions.value = s;
        sessionsError.value = null;
      },
      sectionError((m) => (sessionsError.value = m)),
    ),
    api.options().then(
      (o) => {
        options.value = o;
        optionsError.value = null;
      },
      sectionError((m) => (optionsError.value = m)),
    ),
  ]);
  nowIso.value = new Date().toISOString();
});

function retry(): void {
  refresh().catch((e: unknown) => useSessionStore().handleError(e));
}

const ticking = computed(() => {
  const d = doctor.value?.daemon;
  const times = [d?.tick_started_at, d?.tick_finished_at]
    .filter((t): t is string => !!t)
    .map((t) => Date.parse(t));
  if (!times.length) return false;
  return doctorAt.value - Math.max(...times) <= STALE_MS;
});

const doctorLoading = ref(false);
async function loadDoctor(): Promise<void> {
  if (doctorLoading.value) return;
  doctorLoading.value = true;
  try {
    doctor.value = await api.doctor();
    doctorError.value = null;
    doctorAt.value = Date.now();
    nowIso.value = new Date().toISOString();
  } catch (e) {
    sectionError((m) => (doctorError.value = m))(e);
  } finally {
    doctorLoading.value = false;
  }
}
onMounted(() => void loadDoctor());

const { state: confirming, confirm, answer } = useConfirm();

async function revoke(s: UiSession): Promise<void> {
  const yes = await confirm(
    s.current
      ? {
          title: 'Revoke this device?',
          message: 'You will be signed out here.',
          ok: 'Revoke',
          danger: true,
        }
      : {
          title: `Revoke “${s.label}”?`,
          message: 'That browser will be signed out.',
          ok: 'Revoke',
          danger: true,
        },
  );
  if (!yes) return;
  try {
    await api.revokeSession(s.id);
    await (s.current ? router.push({ name: 'signed-out' }) : refresh());
  } catch (e) {
    useSessionStore().handleError(e);
  }
}
</script>

<style scoped>
.settings {
  max-width: 720px;
  padding: 8px 16px 32px;
}
.settings__section {
  margin-top: 20px;
}
.settings__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.settings__section h2 {
  margin: 0 0 8px;
}
.settings__head h2 {
  margin: 0;
}
.settings__card {
  margin: 0;
  padding: 4px 16px;
  list-style: none;
  background: var(--cb-surface);
  border: 1px solid var(--cb-line);
  border-radius: var(--cb-radius-sheet);
}
.settings__rows {
  margin: 0;
  padding: 0;
  list-style: none;
}
.settings__row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 44px;
  padding: 10px 0;
}
.settings__row + .settings__row {
  border-top: 1px solid var(--cb-line);
}
.settings__grow {
  flex: 1;
  min-width: 0;
}
/* Check messages hold long paths: they break anywhere rather than run off the card. */
.settings__wrap {
  overflow-wrap: anywhere;
}
.settings__banner {
  margin-bottom: 8px;
}
.settings__status {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
}
.settings__dot {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--cb-status);
}
.settings__check-icon {
  flex: none;
  color: var(--cb-status);
}
.settings__error {
  padding: 4px 0;
  color: var(--cb-danger);
  overflow-wrap: anywhere;
}
.settings__btn {
  min-height: 44px;
  min-width: 44px;
}
.settings__revoke {
  color: var(--cb-danger);
}
.settings__pill {
  display: inline-block;
  margin-left: 6px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--cb-accent-tint);
  color: var(--cb-accent);
  font-size: 12.5px;
  font-weight: 560;
  line-height: 20px;
}
.settings__agent {
  padding: 10px 0;
}
.settings__agent + .settings__agent {
  border-top: 1px solid var(--cb-line);
}
.settings__folders {
  margin: 4px 0 0;
  padding-left: 18px;
}
/* A flex summary loses the native marker: the chevron says it opens. */
.settings__summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 44px;
  cursor: pointer;
  list-style: none;
}
.settings__summary::-webkit-details-marker {
  display: none;
}
.settings__summary h2 {
  margin: 0;
}
.settings__chevron {
  color: var(--cb-muted);
  transition: transform 160ms ease;
}
.settings__config[open] .settings__chevron {
  transform: rotate(180deg);
}
/* Config is the one place monospace is allowed: it is config text. */
.settings__dl {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 6px 16px;
  margin: 0 0 8px;
  font-family: ui-monospace, 'SF Mono', Menlo, monospace;
  font-size: 13px;
}
.settings__dl dt {
  color: var(--cb-muted);
}
.settings__dl dd {
  margin: 0;
  overflow-wrap: anywhere;
}
@media (min-width: 1024px) {
  .settings {
    padding: 8px 24px 40px;
  }
}
</style>
