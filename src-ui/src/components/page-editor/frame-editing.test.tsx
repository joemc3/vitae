import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useLayoutEffect, useState } from 'react';
import { PageFrame } from '@/components/page-editor/frame';
import { RESUME_SHAPE as shape } from '@/components/page-editor/resume-shape';
import { endStep, getText, redo, setText, startDraft, undo, type DraftState } from '@/components/page-editor/draft';

const CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">';
const BODY = `
<div><span data-edit="basics.name">Name</span></div>
<span data-edit="summary">Builds things</span>
<span data-edit="experience.0.company" data-with="experience.1.company experience.2.company">Acme</span>
<ul>
  <li><span data-edit="experience.0.bullets.0">first</span></li>
  <li><span data-edit="experience.0.bullets.1">second</span></li>
</ul>
<span data-edit="experience.0.end_date">Present</span>
<span data-edit="experience.1.company">Acme</span>
<span data-edit="experience.2.company">Acme</span>
<a href="mailto:a@b.c">mail</a>`;
const page = (body = BODY, head = '<style>.x{color:red}</style>') =>
  `<!doctype html><html><head>${CSP}${head}</head><body>${body}</body></html>`;
const HTML = page();
const content = () => ({
  summary: 'Builds things',
  experience: [
    { company: 'Acme', end_date: '', bullets: ['first', 'second'] },
    { company: 'Acme' },
    { company: 'Acme' },
  ],
});

let last: DraftState;
const log: { leaves: [string, boolean][]; texts: [string[], string][] } = { leaves: [], texts: [] };

function Editable({ html, drawnFor, locked, initial }: { html: string; drawnFor?: unknown; locked?: boolean; initial?: unknown }) {
  const [s, set] = useState(() => startDraft(shape, { content: initial ?? content(), revision: 1 }));
  last = s;
  return (
    <PageFrame
      html={html}
      drawnFor={drawnFor}
      title="General resume"
      locked={locked}
      draft={{ content: s.now, shape }}
      onText={(paths, text) => {
        log.texts.push([paths, text]);
        set((x) => setText(x, paths, text, { time: Date.now() }));
      }}
      onLeave={(path, changed) => {
        log.leaves.push([path, changed]);
        set(endStep);
      }}
      onUndo={() => set(undo)}
      onRedo={() => set(redo)}
    />
  );
}

function frame() {
  return screen.getByTitle('General resume') as HTMLIFrameElement;
}

// jsdom does not load srcdoc as a browser does: write the document by hand.
function loaded(html = HTML) {
  const f = frame();
  const doc = f.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  doc.documentElement.getBoundingClientRect = () => ({ height: 800 }) as DOMRect;
  fireEvent.load(f);
  return doc;
}

const edit = (doc: Document, path: string) => doc.querySelector(`[data-edit="${path}"]`) as HTMLElement;
const typeInto = (el: HTMLElement, text: string) => {
  act(() => {
    el.textContent = text;
    fireEvent.input(el);
  });
};
const tick = () => act(() => new Promise<void>((r) => setTimeout(r, 5)));
const caretAt = (doc: Document, el: HTMLElement, offset: number) => {
  const r = doc.createRange();
  r.setStart(el.firstChild!, offset);
  r.collapse(true);
  const s = doc.getSelection()!;
  s.removeAllRanges();
  s.addRange(r);
};

afterEach(() => {
  log.leaves = [];
  log.texts = [];
  vi.restoreAllMocks();
});

describe('PageFrame editing: what is editable', () => {
  it('makes every marked text a plain-text box with a name', () => {
    render(<Editable html={HTML} />);
    const doc = loaded();
    const b = edit(doc, 'experience.0.bullets.1');
    expect(b.getAttribute('contenteditable')).toBe('plaintext-only');
    expect(b.getAttribute('role')).toBe('textbox');
    expect(b.getAttribute('aria-label')).toBe('Experience 1, bullet 2');
    expect(b.getAttribute('spellcheck')).toBe('true');
    expect(edit(doc, 'summary').getAttribute('aria-label')).toBe('Summary');
    expect(doc.querySelectorAll('[contenteditable]')).toHaveLength(doc.querySelectorAll('[data-edit]').length);
  });

  it('falls back to a text box that takes anything when the browser does not know plaintext-only', () => {
    render(<Editable html={HTML} />);
    const proto = (frame().contentWindow as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement.prototype;
    Object.defineProperty(proto, 'contentEditable', { configurable: true, get: () => 'inherit' });
    try {
      const doc = loaded();
      expect(edit(doc, 'summary').getAttribute('contenteditable')).toBe('true');
    } finally {
      delete (proto as unknown as Record<string, unknown>).contentEditable;
    }
  });

  it('stays the read-only frame without the editing props', () => {
    render(<PageFrame html={HTML} title="General resume" />);
    const doc = loaded();
    expect(doc.querySelectorAll('[contenteditable]')).toHaveLength(0);
    expect(doc.getElementById('vitae-editor-style')).toBeNull();
  });

  it('edits nothing while locked, and everything again when not', () => {
    const { rerender } = render(<Editable html={HTML} locked />);
    const doc = loaded();
    expect(doc.querySelectorAll('[contenteditable]')).toHaveLength(0);
    rerender(<Editable html={HTML} />);
    expect(doc.querySelectorAll('[contenteditable]').length).toBeGreaterThan(0);
  });

  it('has its own style, with reduced motion respected, and an empty text shows its name', () => {
    render(<Editable html={HTML} />);
    const doc = loaded();
    const css = doc.getElementById('vitae-editor-style')!.textContent!;
    expect(css).toContain('prefers-reduced-motion');
    expect(css).toContain('attr(data-hint)');
    expect(css).toContain('white-space: pre-wrap');
    const b = edit(doc, 'experience.0.bullets.1');
    expect(b.getAttribute('data-hint')).toBe('bullet 2');
    typeInto(b, '');
    expect(b.hasAttribute('data-empty')).toBe(true);
    typeInto(b, 'x');
    expect(b.hasAttribute('data-empty')).toBe(false);
  });
});

describe('PageFrame editing: typing', () => {
  it('tells what was typed, with line breaks and no-break spaces as ordinary spaces', () => {
    render(<Editable html={HTML} />);
    const doc = loaded();
    typeInto(edit(doc, 'experience.0.bullets.0'), 'one\u00a0two\nthree');
    expect(log.texts[log.texts.length - 1]).toEqual([['experience.0.bullets.0'], 'one two three']);
    expect(getText(last.now, 'experience.0.bullets.0')).toBe('one two three');
  });

  it('writes a heading over several positions to all of them', () => {
    render(<Editable html={HTML} />);
    const doc = loaded();
    const h = doc.querySelector('[data-with]') as HTMLElement;
    typeInto(h, 'Acme Inc');
    expect(log.texts[log.texts.length - 1]).toEqual([['experience.0.company', 'experience.1.company', 'experience.2.company'], 'Acme Inc']);
    expect(getText(last.now, 'experience.2.company')).toBe('Acme Inc');
    // The other marked texts of the same value follow at once.
    expect(edit(doc, 'experience.1.company').textContent).toBe('Acme Inc');
    expect(edit(doc, 'experience.2.company').textContent).toBe('Acme Inc');
  });

  it('makes no line break for Enter, nor for the other ways to ask for one, and no formatting', () => {
    render(<Editable html={HTML} />);
    const doc = loaded();
    const b = edit(doc, 'experience.0.bullets.0');
    expect(fireEvent.keyDown(b, { key: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(b, { key: 'Enter', shiftKey: true })).toBe(false);
    for (const inputType of ['insertParagraph', 'insertLineBreak', 'formatBold', 'formatItalic', 'insertFromDrop', 'insertFromPaste']) {
      const ev = new (doc.defaultView as unknown as typeof window).InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true });
      b.dispatchEvent(ev);
      expect(ev.defaultPrevented, inputType).toBe(true);
    }
    const plainTyping = new (doc.defaultView as unknown as typeof window).InputEvent('beforeinput', { inputType: 'insertText', data: 'a', bubbles: true, cancelable: true });
    b.dispatchEvent(plainTyping);
    expect(plainTyping.defaultPrevented).toBe(false);
    // An Enter that finishes a composition is the composition's.
    expect(fireEvent.keyDown(b, { key: 'Enter', isComposing: true })).toBe(true);
  });

  it('pastes plain text only, white space collapsed, at the cursor, and an input follows', () => {
    render(<Editable html={HTML} />);
    const doc = loaded();
    const b = edit(doc, 'experience.0.bullets.0');
    act(() => b.focus());
    caretAt(doc, b, 5);
    const data = { 'text/plain': ' one\n\n  two \t three ', 'text/html': '<b style="color:red">x</b>' } as Record<string, string>;
    let notPrevented = true;
    act(() => {
      notPrevented = fireEvent.paste(b, { clipboardData: { getData: (t: string) => data[t] ?? '' } });
    });
    expect(notPrevented).toBe(false);
    expect(getText(last.now, 'experience.0.bullets.0')).toBe('first one two three ');
    expect(b.children).toHaveLength(0);
  });

  it('pastes in the middle of a text and over a selection', () => {
    render(<Editable html={HTML} />);
    const doc = loaded();
    const b = edit(doc, 'experience.0.bullets.1');
    act(() => b.focus());
    const r = doc.createRange();
    r.setStart(b.firstChild!, 1);
    r.setEnd(b.firstChild!, 3);
    const s = doc.getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
    act(() => {
      fireEvent.paste(b, { clipboardData: { getData: (t: string) => (t === 'text/plain' ? 'XY' : '') } });
    });
    expect(getText(last.now, 'experience.0.bullets.1')).toBe('sXYond');
  });

  it('stops a drag and a drop inside or into a text', () => {
    render(<Editable html={HTML} />);
    const doc = loaded();
    const b = edit(doc, 'summary');
    for (const type of ['dragstart', 'dragenter', 'dragover', 'drop']) {
      const ev = new (doc.defaultView as unknown as typeof window).Event(type, { bubbles: true, cancelable: true });
      b.dispatchEvent(ev);
      expect(ev.defaultPrevented, type).toBe(true);
    }
  });

  it('still keeps links from doing anything', () => {
    render(<Editable html={HTML} />);
    const doc = loaded();
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    doc.querySelector('a')!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
  });
});

describe('PageFrame editing: Present, Name and leaving', () => {
  it('shows the stored text while the cursor is in, and puts the shown text back when left unchanged', async () => {
    render(<Editable html={HTML} />);
    const doc = loaded();
    const end = edit(doc, 'experience.0.end_date');
    expect(end.textContent).toBe('Present');
    act(() => end.focus());
    await tick();
    expect(end.textContent).toBe('');
    expect(end.hasAttribute('data-empty')).toBe(true);
    act(() => end.blur());
    expect(end.textContent).toBe('Present');
    expect(getText(last.now, 'experience.0.end_date')).toBe('');
    expect(log.leaves[log.leaves.length - 1]).toEqual(['experience.0.end_date', false]);
    expect(log.texts).toHaveLength(0);
  });

  it('keeps what was typed in its place, and says the text changed on leaving', async () => {
    render(<Editable html={HTML} />);
    const doc = loaded();
    const end = edit(doc, 'experience.0.end_date');
    act(() => end.focus());
    await tick();
    typeInto(end, '2024-05');
    act(() => end.blur());
    expect(end.textContent).toBe('2024-05');
    expect(getText(last.now, 'experience.0.end_date')).toBe('2024-05');
    expect(log.leaves[log.leaves.length - 1]).toEqual(['experience.0.end_date', true]);
  });

  it('empties a "Name" the template wrote for an empty name', async () => {
    render(<Editable html={HTML} />);
    const doc = loaded();
    const n = edit(doc, 'basics.name');
    act(() => n.focus());
    await tick();
    expect(n.textContent).toBe('');
    typeInto(n, 'Perrin');
    expect(last.now).toMatchObject({ basics: { name: 'Perrin' } });
  });

  it('Escape puts the text back as it was when the cursor came in, in the element and in the draft, and leaves', () => {
    render(<Editable html={HTML} />);
    const doc = loaded();
    const b = edit(doc, 'summary');
    act(() => b.focus());
    typeInto(b, 'Builds things badly');
    expect(getText(last.now, 'summary')).toBe('Builds things badly');
    fireEvent.keyDown(b, { key: 'Escape' });
    expect(b.textContent).toBe('Builds things');
    expect(getText(last.now, 'summary')).toBe('Builds things');
    expect(doc.activeElement).not.toBe(b);
    expect(log.leaves[log.leaves.length - 1]).toEqual(['summary', false]);
  });
});

describe('PageFrame editing: undo and redo are ours inside the page', () => {
  it('handles Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z, Ctrl+Y and the browser\'s own history kinds', () => {
    const onUndo = vi.fn();
    const onRedo = vi.fn();
    render(
      <PageFrame html={HTML} title="General resume" draft={{ content: content(), shape }} onText={() => {}} onUndo={onUndo} onRedo={onRedo} />
    );
    const doc = loaded();
    const b = edit(doc, 'summary');
    expect(fireEvent.keyDown(b, { key: 'z', ctrlKey: true })).toBe(false);
    expect(fireEvent.keyDown(b, { key: 'z', metaKey: true })).toBe(false);
    expect(onUndo).toHaveBeenCalledTimes(2);
    expect(fireEvent.keyDown(b, { key: 'Z', ctrlKey: true, shiftKey: true })).toBe(false);
    expect(fireEvent.keyDown(b, { key: 'Z', metaKey: true, shiftKey: true })).toBe(false);
    expect(fireEvent.keyDown(b, { key: 'y', ctrlKey: true })).toBe(false);
    expect(onRedo).toHaveBeenCalledTimes(3);
    for (const [inputType, fn] of [['historyUndo', onUndo], ['historyRedo', onRedo]] as const) {
      const before = fn.mock.calls.length;
      const ev = new (doc.defaultView as unknown as typeof window).InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true });
      b.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
      expect(fn.mock.calls.length).toBe(before + 1);
    }
    // Plain z is a letter.
    expect(fireEvent.keyDown(b, { key: 'z' })).toBe(true);
  });

  it('leaves the keys to the browser when nothing can be edited', () => {
    const onUndo = vi.fn();
    render(<PageFrame html={HTML} title="General resume" locked draft={{ content: content(), shape }} onText={() => {}} onUndo={onUndo} />);
    const doc = loaded();
    expect(fireEvent.keyDown(edit(doc, 'summary'), { key: 'z', ctrlKey: true })).toBe(true);
    expect(onUndo).not.toHaveBeenCalled();
  });

  it('gives each text its value at once after an undo, also in a text the cursor is not in', () => {
    render(<Editable html={HTML} />);
    const doc = loaded();
    const a = edit(doc, 'experience.0.bullets.0');
    const b = edit(doc, 'summary');
    act(() => a.focus());
    typeInto(a, 'first typed');
    act(() => b.focus());
    typeInto(b, 'summary typed');
    fireEvent.keyDown(b, { key: 'z', ctrlKey: true });
    expect(b.textContent).toBe('Builds things');
    fireEvent.keyDown(b, { key: 'z', ctrlKey: true });
    expect(a.textContent).toBe('first');
    fireEvent.keyDown(b, { key: 'y', ctrlKey: true });
    expect(a.textContent).toBe('first typed');
    expect(getText(last.now, 'experience.0.bullets.0')).toBe('first typed');
  });

  it('puts the cursor back at its place in a text it rewrites while the cursor is in', () => {
    render(<Editable html={HTML} />);
    const doc = loaded();
    const b = edit(doc, 'summary');
    act(() => b.focus());
    typeInto(b, 'Builds things well');
    caretAt(doc, b, 6);
    fireEvent.keyDown(b, { key: 'z', ctrlKey: true });
    expect(b.textContent).toBe('Builds things');
    const sel = doc.getSelection()!;
    expect(sel.anchorOffset).toBe(6);
  });
});

describe('PageFrame editing: a new html is put in place', () => {
  const NEWER = page(
    BODY.replace('second', 'second (old text from a view drawn earlier)').replace('<div>', '<div id="added">'),
    '<style>.x{color:red}</style>'
  );

  it('does not load the document again, and keeps its listeners', () => {
    const { rerender } = render(<Editable html={HTML} />);
    const doc = loaded();
    (doc as unknown as { kept: number }).kept = 1;
    const srcdoc = frame().getAttribute('srcdoc');
    rerender(<Editable html={NEWER} drawnFor={content()} />);
    expect(frame().getAttribute('srcdoc')).toBe(srcdoc);
    expect((frame().contentDocument as unknown as { kept: number }).kept).toBe(1);
    expect(doc.getElementById('added')).not.toBeNull();
    // The listeners are the document's own: typing in the new body is heard.
    typeInto(edit(doc, 'summary'), 'new summary');
    expect(getText(last.now, 'summary')).toBe('new summary');
    // And the new body is marked.
    expect(edit(doc, 'summary').getAttribute('contenteditable')).toBe('plaintext-only');
    expect(fireEvent.keyDown(edit(doc, 'summary'), { key: 'Enter' })).toBe(false);
  });

  it('keeps focus and caret, and puts typed texts the new view did not know into the new page', () => {
    const { rerender } = render(<Editable html={HTML} />);
    const doc = loaded();
    const b = edit(doc, 'experience.0.bullets.1');
    act(() => b.focus());
    typeInto(b, 'second abc');
    caretAt(doc, b, 10);
    // A view drawn for the content before the typing arrives.
    rerender(<Editable html={NEWER} drawnFor={content()} />);
    const now = edit(doc, 'experience.0.bullets.1');
    expect(now).not.toBe(b);
    expect(now.textContent).toBe('second abc');
    expect(doc.activeElement).toBe(now);
    expect(doc.getSelection()!.anchorOffset).toBe(10);
    // The next key goes on from there.
    typeInto(now, 'second abcdef');
    expect(getText(last.now, 'experience.0.bullets.1')).toBe('second abcdef');
    // Nothing was told as typing by the replacement itself.
    expect(log.texts.map((t) => t[1])).toEqual(['second abc', 'second abcdef']);
    // No stray leave either: the cursor never left.
    expect(log.leaves).toEqual([]);
  });

  it('replaces a head that differs, after the policy and with its own style kept; not one that is the same', () => {
    const { rerender } = render(<Editable html={HTML} />);
    const doc = loaded();
    const first = doc.head.querySelector('style:not([data-editor])')!;
    rerender(<Editable html={page(BODY, '<style>.x{color:red}</style>').replace('Present', 'Present')} />);
    expect(doc.head.querySelector('style:not([data-editor])')).toBe(first);
    rerender(<Editable html={page(BODY.replace('first', 'FIRST'), '<style>.x{color:blue}</style>')} drawnFor={content()} />);
    const styles = doc.head.querySelectorAll('style:not([data-editor])');
    expect(styles).toHaveLength(1);
    expect(styles[0].textContent).toContain('blue');
    expect(doc.head.firstElementChild?.getAttribute('http-equiv')).toBe('Content-Security-Policy');
    expect(doc.getElementById('vitae-editor-style')).not.toBeNull();
  });

  it('refuses a document without the policy first, also later, and keeps what is shown', () => {
    const { rerender } = render(<Editable html={HTML} />);
    const doc = loaded();
    rerender(<Editable html={`<!doctype html><html><head><title>x</title>${CSP}</head><body>REFUSED</body></html>`} />);
    expect(doc.body.textContent).not.toContain('REFUSED');
    expect(screen.getByRole('alert')).toHaveTextContent('cannot be shown');
    expect(frame()).toBeInTheDocument();
    // A good one afterwards is taken, and the notice goes.
    rerender(<Editable html={NEWER} drawnFor={content()} />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(doc.getElementById('added')).not.toBeNull();
  });

  it('removes scripts a new document would bring', () => {
    const { rerender } = render(<Editable html={HTML} />);
    const doc = loaded();
    rerender(<Editable html={page(BODY + '<script>window.parent.hacked=1</script>')} drawnFor={content()} />);
    expect(doc.querySelector('script')).toBeNull();
  });

  it('waits for the end of a composition', () => {
    const { rerender } = render(<Editable html={HTML} />);
    const doc = loaded();
    fireEvent(doc, new (doc.defaultView as unknown as typeof window).Event('compositionstart', { bubbles: true }));
    rerender(<Editable html={NEWER} drawnFor={content()} />);
    expect(doc.getElementById('added')).toBeNull();
    fireEvent(doc, new (doc.defaultView as unknown as typeof window).Event('compositionend', { bubbles: true }));
    expect(doc.getElementById('added')).not.toBeNull();
  });

  it('takes a document that arrives before the first one has loaded', () => {
    const { rerender } = render(<Editable html={HTML} />);
    rerender(<Editable html={NEWER} drawnFor={content()} />);
    const doc = loaded();
    expect(doc.getElementById('added')).not.toBeNull();
  });

  it('puts the cursor where it is asked to', () => {
    const { rerender } = render(<PageFrame html={HTML} title="General resume" draft={{ content: content(), shape }} onText={() => {}} />);
    const doc = loaded();
    rerender(
      <PageFrame html={HTML} title="General resume" draft={{ content: content(), shape }} onText={() => {}} focusPath={{ path: 'summary', n: 1 }} />
    );
    expect(doc.activeElement).toBe(edit(doc, 'summary'));
  });
});

describe('PageFrame editing: the cursor and a new page', () => {
  const END_NEWER = page(BODY.replace('<div>', '<div id="added">'));

  it('does not put "Present" back under the cursor when the page is drawn again', async () => {
    const { rerender } = render(<Editable html={HTML} />);
    const doc = loaded();
    const end = edit(doc, 'experience.0.end_date');
    act(() => end.focus());
    await tick();
    expect(end.textContent).toBe('');
    rerender(<Editable html={END_NEWER} drawnFor={content()} />);
    const now = edit(doc, 'experience.0.end_date');
    expect(doc.activeElement).toBe(now);
    expect(now.textContent).toBe('');
    typeInto(now, '2024');
    expect(getText(last.now, 'experience.0.end_date')).toBe('2024');
    // Left unchanged afterwards, the shown text still comes back.
    typeInto(now, '');
    act(() => now.blur());
    expect(now.textContent).toBe('Present');
  });

  it('empties a text whose value became missing when the draft goes back', async () => {
    render(<Editable html={HTML} />);
    const doc = loaded();
    const n = edit(doc, 'basics.name');
    act(() => n.focus());
    await tick();
    typeInto(n, 'Perrin');
    fireEvent.keyDown(n, { key: 'z', ctrlKey: true });
    expect(last.now).not.toHaveProperty('basics');
    expect(n.textContent).toBe('');
    typeInto(n, 'x');
    expect(getText(last.now, 'basics.name')).toBe('x');
  });

  const THREE = () => ({
    experience: [
      { company: 'A', bullets: [] },
      { company: 'B' },
      { company: 'C' },
    ],
  });
  const heading = page(`<span data-edit="experience.0.company" data-with="experience.1.company experience.2.company">A</span>
<span data-edit="experience.1.company">B</span><span data-edit="experience.2.company">C</span><span data-edit="summary">s</span>`);

  it('Escape on a heading over several positions changes nothing when nothing was typed', () => {
    render(<Editable html={heading} initial={THREE()} />);
    const doc = loaded(heading);
    const h = edit(doc, 'experience.0.company');
    act(() => h.focus());
    fireEvent.keyDown(h, { key: 'Escape' });
    expect(log.texts).toEqual([]);
    expect(getText(last.now, 'experience.1.company')).toBe('B');
    expect(getText(last.now, 'experience.2.company')).toBe('C');
  });

  it('Escape on a heading puts each position\'s own earlier text back', () => {
    render(<Editable html={heading} initial={THREE()} />);
    const doc = loaded(heading);
    const h = edit(doc, 'experience.0.company');
    act(() => h.focus());
    typeInto(h, 'Heading');
    expect(getText(last.now, 'experience.2.company')).toBe('Heading');
    fireEvent.keyDown(h, { key: 'Escape' });
    expect(['experience.0.company', 'experience.1.company', 'experience.2.company'].map((p) => getText(last.now, p))).toEqual(['A', 'B', 'C']);
    expect(edit(doc, 'experience.1.company').textContent).toBe('B');
  });

  it('forgets a focused text that is gone from the new page (only a locked page lets one through): no leave for it, no stale original', async () => {
    const { rerender } = render(<Editable html={heading} initial={THREE()} />);
    const doc = loaded(heading);
    const s = edit(doc, 'summary');
    act(() => s.focus());
    typeInto(s, 'typed');
    const without = page(`<span data-edit="experience.0.company">A</span><span data-edit="experience.1.company">B</span>`);
    rerender(<Editable html={without} drawnFor={THREE()} initial={THREE()} />);
    expect(edit(doc, 'summary')).toBeNull();
    expect(log.leaves).toEqual([]);
    const b = edit(doc, 'experience.1.company');
    act(() => b.focus());
    typeInto(b, 'B2');
    act(() => b.blur());
    expect(log.leaves).toEqual([['experience.1.company', true]]);
  });
});

// WebKit loads a page without web fonts before React has run its effects; StrictMode then runs
// the cleanup once, and the listeners have to come back.
it('hears typing when the page was loaded before the effects ran, under StrictMode', () => {
  function LoadsEarly() {
    useLayoutEffect(() => {
      if (!frame().contentDocument!.querySelector('[data-edit]')) loaded();
    }, []);
    return null;
  }
  render(
    <StrictMode>
      <Editable html={HTML} />
      <LoadsEarly />
    </StrictMode>
  );
  typeInto(edit(frame().contentDocument!, 'summary'), 'Builds bridges');
  expect(getText(last.now, 'summary')).toBe('Builds bridges');
});

describe('PageFrame editing: the focus is not taken back', () => {
  it('does not focus the text again when the cursor has left it for a button around the page', () => {
    const { rerender } = render(<Editable html={HTML} />);
    const doc = loaded();
    const d = edit(doc, 'summary');
    act(() => d.focus());
    typeInto(d, 'changed');
    // The focus goes to the page around: the frame's own document keeps its activeElement, but the
    // text has been left.
    act(() => {
      d.dispatchEvent(new (doc.defaultView as unknown as typeof window).FocusEvent('focusout', { bubbles: true }));
    });
    expect(doc.activeElement).toBe(d);
    rerender(<Editable html={page(BODY.replace('<div>', '<div id="added">'))} drawnFor={content()} />);
    expect(doc.getElementById('added')).not.toBeNull();
    expect(doc.activeElement).not.toBe(edit(doc, 'summary'));
  });

  it('tells where the cursor came in', () => {
    const onEnter = vi.fn();
    render(<PageFrame html={HTML} title="General resume" draft={{ content: content(), shape }} onText={() => {}} onEnter={onEnter} />);
    const doc = loaded();
    act(() => edit(doc, 'summary').focus());
    expect(onEnter).toHaveBeenCalledWith('summary', ['summary']);
  });
});
