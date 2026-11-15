<template>
  <q-layout view="hHh Lpr fFf">
    <q-header bordered>
      <q-toolbar>
        <q-toolbar-title>cronbot</q-toolbar-title>
        <q-btn flat round icon="settings" aria-label="Settings" :to="{ name: 'settings' }" />
      </q-toolbar>
    </q-header>

    <!-- ≥ 1024 px: a left drawer. Phones get the bottom tab bar instead. -->
    <q-drawer v-if="wide" :model-value="true" side="left" persistent bordered :width="220">
      <q-list padding>
        <q-item v-for="tab in tabs" :key="tab.name" clickable :to="{ name: tab.name }">
          <q-item-section avatar><q-icon :name="tab.icon" /></q-item-section>
          <q-item-section>{{ tab.label }}</q-item-section>
        </q-item>
      </q-list>
    </q-drawer>

    <q-page-container>
      <router-view />
    </q-page-container>

    <q-footer v-if="!wide" bordered>
      <q-tabs dense no-caps align="justify">
        <q-route-tab
          v-for="tab in tabs"
          :key="tab.name"
          :to="{ name: tab.name }"
          :icon="tab.icon"
          :label="tab.label"
        />
      </q-tabs>
    </q-footer>
  </q-layout>
</template>

<script setup lang="ts">
import { useQuasar } from 'quasar';
import { computed } from 'vue';

const $q = useQuasar();
/** Quasar's md breakpoint starts at 1024 px. */
const wide = computed(() => $q.screen.gt.sm);

const tabs = [
  { name: 'upcoming', label: 'Upcoming', icon: 'schedule' },
  { name: 'calendar', label: 'Calendar', icon: 'calendar_month' },
  { name: 'activity', label: 'Activity', icon: 'history' },
] as const;
</script>
