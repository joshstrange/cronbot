<template>
  <q-page padding>
    <div class="text-h6">Settings</div>

    <section class="q-mt-md">
      <div class="text-subtitle1">Devices</div>
      <q-list bordered separator>
        <q-item v-for="s in sessions" :key="s.id" data-test="device">
          <q-item-section>
            <q-item-label>
              {{ s.label }}
              <q-badge v-if="s.current" color="primary" label="this device" data-test="current" />
            </q-item-label>
            <q-item-label caption>
              signed in {{ formatWhen(s.created_at, nowIso) }} · last seen
              {{ formatWhen(s.last_seen_at, nowIso) }}
            </q-item-label>
          </q-item-section>
          <q-item-section side>
            <q-btn
              flat
              dense
              color="negative"
              label="Revoke"
              data-test="revoke"
              @click="revoke(s)"
            />
          </q-item-section>
        </q-item>
      </q-list>
    </section>

    <section class="q-mt-md">
      <div class="row items-center">
        <div class="text-subtitle1">Doctor</div>
        <q-space />
        <q-btn
          flat
          dense
          icon="refresh"
          label="Refresh"
          :loading="doctorLoading"
          data-test="doctor-refresh"
          @click="loadDoctor"
        />
      </div>
      <q-list v-if="doctor" bordered separator>
        <q-item v-for="c in doctor.checks" :key="c.name" data-test="check">
          <q-item-section side>
            <q-icon
              :name="ICONS[c.level].name"
              :color="ICONS[c.level].color"
              :data-level="c.level"
              data-test="check-icon"
            />
          </q-item-section>
          <q-item-section>
            <q-item-label>{{ c.name }}</q-item-label>
            <q-item-label caption>{{ c.detail }}</q-item-label>
          </q-item-section>
        </q-item>
      </q-list>
      <div v-if="doctor" class="q-mt-sm" data-test="daemon">
        <div>
          Last tick:
          {{
            doctor.daemon.tick_started_at
              ? formatWhen(doctor.daemon.tick_started_at, nowIso)
              : 'never'
          }}
        </div>
        <div v-if="doctor.daemon.http_error" class="text-negative" data-test="http-error">
          HTTP server: {{ doctor.daemon.http_error }}
        </div>
        <div v-if="doctor.daemon.tick_error" class="text-negative">
          Tick error: {{ doctor.daemon.tick_error }}
        </div>
        <div v-if="doctor.daemon.watchdog_fired_at" class="text-negative" data-test="watchdog">
          Watchdog fired {{ formatWhen(doctor.daemon.watchdog_fired_at, nowIso) }}
          <span v-if="doctor.daemon.watchdog_reason">: {{ doctor.daemon.watchdog_reason }}</span>
        </div>
      </div>
    </section>

    <section v-if="options" class="q-mt-md">
      <div class="text-subtitle1">Agents and folders</div>
      <div v-for="agent in agents" :key="agent" class="q-mb-sm" :data-test="`agent-${agent}`">
        <div class="text-weight-medium">{{ agent }}</div>
        <div class="text-caption">
          Permission modes (strictest first): {{ options.permission_modes[agent].join(', ') }};
          default {{ options.default_permission_mode[agent] }}
        </div>
        <div v-if="!options.cwds[agent].length" class="text-grey text-caption">
          No trusted folders.
        </div>
        <ul v-else class="q-my-none">
          <li v-for="c in options.cwds[agent]" :key="c.path" :title="c.path">{{ c.display }}</li>
        </ul>
      </div>
    </section>

    <section v-if="options" class="q-mt-md" data-test="config">
      <div class="text-subtitle1">Config</div>
      <div>Default workspace: {{ options.defaults.workspace }}</div>
      <div>Default agent: {{ options.defaults.agent }}</div>
      <div>Default folder: {{ options.defaults.cwd ?? 'none' }}</div>
      <div>Default hour: {{ options.defaults.hour }}</div>
      <div>Host timezone: {{ options.host_tz }}</div>
      <div class="text-caption text-grey q-mt-xs">
        Read-only. Settings live in <code>config.toml</code>.
      </div>
    </section>
  </q-page>
</template>

<script setup lang="ts">
import type { DoctorResponse, Options, UiSession } from '@cronbot/protocol';
import { Dialog } from 'quasar';
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '../api';
import { usePolling } from '../composables/usePolling';
import { formatWhen } from '../format';
import { useSessionStore } from '../stores/session';

const ICONS = {
  ok: { name: 'check_circle', color: 'positive' },
  warn: { name: 'warning', color: 'warning' },
  FAIL: { name: 'error', color: 'negative' },
} as const;

const router = useRouter();
const sessions = ref<UiSession[]>([]);
const doctor = ref<DoctorResponse | null>(null);
// Settings reads options itself rather than sharing another screen's store.
const options = ref<Options | null>(null);
const nowIso = ref(new Date().toISOString());

/** Whatever agents the server offers modes for. */
const agents = computed(
  () =>
    Object.keys(options.value?.permission_modes ?? {}) as Array<keyof Options['permission_modes']>,
);

// Each section loads on its own: one failing call (a toast) never hides the others.
// Devices and options poll; doctor runs subprocesses (hc, launchctl, systemctl) on the
// host, so it loads once on open and again only on Refresh.
const { refresh } = usePolling(async () => {
  const handleError = (e: unknown) => useSessionStore().handleError(e);
  await Promise.all([
    api.sessions().then((s) => {
      sessions.value = s;
    }, handleError),
    api.options().then((o) => {
      options.value = o;
    }, handleError),
  ]);
  nowIso.value = new Date().toISOString();
});

const doctorLoading = ref(false);
async function loadDoctor(): Promise<void> {
  if (doctorLoading.value) return;
  doctorLoading.value = true;
  try {
    doctor.value = await api.doctor();
    nowIso.value = new Date().toISOString();
  } catch (e) {
    useSessionStore().handleError(e);
  } finally {
    doctorLoading.value = false;
  }
}
onMounted(() => void loadDoctor());

function revoke(s: UiSession): void {
  const message = s.current
    ? 'Revoke this device? You will be signed out.'
    : `Revoke "${s.label}"?`;
  Dialog.create({ title: 'Revoke device', message, cancel: true }).onOk(() => {
    api
      .revokeSession(s.id)
      .then(() => (s.current ? router.push({ name: 'signed-out' }) : refresh()))
      .catch((e: unknown) => useSessionStore().handleError(e));
  });
}
</script>
