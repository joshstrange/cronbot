import { defineStore } from '#q-app/wrappers';
import { createPinia } from 'pinia';

// Quasar's generated app gives every store the router as `this.router` (typed in .quasar/pinia.d.ts).
export default defineStore(() => createPinia());
