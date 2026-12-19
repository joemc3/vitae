import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useDraftView } from './use-draft-view';

// A view that is asked for while the draft is held: taken when its structure fits, else asked again at once.
function setup(initial: { n: number; text: string }) {
  let now = initial;
  const asked: { content: unknown; resolve: () => void }[] = [];
  const fetchView = vi.fn(
    (c: unknown) =>
      new Promise<{ html: string }>((resolve) => asked.push({ content: c, resolve: () => resolve({ html: `<p>${JSON.stringify(c)}</p>` }) }))
  );
  let holding = true;
  const taken = vi.fn(() => {
    holding = false;
  });
  const hook = renderHook(() =>
    useDraftView(fetchView, () => now, now, () => false, {
      active: () => holding,
      fits: (a, b) => (a as typeof now).n === (b as typeof now).n,
      taken,
    })
  );
  return { hook, asked, taken, set: (v: typeof now) => (now = v), isHolding: () => holding };
}

describe('a view while holding', () => {
  it('is taken when it has the draft\'s structure even if texts differ, and is then owed', async () => {
    const s = setup({ n: 2, text: 'a' });
    act(() => s.hook.result.current.ask());
    s.set({ n: 2, text: 'abc' }); // typed meanwhile, into the draft
    await act(async () => s.asked[0].resolve());
    expect(s.taken).toHaveBeenCalledTimes(1);
    expect(s.hook.result.current.view?.content).toEqual({ n: 2, text: 'a' });
    // owed: asked for again when the cursor leaves
    act(() => void s.hook.result.current.leave());
    expect(s.asked).toHaveLength(2);
    expect(s.asked[1].content).toEqual({ n: 2, text: 'abc' });
  });

  it('is asked for again at once when its structure is not the draft\'s, and not taken', async () => {
    const s = setup({ n: 2, text: 'a' });
    act(() => s.hook.result.current.ask());
    s.set({ n: 3, text: 'a' });
    await act(async () => s.asked[0].resolve());
    expect(s.taken).not.toHaveBeenCalled();
    expect(s.hook.result.current.view).toBeNull();
    expect(s.asked).toHaveLength(2);
    expect(s.asked[1].content).toEqual({ n: 3, text: 'a' });
    await act(async () => s.asked[1].resolve());
    expect(s.taken).toHaveBeenCalledTimes(1);
    expect(s.hook.result.current.view?.content).toEqual({ n: 3, text: 'a' });
  });

  it('keeps holding, with no view, when asking fails', async () => {
    let reject: (e: Error) => void = () => {};
    const taken = vi.fn();
    const { result } = renderHook(() =>
      useDraftView(
        () => new Promise<{ html: string }>((_, r) => (reject = r)),
        () => ({ n: 1 }),
        { n: 1 },
        () => false,
        { active: () => true, fits: () => true, taken }
      )
    );
    act(() => result.current.ask());
    await act(async () => reject(new Error('down')));
    expect(result.current.error).toBeTruthy();
    expect(taken).not.toHaveBeenCalled();
  });
});
