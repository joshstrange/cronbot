<template>
  <q-page class="row no-wrap">
    <!-- The list. On phones it gives way to an open job. -->
    <div v-show="wide || !jobOpen" class="col q-pa-md">
      <div class="text-h6">Activity</div>
    </div>
    <!-- /jobs/:id as a nested route: the right pane at ≥ 1024 px, the whole page on phones. -->
    <div v-if="jobOpen" class="col">
      <router-view />
    </div>
  </q-page>
</template>

<script setup lang="ts">
import { useQuasar } from 'quasar';
import { computed } from 'vue';
import { useRoute } from 'vue-router';

const $q = useQuasar();
const route = useRoute();
const wide = computed(() => $q.screen.gt.sm);
const jobOpen = computed(() => route.name === 'activity-job');
</script>
