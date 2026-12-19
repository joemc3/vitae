import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { PageFrame, type PageFrameProps } from './frame';
import { RESUME_SHAPE as shape } from './resume-shape';

const CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">';
const BODY = `
<span data-edit="summary">Builds things</span>
<div data-item="experience.0">
  <span data-edit="experience.0.title">Dev</span>
  <ul>
    <li><span data-edit="experience.0.bullets.0">first line</span></li>
    <li><span data-edit="experience.0.bullets.1"></span></li>
  </ul>
</div>
<div data-add="awards"></div>`;
const HTML = `<!doctype html><html><head>${CSP}</head><body>${BODY}</body></html>`;
const content = () => ({ summary: 'Builds things', experience: [{ title: 'Dev', bullets: ['first line', ''] }] });

function setup(extra: Partial<PageFrameProps> = {}) {
  const spies = {
    onText: vi.fn(), onSplit: vi.fn(), onRemoveLine: vi.fn(), onMove: vi.fn(), onToolbar: vi.fn(), onAdd: vi.fn(), onHeld: vi.fn(),
  };
  const props: PageFrameProps = { html: HTML, title: 'General resume', draft: { content: content(), shape }, ...spies, ...extra };
  const view = render(<PageFrame {...props} />);
  const f = screen.getByTitle('General resume') as HTMLIFrameElement;
  const doc = f.contentDocument!;
  doc.open();
  doc.write(HTML);
  doc.close();
  doc.documentElement.getBoundingClientRect = () => ({ height: 800 }) as DOMRect;
  fireEvent.load(f);
  const again = (more: Partial<PageFrameProps>) => view.rerender(<PageFrame {...props} {...more} />);
  return { doc, spies, again, props };
}
const edit = (doc: Document, path: string) => doc.querySelector(`[data-edit="${path}"]`) as HTMLElement;
const caret = (doc: Document, el: HTMLElement, start: number, end = start) => {
  const r = doc.createRange();
  r.setStart(el.firstChild!, start);
  r.setEnd(el.firstChild!, end);
  const s = doc.getSelection()!;
  s.removeAllRanges();
  s.addRange(r);
};
const input = (doc: Document, el: HTMLElement, inputType: string, data?: string) => {
  const ev = new (doc.defaultView as unknown as typeof window).InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true });
  el.dispatchEvent(ev);
  return ev;
};

describe('Enter', () => {
  it('splits a line at the caret and around a selection, and not other texts', () => {
    const { doc, spies } = setup();
    const line = edit(doc, 'experience.0.bullets.0');
    act(() => line.focus());
    for (const [start, end] of [[0, 0], [5, 5], [10, 10], [2, 7]]) {
      caret(doc, line, start, end);
      expect(fireEvent.keyDown(line, { key: 'Enter' })).toBe(false);
      expect(spies.onSplit).toHaveBeenLastCalledWith('experience.0.bullets.0', start, end);
    }
    expect(spies.onSplit).toHaveBeenCalledTimes(4);
    const title = edit(doc, 'experience.0.title');
    spies.onSplit.mockClear();
    fireEvent.keyDown(title, { key: 'Enter' });
    fireEvent.keyDown(edit(doc, 'summary'), { key: 'Enter' });
    expect(spies.onSplit).not.toHaveBeenCalled();
  });

  it('is one split for a key that also sends insertParagraph, and one for a phone that sends only that', () => {
    const { doc, spies } = setup();
    const line = edit(doc, 'experience.0.bullets.0');
    act(() => line.focus());
    caret(doc, line, 3);
    fireEvent.keyDown(line, { key: 'Enter' });
    expect(input(doc, line, 'insertParagraph').defaultPrevented).toBe(true);
    expect(spies.onSplit).toHaveBeenCalledTimes(1);
    return new Promise<void>((resolve) =>
      setTimeout(() => {
        input(doc, line, 'insertParagraph');
        expect(spies.onSplit).toHaveBeenCalledTimes(2);
        expect(spies.onSplit).toHaveBeenLastCalledWith('experience.0.bullets.0', 3, 3);
        resolve();
      }, 5)
    );
  });
});

describe('Backspace, Alt+arrows and Alt+F10', () => {
  it('removes an empty line, and only an empty line, and not on repeat', () => {
    const { doc, spies } = setup();
    const empty = edit(doc, 'experience.0.bullets.1');
    act(() => empty.focus());
    expect(fireEvent.keyDown(empty, { key: 'Backspace' })).toBe(false);
    expect(spies.onRemoveLine).toHaveBeenCalledWith('experience.0.bullets.1');
    spies.onRemoveLine.mockClear();
    fireEvent.keyDown(empty, { key: 'Backspace', repeat: true });
    expect(spies.onRemoveLine).not.toHaveBeenCalled();
    const full = edit(doc, 'experience.0.bullets.0');
    expect(fireEvent.keyDown(full, { key: 'Backspace' })).toBe(true);
    const title = edit(doc, 'experience.0.title');
    title.textContent = '';
    fireEvent.keyDown(title, { key: 'Backspace' });
    expect(spies.onRemoveLine).not.toHaveBeenCalled();
  });

  it('moves by Alt+Up and Alt+Down with the caret, and goes to the strip by Alt+F10', () => {
    const { doc, spies } = setup();
    const line = edit(doc, 'experience.0.bullets.0');
    act(() => line.focus());
    caret(doc, line, 4);
    expect(fireEvent.keyDown(line, { key: 'ArrowUp', altKey: true })).toBe(false);
    expect(spies.onMove).toHaveBeenLastCalledWith('experience.0.bullets.0', -1, 4);
    fireEvent.keyDown(line, { key: 'ArrowDown', altKey: true });
    expect(spies.onMove).toHaveBeenLastCalledWith('experience.0.bullets.0', 1, 4);
    fireEvent.keyDown(line, { key: 'ArrowDown' });
    expect(spies.onMove).toHaveBeenCalledTimes(2);
    expect(fireEvent.keyDown(line, { key: 'F10', altKey: true })).toBe(false);
    expect(spies.onToolbar).toHaveBeenCalled();
  });
});

describe('the places to add', () => {
  it('fills an empty section with a button that adds, disabled while locked or holding', () => {
    const second = setup();
    const button = second.doc.querySelector('[data-add-button]') as HTMLButtonElement;
    expect(button.textContent).toBe('+ Add awards');
    expect(button.getAttribute('aria-disabled')).toBe('false');
    fireEvent.click(button);
    expect(second.spies.onAdd).toHaveBeenCalledWith('awards');
    second.again({ locked: true });
    expect((second.doc.querySelector('[data-add-button]') as HTMLButtonElement).getAttribute('aria-disabled')).toBe('true');
    second.again({ locked: true, holding: true });
    expect((second.doc.querySelector('[data-add-button]') as HTMLButtonElement).getAttribute('aria-disabled')).toBe('true');
    second.spies.onAdd.mockClear();
    fireEvent.click(second.doc.querySelector('[data-add-button]')!);
    expect(second.spies.onAdd).not.toHaveBeenCalled();
    second.again({ locked: false, holding: false });
    expect((second.doc.querySelector('[data-add-button]') as HTMLButtonElement).getAttribute('aria-disabled')).toBe('false');
    expect(second.doc.querySelectorAll('[data-add-button]')).toHaveLength(1);
  });

  it('shows no button when nothing can be added', () => {
    const { doc } = setup({ onAdd: undefined });
    expect(doc.querySelector('[data-add-button]')).toBeNull();
  });

  it('reads only: no button in a frame without the editing props', () => {
    render(<PageFrame html={HTML} title="General resume" />);
    const f = screen.getByTitle('General resume') as HTMLIFrameElement;
    const doc = f.contentDocument!;
    doc.open();
    doc.write(HTML);
    doc.close();
    fireEvent.load(f);
    expect(doc.querySelector('[data-add-button]')).toBeNull();
  });
});

describe('highlight', () => {
  it('outlines an item, red for Remove, and removes it again', () => {
    const { doc, again } = setup();
    again({ highlight: { path: 'experience.0' } });
    expect(doc.querySelector('[data-item="experience.0"]')!.hasAttribute('data-hl')).toBe(true);
    again({ highlight: { path: 'experience.0.bullets.0', danger: true } });
    expect(doc.querySelector('[data-item="experience.0"]')!.hasAttribute('data-hl')).toBe(false);
    expect(edit(doc, 'experience.0.bullets.0').getAttribute('data-hl')).toBe('danger');
    again({ highlight: null });
    expect(doc.querySelectorAll('[data-hl]')).toHaveLength(0);
  });
});

describe('holding: the page shown is not the draft', () => {
  const held = () => setup({ locked: true, holding: true });

  it('keeps the texts editable, takes typing, paste, dictation and deleting for the hook, and nothing goes into the page', () => {
    const { doc, spies } = held();
    const line = edit(doc, 'experience.0.bullets.0');
    expect(line.getAttribute('contenteditable')).toBe('plaintext-only');
    act(() => line.focus());
    expect(input(doc, line, 'insertText', 'a').defaultPrevented).toBe(true);
    expect(spies.onHeld).toHaveBeenLastCalledWith({ kind: 'insert', text: 'a' });
    expect(input(doc, line, 'insertReplacementText', 'dictated words').defaultPrevented).toBe(true);
    expect(spies.onHeld).toHaveBeenLastCalledWith({ kind: 'insert', text: 'dictated words' });
    const data = { 'text/plain': ' x\n y ' } as Record<string, string>;
    expect(fireEvent.paste(line, { clipboardData: { getData: (t: string) => data[t] ?? '' } })).toBe(false);
    expect(spies.onHeld).toHaveBeenLastCalledWith({ kind: 'insert', text: ' x y ' });
    expect(fireEvent.keyDown(line, { key: 'Backspace' })).toBe(false);
    expect(spies.onHeld).toHaveBeenLastCalledWith({ kind: 'back', word: false, repeat: false });
    fireEvent.keyDown(line, { key: 'Backspace', ctrlKey: true, repeat: true });
    expect(spies.onHeld).toHaveBeenLastCalledWith({ kind: 'back', word: true, repeat: true });
    expect(fireEvent.keyDown(line, { key: 'Delete' })).toBe(false);
    expect(spies.onHeld).toHaveBeenLastCalledWith({ kind: 'forward', word: false });
    expect(input(doc, line, 'deleteContentBackward').defaultPrevented).toBe(true);
    // Enter twice: two events for the hook, which decides
    spies.onHeld.mockClear();
    fireEvent.keyDown(line, { key: 'Enter' });
    fireEvent.keyDown(line, { key: 'Enter' });
    expect(spies.onHeld.mock.calls.filter(([e]) => e.kind === 'enter')).toHaveLength(2);
    expect(spies.onSplit).not.toHaveBeenCalled();
    // an input event of the page is not typing
    line.textContent = 'xyz';
    fireEvent.input(line);
    expect(spies.onText).not.toHaveBeenCalled();
    // and no move by key while waiting
    fireEvent.keyDown(line, { key: 'ArrowUp', altKey: true });
    expect(spies.onMove).not.toHaveBeenCalled();
  });

  it('takes an input method\'s text when the composition ends, and shows what the page showed', () => {
    const { doc, spies } = held();
    const line = edit(doc, 'experience.0.bullets.0');
    act(() => line.focus());
    // the composition itself cannot be prevented
    expect(input(doc, line, 'insertCompositionText', 'に').defaultPrevented).toBe(false);
    fireEvent(line, new (doc.defaultView as unknown as typeof window).Event('compositionstart', { bubbles: true }));
    line.textContent = 'first lineに';
    fireEvent.input(line);
    expect(spies.onText).not.toHaveBeenCalled();
    const end = new (doc.defaultView as unknown as typeof window).Event('compositionend', { bubbles: true }) as Event & { data?: string };
    Object.defineProperty(end, 'data', { value: 'に' });
    fireEvent(line, end);
    expect(spies.onHeld).toHaveBeenLastCalledWith({ kind: 'insert', text: 'に' });
    expect(line.textContent).toBe('first line');
  });

  it('is not editable by the page when locked without holding', () => {
    const { doc } = setup({ locked: true });
    expect(edit(doc, 'summary').hasAttribute('contenteditable')).toBe(false);
  });
});

describe('the cursor placed by the hook', () => {
  it('goes to the text at the place given, or the end', () => {
    const { doc, again } = setup();
    again({ focusPath: { path: 'experience.0.bullets.0', at: 3, n: 1 } });
    const line = edit(doc, 'experience.0.bullets.0');
    expect(doc.activeElement).toBe(line);
    const r = doc.getSelection()!.getRangeAt(0);
    expect(r.startOffset).toBe(3);
    again({ focusPath: { path: 'summary', n: 2 } });
    expect(doc.activeElement).toBe(edit(doc, 'summary'));
    expect(doc.getSelection()!.getRangeAt(0).startOffset).toBe('Builds things'.length);
  });
});

describe('the place to add, used while holding', () => {
  it('keeps the focus (it is not disabled), and the keys typed on it go to the draft', () => {
    const { doc, spies, again } = setup();
    const button = doc.querySelector('[data-add-button]') as HTMLButtonElement;
    act(() => button.focus());
    again({ locked: true, holding: true });
    expect(button.disabled).toBe(false);
    expect(doc.activeElement).toBe(button);
    expect(fireEvent.keyDown(button, { key: 'a' })).toBe(false);
    expect(spies.onHeld).toHaveBeenLastCalledWith({ kind: 'insert', text: 'a' });
    fireEvent.keyDown(button, { key: 'Backspace' });
    expect(spies.onHeld).toHaveBeenLastCalledWith({ kind: 'back', word: false, repeat: false });
    fireEvent.keyDown(button, { key: 'Delete' });
    expect(spies.onHeld).toHaveBeenLastCalledWith({ kind: 'forward', word: false });
    // the press was before the wait: a space and an Enter typed now are typing
    expect(fireEvent.keyDown(button, { key: ' ' })).toBe(false);
    expect(spies.onHeld).toHaveBeenLastCalledWith({ kind: 'insert', text: ' ' });
    fireEvent.keyDown(button, { key: 'Enter' });
    expect(spies.onHeld).toHaveBeenLastCalledWith({ kind: 'enter' });
    // the key of the press still held down is not
    spies.onHeld.mockClear();
    expect(fireEvent.keyDown(button, { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(button, { key: ' ', repeat: true })).toBe(false);
    fireEvent.keyDown(button, { key: 'a', ctrlKey: true });
    expect(spies.onHeld).not.toHaveBeenCalled();
    // nothing happens by a click meanwhile
    fireEvent.click(button);
    expect(spies.onAdd).not.toHaveBeenCalled();
  });

  it('does not take the cursor out of a text when pressed', () => {
    const { doc } = setup();
    act(() => edit(doc, 'summary').focus());
    const button = doc.querySelector('[data-add-button]') as HTMLButtonElement;
    expect(fireEvent.mouseDown(button)).toBe(false);
  });
});

describe('the record of the cursor\'s text', () => {
  it('is made anew when the cursor is put in a text of the path it was in, so Escape gives back the present text', () => {
    const onEnter = vi.fn();
    const { doc, again } = setup({ onEnter });
    const line = edit(doc, 'experience.0.bullets.0');
    act(() => line.focus());
    onEnter.mockClear();
    // an operation began and ended: the text at that path is another one now
    again({ holding: true });
    again({ holding: false, draft: { content: { summary: 'Builds things', experience: [{ title: 'Dev', bullets: ['next line', ''] }] }, shape }, focusPath: { path: 'experience.0.bullets.0', n: 1 } });
    expect(onEnter).toHaveBeenCalledWith('experience.0.bullets.0', ['experience.0.bullets.0']);
    line.textContent = 'next line typed';
    fireEvent.input(line);
    fireEvent.keyDown(line, { key: 'Escape' });
    expect(line.textContent).toBe('next line');
  });

  it('is forgotten when an operation begins, and presses and focus changes then do nothing', () => {
    const { doc, again } = setup();
    const line = edit(doc, 'experience.0.bullets.0');
    act(() => line.focus());
    again({ holding: true, locked: true });
    expect(fireEvent.mouseDown(edit(doc, 'summary'))).toBe(false);
    expect(fireEvent.keyDown(line, { key: 'Tab' })).toBe(false);
    act(() => edit(doc, 'summary').focus());
    expect(doc.activeElement).toBe(line);
  });

  it('gives a composition that began while holding to the target, though holding went on', () => {
    const { doc, spies } = setup({ holding: true, locked: true });
    const line = edit(doc, 'experience.0.bullets.0');
    act(() => line.focus());
    fireEvent(line, new (doc.defaultView as unknown as typeof window).Event('compositionstart', { bubbles: true }));
    fireEvent.keyDown(line, { key: 'Enter', keyCode: 229 });
    expect(spies.onHeld).not.toHaveBeenCalled();
    const end = new (doc.defaultView as unknown as typeof window).Event('compositionend', { bubbles: true });
    Object.defineProperty(end, 'data', { value: 'x' });
    fireEvent(line, end);
    expect(spies.onHeld).toHaveBeenCalledWith({ kind: 'insert', text: 'x' });
  });
});
