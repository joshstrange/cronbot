<template>
  <q-page class="row no-wrap">
    <!-- The list. On phones it gives way to an open job. -->
    <div v-show="wide || !jobOpen" class="col q-pa-md">
      <div class="text-h6">Activity</div>

      <section class="q-mt-md">
        <div class="text-subtitle1">Waiting on you</div>
        <div v-if="!store.waiting.length" class="text-grey">Nothing is waiting on you.</div>
        <q-list v-else separator bordered>
          <q-item v-for="run in store.waiting" :key="run.id" data-test="waiting-row">
            <q-item-section>
              <q-item-label>
                <router-link :to="{ name: 'activity-job', params: { id: run.job_id } }">
                  {{ store.jobLabel(run.job_id) }}
                </router-link>
              </q-item-label>
              <q-item-label caption>
                {{ run.reason ?? 'needs you' }} · {{ formatWhen(run.started_at, store.now) }}
              </q-item-label>
            </q-item-section>
            <q-item-section side>
              <q-btn flat dense label="Dismiss" data-test="dismiss" @click="dismiss(run.id)" />
            </q-item-section>
          </q-item>
        </q-list>
      </section>

      <section v-if="store.running.length" class="q-mt-md">
        <div class="text-subtitle1">Running now</div>
        <q-list separator bordered>
          <q-item v-for="run in store.running" :key="run.id" data-test="running-row">
            <q-item-section>
              <router-link :to="{ name: 'activity-job', params: { id: run.job_id } }">
                {{ store.jobLabel(run.job_id) }}
              </router-link>
              <q-item-label caption>started {{ formatWhen(run.started_at, store.now) }}</q-item-label>
            </q-item-section>
          </q-item>
        </q-list>
      </section>

      <section class="q-mt-md">
        <div class="text-subtitle1">Feed</div>
        <div class="row q-gutter-sm q-mb-sm">
          <q-select
            v-model="store.states"
            :options="STATES"
            multiple
            use-chips
            dense
            outlined
            label="Outcome"
            style="min-width: 12rem"
            data-test="state-filter"
            @update:model-value="refresh().catch(handleError)"
          />
          <q-select
            v-model="store.job"
            :options="jobOptions"
            emit-value
            map-options
            clearable
            dense
            outlined
            label="Job"
            style="min-width: 12rem"
            data-test="job-filter"
            @update:model-value="refresh().catch(handleError)"
          />
        </div>
        <div v-if="!store.feed.length" class="text-grey">No runs.</div>
        <q-list v-else separator bordered>
          <q-item v-for="run in store.feed" :key="run.id" data-test="feed-row">
            <q-item-section side>
              <OutcomeChip :state="run.state" />
            </q-item-section>
            <q-item-section>
              <q-item-label>
                <router-link :to="{ name: 'activity-job', params: { id: run.job_id } }">
                  {{ store.jobLabel(run.job_id) }}
                </router-link>
              </q-item-label>
              <q-item-label v-if="run.reason" caption>{{ run.reason }}</q-item-label>
            </q-item-section>
            <q-item-section side>{{ formatWhen(run.started_at, store.now) }}</q-item-section>
          </q-item>
        </q-list>
        <q-btn
          v-if="store.nextBefore"
          flat
          class="q-mt-sm"
          label="Load more"
          data-test="load-more"
          @click="store.loadMore().catch(handleError)"
        />
      </section>
    </div>
    <!-- /jobs/:id as a nested route: the right pane at ≥ 1024 px, the whole page on phones. -->
    <div v-if="jobOpen" class="col">
      <router-view />
    </div>
  </q-page>
</template>

<script setup lang="ts">
import { RunStateSchema } from '@cronbot/protocol';
import { useQuasar } from 'quasar';
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import OutcomeChip from '../components/OutcomeChip.vue';
import { usePolling } from '../composables/usePolling';
import { formatWhen } from '../format';
import { useActivityStore } from '../stores/activity';
import { useSessionStore } from '../stores/session';

const STATES = RunStateSchema.options;

const $q = useQuasar();
const route = useRoute();
const store = useActivityStore();
const handleError = (e: unknown) => useSessionStore().handleError(e);
const { refresh } = usePolling(() => store.load());
const wide = computed(() => $q.screen.gt.sm);
const jobOpen = computed(() => route.name === 'activity-job');
const jobOptions = computed(() => store.jobs.map((j) => ({ label: j.label, value: j.id })));

function dismiss(id: string): void {
  store
    .dismiss(id)
    .then(() => refresh())
    .catch(handleError);
}
</script>
