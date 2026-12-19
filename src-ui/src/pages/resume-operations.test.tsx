import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ResumePage from '@/pages/resume';
import { DraftsProvider, useDrafts } from '@/contexts/drafts-context';
import { ChatsProvider } from '@/contexts/chats-context';
import { cleaned, getText } from '@/components/page-editor/draft';
import { RESUME_SHAPE } from '@/components/page-editor/resume-shape';
import * as api from '@/services/api';
import type { ResumeContentResponse, ResumeResponse } from '@/types/resume';

vi.mock('@/services/api', () => ({
  getResume: vi.fn(),
  getResumes: vi.fn(),
  getResumeContent: vi.fn(),
  viewResume: vi.fn(),
  saveResumeContent: vi.fn(),
  renderResume: vi.fn(),
  downloadResume: vi.fn(),
  deleteResume: vi.fn(),
  isLeaving: vi.fn(() => false),
  isStoringStopped: vi.fn(() => false),
}));
vi.mock('@/hooks/use-job-postings', () => ({ useJobPostings: () => ({ data: [] }) }));

const getResume = vi.mocked(api.getResume);
const getContent = vi.mocked(api.getResumeContent);
const viewResume = vi.mocked(api.viewResume);
const saveContent = vi.mocked(api.saveResumeContent);

const CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">';
type Pos = { company?: string; title?: string; bullets?: string[]; employer_group?: string };
type Obj = { summary?: string; experience?: Pos[]; awards?: { title?: string; issuer?: string; date?: string }[] };
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
// A view of a content, marked as the server's are: every position is a company of its own here.
function viewOf(c: Obj): string {
  const exp = (c.experience ?? [])
    .map((p, i) => {
      const bullets = (p.bullets ?? []).map((t, j) => `<li><span data-edit="experience.${i}.bullets.${j}">${esc(t)}</span></li>`).join('');
      return `<div data-company="${i}"><div data-item="experience.${i}"><span data-edit="experience.${i}.company">${esc(p.company ?? '')}</span><span data-edit="experience.${i}.title">${esc(p.title ?? '')}</span><ul>${bullets}</ul></div></div>`;
    })
    .join('');
  const awards = c.awards
    ? `<div data-item="awards">${c.awards.map((a, i) => `<div data-item="awards.${i}"><span data-edit="awards.${i}.title">${esc(a.title ?? '')}</span></div>`).join('')}</div>`
    : '<div data-add="awards"></div>';
  return `<!doctype html><html><head>${CSP}</head><body><span data-edit="summary">${esc(c.summary ?? '')}</span>${exp}${awards}</body></html>`;
}

const row = (): ResumeResponse => ({
  id: 'r1', type: 'general', theme: 'onyx', page_target: 2, actual_pages: 2, status: 'ready',
  error_message: null, stale: false, on_portfolio: false, newest_general: false,
  job_posting_id: null, job_posting_title: null,
  generated_at: '2026-12-01T12:00:00Z', created_at: '2026-12-01T12:00:00Z',
});
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
let server: ResumeContentResponse;
const base = (): ResumeContentResponse => ({
  content: { summary: 'Hello', experience: [{ company: 'Acme', title: 'Dev', bullets: ['one', 'two'] }] },
  revision: 1, pdf_revision: 1, render_error: null, pages: 2, page_target: 2, public: false,
});

let drafts: ReturnType<typeof useDrafts>;
function Probe() {
  drafts = useDrafts();
  return null;
}

// Views are answered by hand when `manual`: each is a question, answered later.
let manual = false;
let questions: { content: Obj; resolve: () => void; reject: () => void }[] = [];

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(() => new Promise((r) => setTimeout(r, 20)));
};

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <DraftsProvider personId="p1"><ChatsProvider personId="p1">
        <Probe />
        <MemoryRouter initialEntries={['/app/resumes/r1']}>
          <Routes>
            <Route path="/app/resumes/:id" element={<ResumePage />} />
          </Routes>
        </MemoryRouter>
      </ChatsProvider></DraftsProvider>
    </QueryClientProvider>
  );
}
async function frameDoc(): Promise<Document> {
  await settle();
  const f = screen.getByTitle('General resume') as HTMLIFrameElement;
  const doc = f.contentDocument!;
  if (!doc.querySelector('[data-edit]')) {
    doc.open();
    doc.write(f.getAttribute('srcdoc')!);
    doc.close();
    doc.documentElement.getBoundingClientRect = () => ({ height: 800 }) as DOMRect;
    fireEvent.load(f);
  }
  return doc;
}
const edit = (doc: Document, path: string) => doc.querySelector(`[data-edit="${path}"]`) as HTMLElement;
const draftNow = () => drafts.get('resume:r1')?.now as Obj | undefined;
const caret = (doc: Document, el: HTMLElement, at: number) => {
  const r = doc.createRange();
  const node = el.firstChild ?? el;
  r.setStart(node, el.firstChild ? at : 0);
  r.collapse(true);
  const s = doc.getSelection()!;
  s.removeAllRanges();
  s.addRange(r);
};
const focusText = (doc: Document, path: string, at?: number) => {
  const el = edit(doc, path);
  act(() => el.focus());
  caret(doc, el, at ?? (el.textContent ?? '').length);
  return el;
};
const key = (el: Element, k: string, init: KeyboardEventInit = {}) => act(() => void fireEvent.keyDown(el, { key: k, ...init }));
const beforeInput = (doc: Document, el: HTMLElement, inputType: string, data?: string) => {
  const ev = new (doc.defaultView as unknown as typeof window).InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true });
  act(() => void el.dispatchEvent(ev));
  return ev;
};
const typeInto = (doc: Document, path: string, text: string) =>
  act(() => {
    const el = edit(doc, path);
    el.textContent = text;
    fireEvent.input(el);
  });
const strip = () => screen.getByRole('toolbar');
const group = (name: string) => within(strip()).getByRole('group', { name });
const press = async (g: string, name: string) => {
  const button = within(group(g)).getByRole('button', { name });
  // a click with the pointer: its press must not take the focus out of the page
  expect(fireEvent.mouseDown(button)).toBe(false);
  expect(fireEvent.pointerDown(button)).toBe(false);
  await act(async () => void fireEvent.click(button));
};
const answer = async (i: number) => {
  await act(async () => questions[i].resolve());
  await settle();
};
const bullets = (i = 0) => draftNow()?.experience?.[i]?.bullets;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.isLeaving).mockReturnValue(false);
  manual = false;
  questions = [];
  server = base();
  getResume.mockResolvedValue(row());
  getContent.mockImplementation(async () => clone(server));
  viewResume.mockImplementation((_id, c) => {
    if (!manual) return Promise.resolve({ html: viewOf(c as Obj) });
    return new Promise((resolve, reject) => {
      questions.push({
        content: clone(c as Obj),
        resolve: () => resolve({ html: viewOf(c as Obj) }),
        reject: () => reject(new Error('down')),
      });
    });
  });
  saveContent.mockImplementation(async (_id, body) => {
    server = { ...server, content: cleaned(RESUME_SHAPE, body.content) as ResumeContentResponse['content'], revision: server.revision + 1 };
    return clone(server);
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('The strip above the page', () => {
  it('says how to start, then where the cursor is and which buttons fit there', async () => {
    open();
    const doc = await frameDoc();
    expect(within(strip()).getByText('Click a text to change it.')).toBeInTheDocument();
    focusText(doc, 'experience.0.bullets.0');
    expect(screen.getByTestId('toolbar-where')).toHaveTextContent('Experience 1, bullet 1');
    expect(group('Bullet')).toBeInTheDocument();
    expect(group('Position')).toBeInTheDocument();
    expect(group('Company')).toBeInTheDocument();
    expect(within(group('Bullet')).getByRole('button', { name: 'Move bullet up' })).toBeDisabled();
    expect(within(group('Bullet')).getByRole('button', { name: 'Move bullet down' })).toBeEnabled();
    expect(within(strip()).getByRole('button', { name: 'Remove section' })).toBeEnabled();
    focusText(doc, 'experience.0.title');
    expect(within(strip()).queryByRole('group', { name: 'Bullet' })).toBeNull();
    focusText(doc, 'summary');
    expect(within(strip()).queryByRole('group', { name: 'Position' })).toBeNull();
    expect(within(strip()).getByRole('button', { name: 'Remove section' })).toBeInTheDocument();
  });

  it('adds a line below without taking the focus, and puts the cursor in it when the new page is there', async () => {
    open();
    const doc = await frameDoc();
    const first = focusText(doc, 'experience.0.bullets.0', 1);
    await press('Bullet', 'Add bullet below');
    await settle();
    expect(bullets()).toEqual(['one', '', 'two']);
    expect(edit(doc, 'experience.0.bullets.1')).not.toBeNull();
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.1'));
    void first;
    // typing goes on in the page
    typeInto(doc, 'experience.0.bullets.1', 'new');
    expect(bullets()).toEqual(['one', 'new', 'two']);
    expect(screen.getByTestId('toolbar-where')).toHaveTextContent('Experience 1, bullet 2');
  });

  it('moves a line, removes it, and Undo brings it back with the cursor next to it', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    await press('Bullet', 'Move bullet down');
    await settle();
    expect(bullets()).toEqual(['two', 'one']);
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.1'));
    await press('Bullet', 'Remove bullet');
    await settle();
    expect(bullets()).toEqual(['two']);
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.0'));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo' })));
    await settle();
    expect(bullets()).toEqual(['two', 'one']);
    expect(edit(doc, 'experience.0.bullets.1')).not.toBeNull();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Redo' })));
    await settle();
    expect(bullets()).toEqual(['two']);
  });

  it('is reached by Alt+F10 and left by Escape, and keeps its place while it has the focus', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    key(edit(doc, 'experience.0.bullets.0'), 'F10', { altKey: true });
    const first = within(strip()).getAllByRole('button').find((b) => !(b as HTMLButtonElement).disabled)!;
    expect(document.activeElement).toBe(first);
    expect(screen.getByTestId('toolbar-where')).toHaveTextContent('Experience 1, bullet 1');
    key(first, 'Escape');
    await settle();
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.0'));
  });

  it('adds a company and a position, a field that is not on the page, and an entry in a section with none', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.title');
    await press('Company', 'Add another company below');
    await settle();
    expect(draftNow()?.experience).toHaveLength(2);
    expect(doc.activeElement).toBe(edit(doc, 'experience.1.title'));
    await press('Position', 'Add position at this company');
    await settle();
    expect(draftNow()?.experience).toHaveLength(3);
    expect(draftNow()?.experience?.[2].employer_group).toBeTruthy();
    // a section with nothing in it has its own button on the page
    const add = doc.querySelector('[data-add-button]') as HTMLButtonElement;
    expect(add.textContent).toBe('+ Add awards');
    await act(async () => void fireEvent.click(add));
    await settle();
    expect(draftNow()?.awards).toEqual([{ title: '', issuer: '', date: '' }]);
    expect(doc.activeElement).toBe(edit(doc, 'awards.0.title'));
    // every field of the new entry is there as an empty text: nothing is missing
    focusText(doc, 'awards.0.title');
    expect(within(strip()).queryByRole('button', { name: 'Add a field' })).toBeNull();
  });

  it('offers a field that was left out, and puts the cursor in it', async () => {
    server = { ...base(), content: { summary: 'Hello', experience: [{ company: 'Acme', bullets: ['one'] }] } };
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.company');
    await act(async () => void fireEvent.click(within(strip()).getByRole('button', { name: 'Add a field' })));
    await act(async () => void fireEvent.click(within(strip()).getByRole('menuitem', { name: 'Add title' })));
    await settle();
    expect(draftNow()?.experience?.[0]).toMatchObject({ title: '' });
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.title'));
  });

  it('disables every button while the new page is awaited', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    manual = true;
    await press('Bullet', 'Add bullet below');
    expect(within(group('Bullet')).getByRole('button', { name: 'Add bullet below' })).toHaveAttribute('aria-disabled', 'true');
    expect(within(strip()).getByRole('button', { name: 'Remove section' })).toHaveAttribute('aria-disabled', 'true');
    await answer(0);
    expect(within(group('Bullet')).getByRole('button', { name: 'Add bullet below' })).not.toHaveAttribute('aria-disabled');
  });
});

describe('Keys by the page', () => {
  it('Enter splits the line, Backspace in an empty line removes it, Alt+Down moves it', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0', 1);
    key(edit(doc, 'experience.0.bullets.0'), 'Enter');
    await settle();
    expect(bullets()).toEqual(['o', 'ne', 'two']);
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.1'));
    typeInto(doc, 'experience.0.bullets.1', '');
    key(edit(doc, 'experience.0.bullets.1'), 'Backspace');
    await settle();
    expect(bullets()).toEqual(['o', 'two']);
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.0'));
    key(edit(doc, 'experience.0.bullets.0'), 'ArrowDown', { altKey: true });
    await settle();
    expect(bullets()).toEqual(['two', 'o']);
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.1'));
  });
});

describe('Typing while the new page is on its way', () => {
  it('loses no letter: Enter, then typing, goes to the draft at the new line, and goes on in the page', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    manual = true;
    key(edit(doc, 'experience.0.bullets.0'), 'Enter');
    expect(bullets()).toEqual(['one', '', 'two']);
    // nothing typed goes into the page: the browser's own text is stopped
    expect(beforeInput(doc, edit(doc, 'experience.0.bullets.0'), 'insertText', 'a').defaultPrevented).toBe(true);
    beforeInput(doc, edit(doc, 'experience.0.bullets.0'), 'insertText', 'b');
    beforeInput(doc, edit(doc, 'experience.0.bullets.0'), 'insertText', 'c');
    expect(bullets()).toEqual(['one', 'abc', 'two']);
    expect(edit(doc, 'experience.0.bullets.0').textContent).toBe('one');
    // the deleting keys act at the same place
    key(edit(doc, 'experience.0.bullets.0'), 'Backspace');
    expect(bullets()).toEqual(['one', 'ab', 'two']);
    key(edit(doc, 'experience.0.bullets.0'), 'Delete');
    expect(bullets()).toEqual(['one', 'ab', 'two']);
    beforeInput(doc, edit(doc, 'experience.0.bullets.0'), 'insertText', 'Z');
    expect(bullets()).toEqual(['one', 'abZ', 'two']);
    // the new page comes: it was drawn before the typing, and the cursor goes to the line
    await answer(0);
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.1'));
    expect(edit(doc, 'experience.0.bullets.1').textContent).toBe('abZ');
    typeInto(doc, 'experience.0.bullets.1', 'abZ!');
    expect(bullets()).toEqual(['one', 'abZ!', 'two']);
  });

  it('puts the typed text in the middle of what is there, with the caret moving on', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0', 1);
    manual = true;
    key(edit(doc, 'experience.0.bullets.0'), 'Enter');
    expect(bullets()).toEqual(['o', 'ne', 'two']);
    beforeInput(doc, edit(doc, 'experience.0.bullets.0'), 'insertText', 'X');
    beforeInput(doc, edit(doc, 'experience.0.bullets.0'), 'insertText', 'Y');
    expect(bullets()).toEqual(['o', 'XYne', 'two']);
    key(edit(doc, 'experience.0.bullets.0'), 'Backspace');
    expect(bullets()).toEqual(['o', 'Xne', 'two']);
    await answer(0);
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.1'));
    const range = doc.getSelection()!.getRangeAt(0);
    expect(range.startOffset).toBe(1);
  });

  it('makes one line for Enter twice before the page is there, and Enter in the empty line adds nothing', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    manual = true;
    key(edit(doc, 'experience.0.bullets.0'), 'Enter');
    key(edit(doc, 'experience.0.bullets.0'), 'Enter');
    expect(bullets()).toEqual(['one', '', 'two']);
    beforeInput(doc, edit(doc, 'experience.0.bullets.0'), 'insertText', 'a');
    key(edit(doc, 'experience.0.bullets.0'), 'Enter');
    expect(bullets()).toEqual(['one', 'a', '', 'two']);
    expect(questions.length).toBe(2);
    // the answer for the older structure is not used
    await answer(0);
    expect(within(group('Bullet')).getByRole('button', { name: 'Add bullet below' })).toHaveAttribute('aria-disabled', 'true');
    await answer(1);
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.2'));
    expect(within(group('Bullet')).getByRole('button', { name: 'Add bullet below' })).toBeEnabled();
  });

  it('Backspace in the empty new line takes it away again, before any page came', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    manual = true;
    key(edit(doc, 'experience.0.bullets.0'), 'Enter');
    key(edit(doc, 'experience.0.bullets.0'), 'Backspace');
    expect(bullets()).toEqual(['one', 'two']);
    await answer(questions.length - 1);
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.0'));
  });

  it('holds on when the page cannot be had, says so, and goes on after Try again', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    manual = true;
    key(edit(doc, 'experience.0.bullets.0'), 'Enter');
    await act(async () => questions[0].reject());
    await settle();
    expect(screen.getByText(/could not be drawn again/)).toBeInTheDocument();
    beforeInput(doc, edit(doc, 'experience.0.bullets.0'), 'insertText', 'k');
    expect(bullets()).toEqual(['one', 'k', 'two']);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Try again' })));
    await answer(1);
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.1'));
    expect(screen.queryByText(/could not be drawn again/)).toBeNull();
    expect(bullets()).toEqual(['one', 'k', 'two']);
  });

  it('after Undo of a change of structure, typing goes to the nearest text until the page is there', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.1');
    await press('Bullet', 'Add bullet below');
    await settle();
    expect(bullets()).toEqual(['one', 'two', '']);
    manual = true;
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo' })));
    expect(bullets()).toEqual(['one', 'two']);
    beforeInput(doc, edit(doc, 'experience.0.bullets.1'), 'insertText', '!');
    expect(bullets()).toEqual(['one', 'two!']);
    await answer(0);
    expect(doc.activeElement).toBe(edit(doc, 'experience.0.bullets.1'));
  });
});

describe('Saving what was added', () => {
  it('an entry added and not filled is nothing to save', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    await press('Bullet', 'Add bullet below');
    await settle();
    const bar = screen.getByTestId('save-bar');
    expect(within(bar).queryByText('Not saved yet')).toBeNull();
    expect(within(bar).getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true');
    expect(within(bar).getByRole('button', { name: 'Undo' })).toBeEnabled();
  });

  it('sends the entry with its empty fields, and takes back what the server stored without them', async () => {
    open();
    const doc = await frameDoc();
    await act(async () => void fireEvent.click(doc.querySelector('[data-add-button]')!));
    await settle();
    typeInto(doc, 'awards.0.title', 'Best');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    await settle();
    expect(saveContent).toHaveBeenCalledTimes(1);
    expect(getText(draftNow(), 'awards.0.title')).toBe('Best');
    expect(draftNow()?.awards).toEqual([{ title: 'Best' }]);
    expect(screen.queryByText('Not saved yet')).toBeNull();
  });
});

describe('Fixes found in the browser', () => {
  it('keeps the letters typed on the button of an empty section before its new page is there', async () => {
    open();
    const doc = await frameDoc();
    manual = true;
    const add = doc.querySelector('[data-add-button]') as HTMLButtonElement;
    act(() => add.focus());
    await act(async () => void fireEvent.click(add));
    expect(draftNow()?.awards).toEqual([{ title: '', issuer: '', date: '' }]);
    expect(doc.activeElement).toBe(add);
    act(() => void fireEvent.keyDown(add, { key: 'h' }));
    act(() => void fireEvent.keyDown(add, { key: 'i' }));
    expect(getText(draftNow(), 'awards.0.title')).toBe('hi');
    await answer(0);
    expect(doc.activeElement).toBe(edit(doc, 'awards.0.title'));
    expect(edit(doc, 'awards.0.title').textContent).toBe('hi');
  });

  it('keeps what is typed with the focus in the strip, but not the key of the press still held down', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    key(edit(doc, 'experience.0.bullets.0'), 'F10', { altKey: true });
    const button = document.activeElement as HTMLButtonElement;
    manual = true;
    await act(async () => void fireEvent.click(within(group('Bullet')).getByRole('button', { name: 'Add bullet below' })));
    const strip1 = within(group('Bullet')).getByRole('button', { name: 'Add bullet below' });
    act(() => strip1.focus());
    act(() => void fireEvent.keyDown(strip1, { key: 'y' }));
    act(() => void fireEvent.keyDown(strip1, { key: ' ' }));
    act(() => void fireEvent.keyDown(strip1, { key: 'z' }));
    act(() => void fireEvent.keyDown(strip1, { key: ' ', repeat: true }));
    act(() => void fireEvent.keyDown(strip1, { key: 'Enter', repeat: true }));
    expect(bullets()).toEqual(['one', 'y z', 'two']);
    void button;
    await answer(0);
  });

  it('types into every position of a heading after the company was moved, and they stay one company', async () => {
    server = {
      ...base(),
      content: {
        summary: 'Hello',
        experience: [
          { company: 'Acme', title: 'a', employer_group: 'g' },
          { company: 'Acme', title: 'b', employer_group: 'g' },
          { company: 'Zed', title: 'c' },
        ],
      },
    };
    const heading = (c: Obj) => {
      const e = c.experience ?? [];
      const names = e.map((p, i) => `<span data-edit="experience.${i}.title">${p.title}</span>`);
      return `<!doctype html><html><head>${CSP}</head><body><div data-company="${e.map((p, i) => (p.employer_group ? i : -1)).filter((i) => i >= 0).join(' ')}"><span data-edit="experience.${e.findIndex((p) => p.employer_group)}.company" data-with="${e
        .map((p, i) => (p.employer_group ? `experience.${i}.company` : ''))
        .filter(Boolean)
        .slice(1)
        .join(' ')}">${e.find((p) => p.employer_group)?.company}</span></div><div data-company="${e.findIndex((p) => !p.employer_group)}"><span data-edit="experience.${e.findIndex((p) => !p.employer_group)}.company">Zed</span></div>${names.join('')}</body></html>`;
    };
    viewResume.mockImplementation(async (_id, c) => ({ html: heading(c as Obj) }));
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.company');
    manual = true;
    viewResume.mockImplementation((_id, c) => new Promise((resolve) => questions.push({ content: clone(c as Obj), resolve: () => resolve({ html: heading(c as Obj) }), reject: () => {} })));
    await press('Company', 'Move company down');
    expect(draftNow()?.experience?.map((p) => p.company)).toEqual(['Zed', 'Acme', 'Acme']);
    beforeInput(doc, edit(doc, 'experience.0.company'), 'insertText', '!');
    expect(draftNow()?.experience?.map((p) => p.company)).toEqual(['Zed', 'Acme!', 'Acme!']);
    await answer(0);
    // leaving the text settles all of them: still one company
    act(() => (document.activeElement as HTMLElement)?.blur?.());
    const exp = draftNow()?.experience ?? [];
    expect(exp[1].employer_group).toBeTruthy();
    expect(exp[1].employer_group).toBe(exp[2].employer_group);
  });

  it('holds after the Undo of a move, and not after the Undo of typing', async () => {
    open();
    const doc = await frameDoc();
    focusText(doc, 'experience.0.bullets.0');
    await press('Bullet', 'Move bullet down');
    await settle();
    expect(bullets()).toEqual(['two', 'one']);
    manual = true;
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo' })));
    expect(bullets()).toEqual(['one', 'two']);
    expect(beforeInput(doc, edit(doc, 'experience.0.bullets.0'), 'insertText', 'q').defaultPrevented).toBe(true);
    expect(bullets()).toEqual(['oneq', 'two']);
    await answer(0);
    // plain typing and its undo: no waiting
    manual = false;
    typeInto(doc, 'summary', 'Hello!');
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Undo' })));
    expect(getText(draftNow(), 'summary')).toBe('Hello');
    focusText(doc, 'summary');
    expect(beforeInput(doc, edit(doc, 'summary'), 'insertText', 'q').defaultPrevented).toBe(false);
  });

  it('keeps what is typed while a save answers with a page without the empty lines', async () => {
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Hello!');
    focusText(doc, 'experience.0.bullets.1');
    manual = true;
    key(edit(doc, 'experience.0.bullets.1'), 'Enter');
    expect(bullets()).toEqual(['one', 'two', '']);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Save' })));
    await settle();
    expect(saveContent).toHaveBeenCalledTimes(1);
    beforeInput(doc, edit(doc, 'experience.0.bullets.1'), 'insertText', 'abc');
    expect(bullets()).toEqual(['one', 'two', 'abc']);
  });

  it('never drops typed text: the nearest place takes it when the draft was discarded meanwhile', async () => {
    open();
    const doc = await frameDoc();
    typeInto(doc, 'summary', 'Hello!');
    focusText(doc, 'experience.0.bullets.1');
    manual = true;
    key(edit(doc, 'experience.0.bullets.1'), 'Enter');
    expect(bullets()).toEqual(['one', 'two', '']);
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Discard' })));
    const confirm = screen.getAllByRole('button', { name: 'Discard' }).pop()!;
    await act(async () => void fireEvent.click(confirm));
    await settle();
    expect(drafts.get('resume:r1')).toBeUndefined();
    beforeInput(doc, edit(doc, 'experience.0.bullets.1'), 'insertText', 'k');
    expect(bullets()).toEqual(['one', 'twok']);
  });
});
