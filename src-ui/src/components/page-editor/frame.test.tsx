import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { PageFrame } from '@/components/page-editor/frame';

const CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">';
const GOOD = `<!doctype html><html><head>${CSP}<title>x</title></head><body><a href="mailto:a@b.c">mail</a></body></html>`;

function frame() {
  return screen.getByTitle('General resume') as HTMLIFrameElement;
}

// jsdom does not load srcdoc as a browser does: write the document by hand.
function loaded(f: HTMLIFrameElement, height = 1200) {
  const doc = f.contentDocument!;
  doc.open();
  doc.write(GOOD);
  doc.close();
  boxHeight(doc, height);
  fireEvent.load(f);
  return doc;
}

function boxHeight(doc: Document, height: number) {
  doc.documentElement.getBoundingClientRect = () => ({ height }) as DOMRect;
}

describe('PageFrame', () => {
  it('keeps the sandbox that lets the parent hear events and the document not run', () => {
    render(<PageFrame html={GOOD} title="General resume" />);
    expect(frame().getAttribute('sandbox')).toBe('allow-same-origin allow-scripts');
    expect(frame().getAttribute('srcdoc')).toBe(GOOD);
  });

  it('refuses html whose head does not begin with the policy', () => {
    render(
      <PageFrame
        html={`<!doctype html><html><head><title>x</title>${CSP}</head></html>`}
        title="General resume"
      />
    );
    expect(screen.queryByTitle('General resume')).toBeNull();
    expect(screen.getByText('This page cannot be shown.')).toBeInTheDocument();
  });

  it('sets its height to its document on load', () => {
    render(<PageFrame html={GOOD} title="General resume" />);
    loaded(frame(), 1234);
    expect(frame().style.height).toBe('1234px');
  });

  it('follows its document when the width changes it', () => {
    let resize: () => void = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          resize = cb;
        }
        observe() {}
        disconnect() {}
      }
    );
    render(<PageFrame html={GOOD} title="General resume" />);
    const doc = loaded(frame(), 1000);
    boxHeight(doc, 1500);
    act(() => resize());
    expect(frame().style.height).toBe('1500px');
    // On a wider window the page gets shorter, and so does the frame.
    boxHeight(doc, 700);
    act(() => resize());
    expect(frame().style.height).toBe('700px');
    vi.unstubAllGlobals();
  });

  it('does nothing when a link inside is clicked', () => {
    render(<PageFrame html={GOOD} title="General resume" />);
    const doc = loaded(frame());
    const a = doc.querySelector('a')!;
    for (const type of ['click', 'auxclick']) {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true });
      a.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
    }
    const other = new MouseEvent('click', { bubbles: true, cancelable: true });
    doc.body.dispatchEvent(other);
    expect(other.defaultPrevented).toBe(false);
  });
});
