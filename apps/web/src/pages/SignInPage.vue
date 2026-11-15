<template>
  <!-- Outside MainLayout: nothing else works until the browser signs in again. -->
  <div class="signed-out">
    <div class="signed-out__card">
      <div class="signed-out__brand">cronbot</div>
      <h1 class="cb-title signed-out__title">Signed out</h1>
      <p class="signed-out__text">
        Sign in again: run <code>cronbot ui</code> on the computer running cronbot, then open the
        link it prints.
      </p>
    </div>
  </div>
</template>

<style scoped>
.signed-out {
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 16px;
  overflow-y: auto;
  background: var(--cb-bg);
  color: var(--cb-text);
}
.signed-out__card {
  width: 100%;
  max-width: 28rem;
  padding: 32px 28px;
  text-align: center;
  background: var(--cb-surface);
  border: 1px solid var(--cb-line);
  border-radius: var(--cb-radius-sheet);
  box-shadow: var(--cb-shadow-float);
}
.signed-out__brand {
  color: var(--cb-accent);
  font-weight: 650;
  font-size: 15px;
}
.signed-out__title {
  margin: 8px 0 12px;
}
.signed-out__text {
  margin: 0;
  color: var(--cb-muted);
}
.signed-out__text code {
  color: var(--cb-text);
}
</style>
