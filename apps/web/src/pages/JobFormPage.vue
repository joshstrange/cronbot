<template>
  <q-page padding>
    <div class="text-h6">{{ route.params.id ? 'Edit job' : 'Add job' }}</div>
  </q-page>
</template>

<script setup lang="ts">
import { useRoute } from 'vue-router';

const route = useRoute();
</script>
