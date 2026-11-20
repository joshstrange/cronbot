import type { Conversation, ConversationResponse, Run } from '@cronbot/protocol';
import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { Quasar } from 'quasar';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getRunDetail: vi.fn(),
  getRunConversation: vi.fn(),
  getJob: vi.fn(),
}));
vi.mock('../../src/api', () => ({ api }));
const router = vi.hoisted(() => ({ back: vi.fn(), push: vi.fn() }));
vi.mock('vue-router', async (orig) => ({
  ...(await orig<typeof import('vue-router')>()),
  useRoute: () => ({ params: { id: 'r1' }, name: 'run-conversation' }),
  useRouter: () => router,
}));

import ConversationPage from '../../src/pages/ConversationPage.vue';
import { renderMarkdown } from '../../src/markdown';

const run = (over: Partial<Run> = {}): Run =>
  ({
    id: 'r1',
    job_id: 'j1',
    agent: 'claude',
    occurrence: '2026-11-15T09:00',
    started_at: '2026-11-15T14:00:00.000Z',
    ended_at: '2026-11-15T14:05:00.000Z',
    state: 'needs_you',
    legacy: false,
    ...over,
  }) as Run;

const convo = (over: Partial<Conversation> = {}): Conversation => ({
  brief: 'Check the deploy',
  complete: true,
  items: [
    { kind: 'message', role: 'agent', text: 'Looking **now**', at: null },
    {
      kind: 'step',
      tool: 'Bash',
      title: 'List files',
      input: 'ls -la',
      output: 'file-a\nfile-b',
      output_truncated: false,
      is_error: false,
      at: null,
    },
    { kind: 'message', role: 'agent', text: 'All done', at: null },
  ],
  ...over,
});

async function mountPage(res: ConversationResponse, r: Run = run()) {
  api.getRunDetail.mockResolvedValue({ run: r, conversation_available: true });
  api.getRunConversation.mockResolvedValue(res);
  api.getJob.mockResolvedValue({ job: { id: 'j1', label: 'deploy check' }, warnings: [] });
  const w = mount(ConversationPage, {
    global: { plugins: [Quasar], stubs: { RouterLink: RouterLinkStub } },
    attachTo: document.body,
  });
  await flushPromises();
  return w;
}

beforeEach(() => {
  vi.resetAllMocks();
  setActivePinia(createPinia());
  document.body.innerHTML = '';
});

describe('ConversationPage', () => {
  it('renders brief collapsed, agent messages as markdown, steps as details with title and output', async () => {
    const w = await mountPage({ conversation: convo(), reason: null });
    expect(w.text()).toContain('deploy check');
    expect(w.find('.status-chip').text()).toBe('needed you');
    const brief = w.find('[data-test="brief"]');
    expect(brief.element.tagName).toBe('DETAILS');
    expect((brief.element as HTMLDetailsElement).open).toBe(false);
    expect(brief.text()).toContain('Check the deploy');
    expect(w.find('strong').text()).toBe('now');
    const step = w.find('[data-test="step"]');
    expect(step.element.tagName).toBe('DETAILS');
    expect(step.find('summary').text()).toContain('List files');
    expect(step.text()).toContain('ls -la');
    expect(step.text()).toContain('file-a');
    expect(w.text()).not.toContain('The conversation ends here');
    expect(w.text()).not.toContain('Still running');
  });

  it('marks a truncated output', async () => {
    const c = convo({
      items: [
        {
          kind: 'step',
          tool: 'Bash',
          title: 't',
          input: 'x',
          output: 'abc',
          output_truncated: true,
          is_error: false,
          at: null,
        },
      ],
    });
    const w = await mountPage({ conversation: c, reason: null });
    expect(w.text()).toContain('Output cut at 16,384 characters');
  });

  it('running and incomplete shows Still running and a Refresh that refetches', async () => {
    const w = await mountPage(
      { conversation: convo({ complete: false }), reason: null },
      run({ state: 'running', ended_at: null }),
    );
    expect(w.text()).toContain('Still running');
    expect(api.getRunConversation).toHaveBeenCalledTimes(1);
    const btn = w.findAll('button').find((b) => b.text() === 'Refresh');
    expect(btn).toBeTruthy();
    await btn!.trigger('click');
    await flushPromises();
    expect(api.getRunConversation).toHaveBeenCalledTimes(2);
  });

  it('ended and incomplete shows the conversation ends here, with a Refresh', async () => {
    // A quiet run in its closing window has ended, yet its agent may still write.
    const w = await mountPage(
      { conversation: convo({ complete: false }), reason: null },
      run({ state: 'nothing' }),
    );
    expect(w.text()).toContain('The conversation ends here');
    expect(w.text()).not.toContain('Still running');
    expect(w.findAll('button').some((b) => b.text() === 'Refresh')).toBe(true);
  });

  it('an open needs-you run that is incomplete shows Still running, not the end', async () => {
    const w = await mountPage(
      { conversation: convo({ complete: false }), reason: null },
      run({ state: 'needs_you', ended_at: null }),
    );
    expect(w.text()).toContain('Still running');
    expect(w.text()).not.toContain('The conversation ends here');
    expect(w.findAll('button').some((b) => b.text() === 'Refresh')).toBe(true);
  });

  it('conversation null shows the reason and nothing else', async () => {
    const w = await mountPage({ conversation: null, reason: "Claude's session file is gone" });
    expect(w.text()).toContain("Claude's session file is gone");
    expect(w.find('[data-test="step"]').exists()).toBe(false);
    expect(w.find('[data-test="brief"]').exists()).toBe(false);
  });

  it('degrades to a message when the fetch fails', async () => {
    api.getRunDetail.mockResolvedValue({ run: run() });
    api.getRunConversation.mockRejectedValue(new Error('boom'));
    api.getJob.mockResolvedValue({ job: { label: 'x' }, warnings: [] });
    const w = mount(ConversationPage, {
      global: { plugins: [Quasar], stubs: { RouterLink: RouterLinkStub } },
    });
    await flushPromises();
    expect(w.find('[data-test="load-error"]').exists()).toBe(true);
  });
});

describe('renderMarkdown', () => {
  it('is inert: raw html is text and javascript: links get no href', () => {
    const html = renderMarkdown('<script>x</script>\n\n[a](javascript:alert(1))');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('<a');
  });

  it('opens links in a new tab safely', () => {
    const html = renderMarkdown('[a](https://example.com) and https://example.org');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html.match(/rel="noopener noreferrer"/g)).toHaveLength(2);
  });

  it('never emits an img: an image becomes a link with its alt text', () => {
    const html = renderMarkdown('![pic <b>](https://example.com/a.png?d=1)');
    expect(html).not.toContain('<img');
    expect(html).toContain('<a href="https://example.com/a.png?d=1"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('pic &lt;b&gt;');
    expect(renderMarkdown('![x](javascript:alert(1))')).not.toContain('<a');
  });
});
