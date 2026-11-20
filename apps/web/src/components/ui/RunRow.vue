<template>
  <article class="run-row" :class="{ 'is-open': open }" :data-run="run.id" @click="toggle">
    <div class="run-row__head">
      <div class="run-row__main">
        <router-link v-if="jobLabel && jobTo" class="run-row__job" :to="jobTo" @click.stop>{{
          jobLabel
        }}</router-link>
        <div v-else-if="jobLabel" class="run-row__job">{{ jobLabel }}</div>
        <!-- The keyboard way in; a click anywhere on the row does the same. -->
        <button
          type="button"
          class="run-row__toggle cb-row-title"
          :aria-expanded="open"
          :aria-controls="open ? bodyId : undefined"
        >
          {{ described.title }}
        </button>
        <div v-if="described.detail" class="cb-caption run-row__detail">{{ described.detail }}</div>
      </div>
      <div class="run-row__side">
        <StatusChip :state="run.state" :legacy="run.legacy" />
        <time class="cb-caption run-row__when" :datetime="run.started_at">{{
          when(run.started_at)
        }}</time>
      </div>
      <q-icon name="expand_more" size="20px" class="run-row__chevron" aria-hidden="true" />
    </div>

    <div v-if="open" :id="bodyId" class="run-row__body" @click.stop>
      <div v-if="!detail" class="run-row__loading" aria-label="Loading run details">
        <q-skeleton type="text" width="60%" />
        <q-skeleton type="text" width="40%" />
      </div>
      <template v-else>
        <dl class="run-row__facts">
          <template v-if="full.detail">
            <dt>Reason</dt>
            <dd>{{ full.detail }}</dd>
          </template>
          <template v-if="detail.run.summary">
            <dt>Summary</dt>
            <dd class="run-row__summary">{{ detail.run.summary }}</dd>
          </template>
          <dt>Started</dt>
          <dd class="run-row__time">{{ when(detail.run.started_at) }}</dd>
          <dt>Ended</dt>
          <dd class="run-row__time">
            {{ detail.run.ended_at ? when(detail.run.ended_at) : 'Still running' }}
          </dd>
          <template v-if="detail.run.promoted_at">
            <dt>Promoted</dt>
            <dd class="run-row__time">{{ when(detail.run.promoted_at) }}</dd>
          </template>
          <template v-if="detail.resume_command">
            <dt>Resume</dt>
            <dd class="run-row__resume">
              <code>{{ detail.resume_command }}</code>
              <q-btn
                flat
                round
                size="sm"
                icon="content_copy"
                aria-label="Copy resume command"
                class="run-row__copy"
                @click="copy(detail.resume_command)"
              />
            </dd>
          </template>
        </dl>
        <router-link
          v-if="detail.conversation_available"
          class="run-row__conversation"
          :to="{ name: 'run-conversation', params: { id: run.id } }"
          >Conversation</router-link
        >

        <details v-if="technical.length" class="run-row__technical">
          <summary>Technical details</summary>
          <dl class="run-row__facts">
            <template v-for="t in technical" :key="t.label">
              <dt>{{ t.label }}</dt>
              <dd>
                <code>{{ t.value }}</code>
              </dd>
            </template>
          </dl>
        </details>
      </template>
    </div>
  </article>
</template>

<script setup lang="ts">
import type { Run, RunResponse } from '@cronbot/protocol';
import { computed, ref } from 'vue';
import type { RouteLocationRaw } from 'vue-router';
import { api } from '../../api';
import { formatWhen } from '../../format';
import { notify } from '../../notify';
import { describeRun } from '../../runs';
import { useSessionStore } from '../../stores/session';
import StatusChip from './StatusChip.vue';

const props = defineProps<{
  run: Run;
  /** The run's job, shown above the title where runs of several jobs mix (Activity). */
  jobLabel?: string;
  /** Where the job label goes. */
  jobTo?: RouteLocationRaw;
}>();

const open = ref(false);
const detail = ref<RunResponse | null>(null);
const bodyId = computed(() => `run-${props.run.id}-details`);

const described = computed(() => describeRun(props.run));
/** The loaded run, which may have moved on since the list was fetched. */
const full = computed(() => describeRun(detail.value?.run ?? props.run));

/** Machine-shaped facts: only ever inside the "Technical details" disclosure. */
const technical = computed(() => {
  const r = detail.value?.run ?? props.run;
  const rows: { label: string; value: string }[] = [];
  if (full.value.technical) rows.push({ label: 'Reason', value: full.value.technical });
  if (r.terminal) rows.push({ label: 'Terminal', value: r.terminal });
  if (r.session_id) rows.push({ label: 'Session', value: r.session_id });
  return rows;
});

function when(iso: string): string {
  return formatWhen(iso, new Date().toISOString());
}

async function toggle(): Promise<void> {
  open.value = !open.value;
  if (!open.value || detail.value) return;
  try {
    detail.value = await api.getRunDetail(props.run.id);
  } catch (e) {
    open.value = false;
    useSessionStore().handleError(e);
  }
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    notify('positive', 'Copied', 1500);
  } catch {
    // Plain HTTP on a tailnet address is not a secure context, so there may be no clipboard.
    notify('warning', 'Copy is not available here; select the text.');
  }
}
</script>

<style scoped>
.run-row {
  border-bottom: 1px solid var(--cb-line);
  cursor: pointer;
  transition: background-color 120ms ease;
}
.run-row:hover,
.run-row.is-open {
  background: var(--cb-raised);
}
.run-row__head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-height: 56px;
  padding: 10px 12px 10px 16px;
}
.run-row__main {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}
.run-row__job {
  align-self: flex-start;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--cb-text);
  font-weight: 550;
  text-decoration: none;
  /* A 44 px target without pushing the title away. */
  padding: 12px 0;
  margin: -12px 0 -10px;
}
a.run-row__job:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}
.run-row__toggle {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
  font-family: inherit;
  text-align: left;
  color: var(--cb-text);
  cursor: pointer;
}
.run-row__job + .run-row__toggle {
  font-weight: 400;
  color: var(--cb-text);
}
.run-row__toggle:focus-visible {
  outline: 2px solid var(--cb-accent);
  outline-offset: 2px;
  border-radius: 4px;
}
.run-row__detail {
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.run-row__side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  flex: none;
}
.run-row__when {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.run-row__chevron {
  flex: none;
  margin-top: 1px;
  color: var(--cb-muted);
  transition: transform 160ms ease;
}
.run-row.is-open .run-row__chevron {
  transform: rotate(180deg);
}

.run-row__body {
  padding: 0 16px 14px;
  cursor: auto;
}
.run-row__loading {
  max-width: 24rem;
}
.run-row__facts {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  column-gap: 20px;
  row-gap: 6px;
  margin: 0;
  padding: 12px 0 0;
  border-top: 1px solid var(--cb-line);
}
.run-row__facts dt {
  color: var(--cb-muted);
  font-size: 13px;
  line-height: 22px;
}
.run-row__facts dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}
.run-row__summary {
  white-space: pre-wrap;
}
.run-row__time {
  font-variant-numeric: tabular-nums;
}
.run-row__resume {
  display: flex;
  align-items: flex-start;
  gap: 4px;
}
.run-row__conversation {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--cb-accent);
}
.run-row__resume code {
  flex: 1;
  min-width: 0;
  word-break: break-all;
}
/* A small icon, a full 44 px target. */
.run-row__copy {
  flex: none;
  min-width: 44px;
  min-height: 44px;
  margin-top: -12px;
  color: var(--cb-muted);
}
code {
  font-size: 13px;
  line-height: 20px;
}
.run-row__technical {
  margin-top: 12px;
}
/* A flex summary loses the native marker: the chevron says it opens. */
.run-row__technical summary {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--cb-muted);
  font-size: 13px;
  cursor: pointer;
  list-style: none;
}
.run-row__technical summary::-webkit-details-marker {
  display: none;
}
/* A small chevron drawn in CSS, so the summary's text stays just its words. */
.run-row__technical summary::after {
  content: '';
  width: 6px;
  height: 6px;
  margin: -3px 0 0 8px;
  border-right: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(45deg);
  transition: transform 160ms ease;
}
.run-row__technical[open] summary::after {
  margin-top: 3px;
  transform: rotate(-135deg);
}
.run-row__technical summary:hover {
  color: var(--cb-text);
}
.run-row__technical .run-row__facts {
  border-top: 0;
  padding-top: 0;
}

@media (min-width: 1024px) {
  .run-row__head {
    padding-left: 24px;
    padding-right: 16px;
  }
  .run-row__body {
    padding-left: 24px;
    padding-right: 24px;
  }
}
</style>
