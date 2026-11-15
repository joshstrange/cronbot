<template>
  <!-- Outside MainLayout: nothing else works until the browser signs in again. -->
  <div class="fullscreen flex flex-center q-pa-lg">
    <div class="text-center" style="max-width: 28rem">
      <div class="text-h5 q-mb-md">Signed out</div>
      <p class="text-body1">
        Sign in again: run <code>cronbot ui</code> on the computer running cronbot, then open the
        link it prints.
      </p>
    </div>
  </div>
</template>
