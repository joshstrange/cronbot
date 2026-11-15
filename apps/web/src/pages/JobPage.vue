<template>
  <!-- Rendered inside Upcoming or Activity (master-detail), so a plain block, not a q-page. -->
  <div class="q-pa-md">
    <div class="text-h6">Job {{ route.params.id }}</div>
  </div>
</template>

<script setup lang="ts">
import { useRoute } from 'vue-router';

const route = useRoute();
</script>
