import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { PageFrame } from '@/components/page-editor/frame';

const CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">';
const GIF = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
const page = (body: string) => `<!doctype html><html><head>${CSP}</head><body>${body}</body></html>`;
const BODY =
  `<img data-photo src="${GIF}"><a href="#contact">c</a><a href="mailto:a@b.c">m</a>` +
  '<a href="resume.pdf" target="_blank">r</a><div data-add="awards"></div><p data-edit="summary">Hi</p>';
const GOOD = page(BODY);

function frame() {
  return screen.getByTitle('Site') as HTMLIFrameElement;
}
function loaded(f: HTMLIFrameElement, html = GOOD) {
  const doc = f.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  doc.documentElement.getBoundingClientRect = () => ({ height: 900 }) as DOMRect;
  fireEvent.load(f);
  return doc;
}
const src = (d: Document) => d.querySelector('img[data-photo]')!.getAttribute('src');

describe('PageFrame that only shows', () => {
  it('stops every kind of link and makes nothing editable', () => {
    render(<PageFrame html={GOOD} title="Site" />);
    const d = loaded(frame());
    for (const a of Array.from(d.querySelectorAll('a'))) {
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });
      a.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(true);
    }
    expect(d.querySelector('[contenteditable]')).toBeNull();
    expect(d.querySelector('button')).toBeNull();
    expect(d.getElementById('vitae-editor-style')).toBeNull();
  });

  it('takes no press until its links are stopped', () => {
    render(<PageFrame html={GOOD} title="Site" />);
    expect(frame().style.pointerEvents).toBe('none');
    loaded(frame());
    expect(frame().style.pointerEvents).toBe('');
  });

  it('takes its height from the document again when the window changes it', async () => {
    render(<PageFrame html={GOOD} title="Site" />);
    const d = loaded(frame());
    expect(frame().style.height).toBe('900px');
    d.documentElement.getBoundingClientRect = () => ({ height: 1400 }) as DOMRect;
    await act(async () => {});
    // Without a ResizeObserver (jsdom) a later load measures again.
    fireEvent.load(frame());
    expect(frame().style.height).toBe('1400px');
  });
});

describe('PageFrame photo', () => {
  it('puts the picture in after the load, and keeps it when the page is replaced', () => {
    const { rerender } = render(<PageFrame html={GOOD} title="Site" photo="blob:one" />);
    const d = loaded(frame());
    expect(src(d)).toBe('blob:one');
    rerender(<PageFrame html={page(BODY + '<p>more</p>')} title="Site" photo="blob:one" />);
    expect(src(d)).toBe('blob:one');
  });

  it('changes with the prop, and goes back to the transparent picture without one', () => {
    const { rerender } = render(<PageFrame html={GOOD} title="Site" photo="blob:one" />);
    const d = loaded(frame());
    rerender(<PageFrame html={GOOD} title="Site" photo="blob:two" />);
    expect(src(d)).toBe('blob:two');
    rerender(<PageFrame html={GOOD} title="Site" photo={null} />);
    expect(src(d)).toBe(GIF);
  });

  it('leaves the transparent picture when there is no photo', () => {
    render(<PageFrame html={GOOD} title="Site" />);
    expect(src(loaded(frame()))).toBe(GIF);
  });

  it('does not fail on a page without a photo place', () => {
    render(<PageFrame html={page('<p>x</p>')} title="Site" photo="blob:one" />);
    loaded(frame(), page('<p>x</p>'));
    expect(frame()).toBeTruthy();
  });
});
