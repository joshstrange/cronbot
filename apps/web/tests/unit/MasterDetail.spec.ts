import { mount } from '@vue/test-utils';
import { Quasar, Screen } from 'quasar';
import { afterEach, describe, expect, it } from 'vitest';
import { nextTick } from 'vue';
import MasterDetail from '../../src/components/ui/MasterDetail.vue';

// Width comes from Quasar's Screen, set explicitly: jsdom's default width is not a phone or a desk.
async function mountAt(wide: boolean, detailOpen: boolean, emptyText?: string) {
  const w = mount(MasterDetail, {
    props: { detailOpen, ...(emptyText ? { emptyText } : {}) },
    slots: {
      list: '<div data-test="the-list">jobs</div>',
      detail: '<div data-test="the-detail">a job</div>',
    },
    global: { plugins: [Quasar] },
    attachTo: document.body,
  });
  Screen.gt.sm = wide;
  Screen.lt.md = !wide;
  await nextTick();
  return w;
}

afterEach(() => {
  Screen.gt.sm = true;
  Screen.lt.md = false;
  document.body.innerHTML = '';
});

describe('MasterDetail', () => {
  it('on phones shows only the open detail and keeps the list mounted but hidden', async () => {
    const w = await mountAt(false, true);
    expect(w.find('[data-test="master-detail"]').exists()).toBe(true);
    const list = w.find('[data-pane="list"]');
    expect(list.exists()).toBe(true);
    expect(list.isVisible()).toBe(false);
    expect(w.find('[data-test="the-list"]').exists()).toBe(true);
    expect(w.find('[data-pane="detail"]').isVisible()).toBe(true);
    expect(w.find('[data-test="the-detail"]').isVisible()).toBe(true);
  });

  it('on phones shows the list and no detail while none is open', async () => {
    const w = await mountAt(false, false);
    expect(w.find('[data-pane="list"]').isVisible()).toBe(true);
    expect(w.find('[data-pane="detail"]').exists()).toBe(false);
    expect(w.find('[data-test="the-detail"]').exists()).toBe(false);
    expect(w.text()).not.toContain('Choose a job');
  });

  it('on wide screens shows both panes, with the empty text while none is open', async () => {
    const closed = await mountAt(true, false);
    expect(closed.find('[data-pane="list"]').isVisible()).toBe(true);
    expect(closed.find('[data-pane="detail"]').isVisible()).toBe(true);
    expect(closed.find('[data-test="the-detail"]').exists()).toBe(false);
    expect(closed.find('[data-pane="detail"]').text()).toContain(
      'Choose a job to see its schedule and runs',
    );
    closed.unmount();

    const open = await mountAt(true, true);
    expect(open.find('[data-pane="list"]').isVisible()).toBe(true);
    expect(open.find('[data-test="the-detail"]').isVisible()).toBe(true);
    expect(open.text()).not.toContain('Choose a job');
  });

  it('takes its own empty text', async () => {
    const w = await mountAt(true, false, 'Pick a run');
    expect(w.find('[data-pane="detail"]').text()).toContain('Pick a run');
  });
});
