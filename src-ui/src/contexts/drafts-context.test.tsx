import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { DraftsProvider, useDrafts } from '@/contexts/drafts-context';
import { setText } from '@/components/page-editor/draft';
import * as api from '@/services/api';

vi.mock('@/services/api', () => ({ isLeaving: vi.fn(() => false), isStoringStopped: vi.fn(() => false) }));

let ctx: ReturnType<typeof useDrafts>;
function Probe() {
  ctx = useDrafts();
  return null;
}
const mount = (personId = 'p1') =>
  render(
    <DraftsProvider personId={personId}>
      <Probe />
    </DraftsProvider>
  );
const type = (text: string, key = 'resume:r1') =>
  act(() => {
    ctx.edit(key, { content: { summary: 'Hello' }, revision: 2 }, (s) => setText(s, ['summary'], text, { time: 0 }));
  });
const beforeUnload = () => {
  const ev = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(ev);
  return ev.defaultPrevented;
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(api.isStoringStopped).mockReturnValue(false);
  sessionStorage.clear();
});

describe('DraftsProvider', () => {
  it('makes a draft from the base at the first change, and none when nothing changes', () => {
    mount();
    type('Hello');
    expect(ctx.get('resume:r1')).toBeUndefined();
    expect(ctx.hasUnsaved).toBe(false);
    type('Hello there');
    expect(ctx.get('resume:r1')?.now).toEqual({ summary: 'Hello there' });
    expect(ctx.hasUnsaved).toBe(true);
    expect(ctx.isUnsaved('resume:r1')).toBe(true);
    expect(ctx.isUnsaved('resume:other')).toBe(false);
    // No base and no draft: nothing is made.
    act(() => {
      expect(ctx.edit('resume:none', null, (s) => s)).toBeUndefined();
    });
  });

  it('keeps the draft in the tab\'s storage at once and takes it up again after a reload', () => {
    const first = mount();
    type('Hello there');
    expect(sessionStorage.getItem('vitae.draft.p1.resume.r1')).toContain('Hello there');
    first.unmount();
    mount();
    expect(ctx.get('resume:r1')?.now).toEqual({ summary: 'Hello there' });
    expect(ctx.get('resume:r1')?.base.revision).toBe(2);
  });

  it('removes another person\'s drafts and shows none of them', () => {
    mount('p2');
    type('Secret');
    mount('p1');
    expect(ctx.get('resume:r1')).toBeUndefined();
    expect(sessionStorage.getItem('vitae.draft.p2.resume.r1')).toBeNull();
  });

  it('forgets a draft and what the storage holds of it', () => {
    mount();
    type('Hello there');
    act(() => ctx.forget('resume:r1'));
    expect(ctx.get('resume:r1')).toBeUndefined();
    expect(Object.keys(sessionStorage)).toEqual([]);
    expect(ctx.hasUnsaved).toBe(false);
  });

  it('keeps drafts when the storage is forbidden', () => {
    vi.spyOn(globalThis, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('no', 'SecurityError');
    });
    mount();
    type('Hello there');
    type('Hello there again');
    expect(ctx.get('resume:r1')?.now).toEqual({ summary: 'Hello there again' });
  });

  it('asks the browser to warn before leaving only while something is unsaved, and not when the app leaves by itself', () => {
    mount();
    expect(beforeUnload()).toBe(false);
    type('Hello there');
    expect(beforeUnload()).toBe(true);
    vi.mocked(api.isLeaving).mockReturnValue(true);
    expect(beforeUnload()).toBe(false);
    vi.mocked(api.isLeaving).mockReturnValue(false);
    act(() => ctx.forget('resume:r1'));
    expect(beforeUnload()).toBe(false);
  });

  it('counts a save nobody answered as unsaved', () => {
    mount();
    type('Hello there');
    act(() => {
      ctx.edit('resume:r1', null, (s) => ({ ...s, base: { content: s.now, revision: 3 }, unanswered: s.now }));
    });
    expect(ctx.hasUnsaved).toBe(true);
  });
});
