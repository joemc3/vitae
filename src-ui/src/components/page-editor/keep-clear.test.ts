import { afterEach, describe, expect, it } from 'vitest';
import { keepClear } from './keep-clear';

const box = (el: HTMLElement, top: number, bottom: number) => {
  el.getBoundingClientRect = () => ({ top, bottom, height: bottom - top }) as DOMRect;
  return el;
};

// A scrolling box of 0 to 600 on the screen, a strip down to 50 and a bar from 540 over a page that begins at 100.
function page(scrollTop = 200) {
  const scroller = box(document.createElement('main'), 0, 600);
  scroller.style.overflowY = 'auto';
  Object.defineProperty(scroller, 'scrollHeight', { value: 2000 });
  Object.defineProperty(scroller, 'clientHeight', { value: 600 });
  const frame = box(document.createElement('div'), 100, 1500);
  scroller.append(frame);
  document.body.append(scroller);
  scroller.scrollTop = scrollTop;
  return { scroller, frame, strip: box(document.createElement('div'), 0, 50), bar: box(document.createElement('div'), 540, 600) };
}
afterEach(() => document.body.replaceChildren());

describe('the cursor is kept clear of the strip and the bar', () => {
  it('scrolls down by what the bar covers, and a little room', () => {
    const p = page();
    keepClear(p.frame, { top: 460, bottom: 480 }, p.strip, p.bar);
    expect(p.scroller.scrollTop).toBe(200 + 580 - 532);
  });
  it('scrolls up by what the strip covers', () => {
    const p = page();
    keepClear(p.frame, { top: -70, bottom: -50 }, p.strip, p.bar);
    expect(p.scroller.scrollTop).toBe(200 - 28);
  });
  it('does nothing for a cursor that can be seen, and minds only the edge of the screen without a bar', () => {
    const p = page();
    keepClear(p.frame, { top: 300, bottom: 320 }, p.strip, p.bar);
    expect(p.scroller.scrollTop).toBe(200);
    keepClear(p.frame, { top: 460, bottom: 480 });
    expect(p.scroller.scrollTop).toBe(200);
  });
});
