<template>
  <!-- QLayout only for the pages' QPage; the shell itself is plain markup with no toolbar. -->
  <q-layout view="lHh LpR lFf" class="cb-layout">
    <div class="shell" :class="wide ? 'shell--wide' : 'shell--phone'" data-test="shell">
      <!-- ≥ 1024 px: a left rail. Phones get the bottom bar instead. -->
      <nav v-if="wide" class="rail" aria-label="Main" data-test="rail">
        <div class="rail__wordmark">cronbot</div>

        <ul class="rail__list">
          <li v-for="d in DESTINATIONS" :key="d.name">
            <router-link v-slot="{ href, navigate }" :to="{ name: d.name }" custom>
              <a
                :href="href"
                class="rail__item"
                :class="{ 'is-active': active === d.name }"
                :aria-current="active === d.name ? 'page' : undefined"
                :aria-label="itemLabel(d)"
                :data-destination="d.name"
                @click="navigate"
              >
                <q-icon :name="d.icon" size="20px" class="rail__icon" />
                <span class="rail__label">{{ d.label }}</span>
                <span
                  v-if="d.name === 'activity' && waitingCount > 0"
                  class="nav-badge"
                  data-test="waiting-badge"
                  >{{ waitingCount }}</span
                >
              </a>
            </router-link>
          </li>
        </ul>

        <div
          class="rail__status"
          :class="[`status-${daemon.token}`, { 'is-stale': daemon.stale }]"
          data-test="daemon-status"
          role="status"
        >
          <span class="rail__dot" aria-hidden="true" />
          <span class="rail__status-text">
            <span class="rail__status-word">{{ daemon.word }}</span>
            <span v-if="daemon.detail" class="cb-caption">{{ daemon.detail }}</span>
          </span>
        </div>
      </nav>

      <q-page-container ref="main" class="shell__main" data-scroll-root>
        <router-view />
      </q-page-container>

      <nav v-if="!wide" class="bottom-bar" aria-label="Main" data-test="bottom-bar">
        <router-link
          v-for="d in DESTINATIONS"
          :key="d.name"
          v-slot="{ href, navigate }"
          :to="{ name: d.name }"
          custom
        >
          <a
            :href="href"
            class="bottom-bar__item"
            :class="{ 'is-active': active === d.name }"
            :aria-current="active === d.name ? 'page' : undefined"
            :aria-label="itemLabel(d)"
            :data-destination="d.name"
            @click="navigate"
          >
            <span class="bottom-bar__pill">
              <q-icon :name="d.icon" size="22px" />
              <span
                v-if="d.name === 'activity' && waitingCount > 0"
                class="nav-badge nav-badge--corner"
                data-test="waiting-badge"
                >{{ waitingCount }}</span
              >
            </span>
            <span class="bottom-bar__label">{{ d.label }}</span>
          </a>
        </router-link>
      </nav>
    </div>
  </q-layout>
</template>

<script setup lang="ts">
import { ApiError } from '@cronbot/client';
import type { DoctorResponse } from '@cronbot/protocol';
import type { QNotifyCreateOptions } from 'quasar';
import { useQuasar } from 'quasar';
import type { ComponentPublicInstance } from 'vue';
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { api } from '../api';
import { usePolling } from '../composables/usePolling';
import { formatTime, formatWhen } from '../format';
import { activeDestination, DESTINATIONS } from '../nav';
import { useActivityStore } from '../stores/activity';
import { useSessionStore } from '../stores/session';

/** A heartbeat older than this means the daemon has stopped ticking. */
const STALE_MS = 180_000;
/** Doctor runs host subprocesses: the shell asks far less often than the pages poll. */
const DOCTOR_INTERVAL_MS = 60_000;

const $q = useQuasar();
const route = useRoute();
const activity = useActivityStore();

/** Quasar's md breakpoint starts at 1024 px. */
const wide = computed(() => $q.screen.gt.sm);
/** By route name, never by path: `/` is a prefix of every path. */
const active = computed(() => activeDestination(route.name));
const waitingCount = computed(() => activity.waiting.length);

function itemLabel(d: (typeof DESTINATIONS)[number]): string | undefined {
  return d.name === 'activity' && waitingCount.value > 0
    ? `${d.label}, ${waitingCount.value} waiting`
    : undefined;
}

// The pages report their own failures. The shell's background polls stay quiet, except that a
// lapsed session still goes to sign-in.
function onShellError(e: unknown): void {
  if (e instanceof ApiError && e.status === 401) useSessionStore().handleError(e);
}

usePolling(() => activity.loadWaiting(), undefined, { onError: onShellError });

const doctor = ref<DoctorResponse | null>(null);
const checkedAt = ref(Date.now());
/** The last doctor call failed other than with a 401: the last answer says nothing about now. */
const unreachable = ref(false);
usePolling(
  async () => {
    try {
      doctor.value = await api.doctor();
      checkedAt.value = Date.now();
      unreachable.value = false;
    } catch (e) {
      // A 401 goes to sign-in; anything else means the daemon is not answering.
      if (!(e instanceof ApiError && e.status === 401)) unreachable.value = true;
      throw e;
    }
  },
  DOCTOR_INTERVAL_MS,
  { onError: onShellError },
);

const daemon = computed(() => {
  if (unreachable.value) {
    return { word: 'Not ticking', detail: 'Cannot reach the daemon', stale: true, token: 'danger' };
  }
  const d = doctor.value?.daemon;
  if (!d) return { word: 'Checking the daemon', detail: null, stale: false, token: 'neutral' };
  const ticks = [d.tick_started_at, d.tick_finished_at].filter((t): t is string => !!t);
  const last = ticks.length ? Math.max(...ticks.map((t) => Date.parse(t))) : null;
  if (last === null || checkedAt.value - last > STALE_MS) {
    const at = (ms: number) => new Date(ms).toISOString();
    return {
      word: 'Not ticking',
      detail:
        last === null ? 'No tick yet' : `Last tick ${formatWhen(at(last), at(checkedAt.value))}`,
      stale: true,
      token: 'danger',
    };
  }
  return {
    word: 'Ticking',
    detail: `Last tick at ${formatTime(d.tick_finished_at ?? new Date(last).toISOString())}`,
    stale: false,
    token: 'quiet',
  };
});

// Toasts sit above the bottom bar on phones and bottom-right on wide screens.
watch(
  wide,
  (isWide) => {
    const notify = $q.notify as
      (typeof $q.notify & { setDefaults?: (o: QNotifyCreateOptions) => void }) | undefined;
    notify?.setDefaults?.({ position: isWide ? 'bottom-right' : 'bottom' });
  },
  { immediate: true },
);

// The page area is one scroll container for every page: a new destination starts at its top.
// Opening a job inside Upcoming or Activity is the same page, and MasterDetail keeps its place.
const main = ref<ComponentPublicInstance | null>(null);
watch(
  () => route.matched[1]?.name,
  () => {
    const el = main.value?.$el as HTMLElement | undefined;
    if (el) el.scrollTop = 0;
  },
);
</script>

<style scoped>
.cb-layout {
  /* QLayout sets a pixel min-height from the window: the shell is the viewport instead. */
  min-height: 0 !important;
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
}
.shell {
  display: grid;
  height: 100%;
  overflow: hidden;
  background: var(--cb-bg);
}
.shell--wide {
  grid-template-columns: var(--cb-rail-w) minmax(0, 1fr);
}
.shell--phone {
  grid-template-rows: minmax(0, 1fr) auto;
}

/* The page area: on phones the one scroll container; on wide screens panes scroll inside it. */
.shell__main {
  position: relative;
  min-width: 0;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  background: var(--cb-surface);
}
.shell__main > :deep(.q-page) {
  /* QPage sizes itself to the window; inside the shell it fills the page area. */
  min-height: 100% !important;
}

/* ── Rail ─────────────────────────────────────────────────────────────── */

.rail {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 20px 12px 16px;
  border-right: 1px solid var(--cb-line);
  background: var(--cb-bg);
}
.rail__wordmark {
  padding: 0 12px 20px;
  font-size: 19px;
  line-height: 26px;
  font-weight: 720;
  letter-spacing: -0.02em;
  color: var(--cb-text);
}
.rail__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.rail__item {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 44px;
  padding: 0 12px;
  border-radius: var(--cb-radius-control);
  color: var(--cb-muted);
  font-weight: 500;
  text-decoration: none;
  transition:
    background-color 120ms ease,
    color 120ms ease;
}
.rail__item:hover {
  background: var(--cb-raised);
  color: var(--cb-text);
}
.rail__item.is-active {
  background: var(--cb-accent-tint);
  color: var(--cb-accent);
  font-weight: 600;
}
.rail__label {
  flex: 1;
}

.rail__status {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-top: auto;
  padding: 12px;
  border-top: 1px solid var(--cb-line);
}
.rail__dot {
  flex: none;
  width: 8px;
  height: 8px;
  margin-top: 7px;
  border-radius: 50%;
  background: var(--cb-status);
  box-shadow: 0 0 0 3px var(--cb-status-tint);
}
.rail__status-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.rail__status-word {
  font-size: 14px;
  line-height: 22px;
  font-weight: 550;
}
.rail__status.is-stale .rail__status-word {
  color: var(--cb-danger);
}

/* ── Bottom bar ───────────────────────────────────────────────────────── */

.bottom-bar {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  min-height: var(--cb-bottom-bar-h);
  padding: 4px 4px env(safe-area-inset-bottom);
  border-top: 1px solid var(--cb-line);
  background: var(--cb-surface);
}
.bottom-bar__item {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  min-height: 52px;
  color: var(--cb-muted);
  text-decoration: none;
  -webkit-tap-highlight-color: transparent;
}
.bottom-bar__pill {
  position: relative;
  display: grid;
  place-items: center;
  width: 56px;
  height: 28px;
  border-radius: 999px;
  transition: background-color 160ms ease;
}
.bottom-bar__label {
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
}
.bottom-bar__item.is-active {
  color: var(--cb-accent);
}
.bottom-bar__item.is-active .bottom-bar__pill {
  background: var(--cb-accent-tint);
}
.bottom-bar__item.is-active .bottom-bar__label {
  font-weight: 650;
}

/* ── Waiting badge ────────────────────────────────────────────────────── */

.nav-badge {
  display: inline-grid;
  place-items: center;
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 999px;
  /* The attention colour darkened toward the text, so white 12 px text clears 4.5:1 in light mode
     (about 5.5:1); in dark mode it lightens, under dark text. */
  background: color-mix(in srgb, var(--cb-attention) 82%, var(--cb-text));
  color: var(--cb-on-accent);
  font-size: 12px;
  line-height: 1;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.nav-badge--corner {
  position: absolute;
  top: -4px;
  left: calc(50% + 6px);
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  font-size: 11px;
  box-shadow: 0 0 0 2px var(--cb-surface);
}
</style>
