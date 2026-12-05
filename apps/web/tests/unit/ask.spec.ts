import { ApiError } from '@cronbot/client';
import type { Job } from '@cronbot/protocol';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { Notify, QLayout, QPageContainer, Quasar } from 'quasar';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, markRaw } from 'vue';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';
import { api } from '../../src/api';
import AskPage from '../../src/pages/AskPage.vue';
import routes from '../../src/router/routes';

vi.mock('../../src/api', () => ({ api: { ask: vi.fn() } }));

const mocked = vi.mocked(api);

function askJob(text: string): Job {
  return {
    id: 'j-20261205-a1b2c3',
    text,
    context: null,
    label: 'ask-check-deploy',
    due: '2026-12-05T10:02:00',
    tz: 'UTC',
    every: null,
    until: null,
    cwd: '/home/me',
    workspace: 'cronbot',
    status: 'pending',
    origin: { tool: 'web' },
    created_at: '2026-12-05T10:00:00Z',
    claim: null,
    deferrals: 0,
    agent: null,
    permission_mode: null,
    retry_due: null,
    deleted_at: null,
    kind: 'ask',
    derived: { cwd_exists: true, cwd_trusted: true },
  };
}

let router: Router;

async function mountAsk(): Promise<VueWrapper> {
  router = createRouter({ history: createMemoryHistory(), routes });
  const pinia = createPinia();
  pinia.use(() => ({ router: markRaw(router) }));
  await router.push('/ask');
  const Shell = defineComponent(() => () => h(QLayout, () => h(QPageContainer, () => h(AskPage))));
  const w = mount(Shell, {
    global: { plugins: [[Quasar, { plugins: { Notify } }], pinia, router] },
  });
  await flushPromises();
  return w;
}

function sendButton(w: VueWrapper) {
  return w.find('[data-test="ask-send"]');
}

beforeEach(() => {
  createApp({}).use(Quasar, { plugins: { Notify } });
  vi.spyOn(Notify, 'create').mockImplementation(() => () => undefined);
  // jsdom has no ResizeObserver; QLayout watches its size with one.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  mocked.ask.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AskPage', () => {
  it('is routed at /ask', () => {
    expect(routes[0]?.children?.some((r) => r.path === 'ask' && r.name === 'ask')).toBe(true);
  });

  it('sends nothing until there are words', async () => {
    const w = await mountAsk();
    expect(sendButton(w).attributes('disabled')).toBeDefined();
    await w.find('textarea').setValue('   ');
    expect(sendButton(w).attributes('disabled')).toBeDefined();
    expect(mocked.ask).not.toHaveBeenCalled();
  });

  it('sends the trimmed words as a web ask, then says an agent has it', async () => {
    mocked.ask.mockResolvedValue({ job: askJob('check the deploy tomorrow'), warnings: [] });
    const w = await mountAsk();
    await w.find('textarea').setValue('  check the deploy tomorrow \n');
    await sendButton(w).trigger('click');
    await flushPromises();
    expect(mocked.ask).toHaveBeenCalledWith({
      text: 'check the deploy tomorrow',
      origin: { tool: 'web' },
    });
    expect(w.find('[data-test="ask-sent"]').text()).toContain('An agent is scheduling it now');
    expect(w.find('[data-test="ask-text"]').text()).toBe('check the deploy tomorrow');
    expect(w.find('[data-test="ask-watch"]').attributes('href')).toContain(
      '/jobs/j-20261205-a1b2c3',
    );

    await w.find('[data-test="ask-another"]').trigger('click');
    expect(w.find('textarea').exists()).toBe(true);
    expect((w.find('textarea').element as HTMLTextAreaElement).value).toBe('');
  });

  it("shows the server's refusal and keeps the words", async () => {
    mocked.ask.mockRejectedValue(
      new ApiError(400, 'bad_request', 'Claude Code has never run in /home/me'),
    );
    const w = await mountAsk();
    await w.find('textarea').setValue('check it');
    await sendButton(w).trigger('click');
    await flushPromises();
    expect(w.find('[data-test="ask-error"]').text()).toContain('never run in /home/me');
    expect((w.find('textarea').element as HTMLTextAreaElement).value).toBe('check it');
  });
});
